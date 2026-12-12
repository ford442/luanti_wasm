// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

#ifdef __EMSCRIPTEN__

#include "sqlite_vfs_opfs.h"

#include "filesys.h"
#include "log.h"
#include "porting.h"

extern "C" {
#include <sqlite3.h>
}

#include <emscripten.h>
#include <emscripten/threading.h>

#include <algorithm>
#include <atomic>
#include <cerrno>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <mutex>
#include <string>
#include <thread>
#include <unordered_map>

// client/web/library_opfs_vfs.js. Serves requests from IoBlock on the calling
// thread (the dedicated I/O pthread). It returns the first time it has to wait
// for an asynchronous OPFS call; from then on the worker's event loop drives
// it, so the thread must then return to the event loop.
extern "C" void luanti_opfs_serve(void *block);

namespace {

// The request block shared with library_opfs_vfs.js, which reads it by word
// index: keep the layout in step with IO_WORD_* there.
struct alignas(8) IoBlock {
	std::int32_t req_seq;   // word 0: bumped by the caller to post a request
	std::int32_t done_seq;  // word 1: set to req_seq by the I/O thread when done
	std::int32_t op;        // word 2
	std::int32_t fid;       // word 3
	std::int32_t flags;     // word 4: in: op flags; out (IO_OPEN): 1 if created
	std::int32_t result;    // word 5: >= 0 on success, else a negative errno
	std::uint32_t buf;      // word 6
	std::uint32_t len;      // word 7
	std::uint32_t path;     // word 8: UTF-8, relative to the OPFS "luanti" directory
	std::int32_t ready;     // word 9: 1 once the I/O thread serves requests
	double offset;          // byte 40
	double value;           // byte 48: out: a size, -1 if there is none
};
static_assert(offsetof(IoBlock, offset) == 40, "layout shared with library_opfs_vfs.js");
static_assert(offsetof(IoBlock, value) == 48, "layout shared with library_opfs_vfs.js");

enum IoOp : std::int32_t {
	IO_OPEN = 1,
	IO_CLOSE = 2,
	IO_READ = 3,
	IO_WRITE = 4,
	IO_TRUNCATE = 5,
	IO_FLUSH = 6,
	IO_STAT = 8,
	IO_DELETE = 9,
	IO_REMOVE_TREE = 10,
};

// Error results of library_opfs_vfs.js. Linux's numbers, written out: the
// <cerrno> of this toolchain uses WASI's, which differ.
constexpr std::int32_t IO_ENOENT = -2;
constexpr std::int32_t IO_EBUSY = -16;
constexpr std::int32_t IO_ENOSPC = -28;

// IO_OPEN flags
constexpr std::int32_t OPEN_CREATE = 1;
// A main database: the I/O thread also takes the file's Web Lock, which is
// how other tabs see that the world is in use (client/web/storage.js).
constexpr std::int32_t OPEN_LOCK = 2;
// IO_STAT flag: the path is a directory (its size is reported as 0)
constexpr std::int32_t STAT_DIRECTORY = 1;

struct IoCall {
	IoOp op;
	std::int32_t fid = 0;
	std::int32_t flags = 0;
	void *buf = nullptr;
	std::uint32_t len = 0;
	double offset = 0;
	const char *path = nullptr;
	// Outputs
	double value = -1;
	std::int32_t out_flags = 0;
};

// The dedicated I/O pthread. A FileSystemSyncAccessHandle belongs to the
// worker that created it, creating one is asynchronous, and the engine
// threads that use a database (server, emerge, application) never return to
// their event loop. So one worker that does nothing else owns every handle.
// A caller posts one request at a time and waits on a futex; the I/O thread
// waits with Atomics.wait in JavaScript. Neither involves the browser main
// thread, in any browser (Emscripten's own proxying queue would, where
// Atomics.waitAsync is missing).
class IoThread {
public:
	static IoThread &get()
	{
		static IoThread instance;
		return instance;
	}

	int run(IoCall &call)
	{
		std::lock_guard<std::mutex> lock(m_mutex);
		m_block.op = call.op;
		m_block.fid = call.fid;
		m_block.flags = call.flags;
		m_block.result = 0;
		m_block.buf = static_cast<std::uint32_t>(reinterpret_cast<std::uintptr_t>(call.buf));
		m_block.len = call.len;
		m_block.path = static_cast<std::uint32_t>(reinterpret_cast<std::uintptr_t>(call.path));
		m_block.offset = call.offset;
		m_block.value = -1;

		const std::int32_t seq = m_block.req_seq + 1;
		__atomic_store_n(&m_block.req_seq, seq, __ATOMIC_SEQ_CST);
		emscripten_futex_wake(&m_block.req_seq, 1);
		int waited_s = 0;
		while (__atomic_load_n(&m_block.done_seq, __ATOMIC_SEQ_CST) != seq) {
			if (emscripten_futex_wait(&m_block.done_seq,
					static_cast<std::uint32_t>(seq - 1), 1000.0) == -ETIMEDOUT &&
					++waited_s % 10 == 0) {
				warningstream << "OPFS: storage request " << call.op
					<< " has not finished after " << waited_s << " s" << std::endl;
			}
		}
		call.value = m_block.value;
		call.out_flags = m_block.flags;
		return m_block.result;
	}

private:
	IoThread()
	{
		std::thread([this] {
			luanti_opfs_serve(&m_block);
			emscripten_exit_with_live_runtime();
		}).detach();
		while (__atomic_load_n(&m_block.ready, __ATOMIC_SEQ_CST) == 0)
			emscripten_futex_wait(&m_block.ready, 0, 1000.0);
	}

	IoBlock m_block{};
	std::mutex m_mutex;
};

int run_io(IoCall &call)
{
	return IoThread::get().run(call);
}

/*
 * Paths
 */

enum class Route { Opfs, Legacy, Error };

// "<path_user>/worlds/" -> worlds that keep their databases in OPFS.
std::string worlds_prefix()
{
	return porting::path_user + DIR_DELIM "worlds" DIR_DELIM;
}

bool ends_with(const std::string &s, const char *suffix)
{
	const std::size_t n = std::strlen(suffix);
	return s.size() >= n && s.compare(s.size() - n, n, suffix) == 0;
}

// For "<path_user>/worlds/<world>/<name>.sqlite[-journal|-wal]" sets `rel`
// to "worlds/<world>/<name>.sqlite[...]" and `main_rel` to the main database
// it belongs to. Anything else stays on the default VFS.
bool database_rel(const char *path, std::string &rel, std::string &main_rel)
{
	if (!path)
		return false;
	const std::string prefix = worlds_prefix();
	const std::size_t prefix_len = prefix.size();
	const std::string full(path);
	if (full.compare(0, prefix_len, prefix) != 0)
		return false;
	const std::string rest = full.substr(prefix_len);
	const std::size_t slash = rest.find('/');
	if (slash == 0 || slash == std::string::npos || rest[0] == '.' ||
			rest.find('/', slash + 1) != std::string::npos)
		return false;
	const std::string name = rest.substr(slash + 1);
	std::size_t main_len;
	if (ends_with(name, ".sqlite"))
		main_len = name.size();
	else if (ends_with(name, ".sqlite-journal"))
		main_len = name.size() - std::strlen("-journal");
	else if (ends_with(name, ".sqlite-wal"))
		main_len = name.size() - std::strlen("-wal");
	else
		return false;
	if (main_len <= std::strlen(".sqlite"))
		return false;
	rel = "worlds/" + rest;
	main_rel = "worlds/" + rest.substr(0, slash + 1 + main_len);
	return true;
}

/*
 * Open files and locks
 */

struct OpfsFile;

// One per OPFS file open in this tab, shared by every sqlite3_file on it.
struct Node {
	std::string rel;
	std::int32_t fid = 0;
	int refs = 0;
	bool delete_on_close = false;
	// Only this tab can change the file while its handle is open (the handle
	// is exclusive), so the size is known without asking.
	std::atomic<sqlite3_int64> size{0};
	std::atomic<bool> dirty{false};
	// SQLite lock state between connections of this tab (another tab cannot
	// open the file at all).
	int shared = 0;
	OpfsFile *reserved = nullptr;
	OpfsFile *pending = nullptr;
};

struct OpfsFile {
	sqlite3_file base;
	Node *node;
	int lock;
};

std::mutex g_mutex; // g_nodes, g_routes, lock state
std::unordered_map<std::string, Node *> g_nodes;      // by rel
std::unordered_map<std::string, Route> g_routes;      // main rel -> route
sqlite3_vfs *g_default = nullptr;
sqlite3_vfs g_vfs;
std::atomic<bool> g_active{false};
thread_local opfs_vfs::OpenError t_open_error = opfs_vfs::OpenError::None;

// Where an unopened main database lives. A database already in OPFS wins; one
// still on IDBFS (a world that was not migrated) stays there, so an existing
// world is never shadowed by a new empty one; a new database goes to OPFS.
// Like SQLite's own unix VFS, an empty file counts as no database. While the
// page copies a database from IDBFS (client/web/worlds.js), a
// "<name>.sqlite.migrating" marker beside it says the OPFS copy is not the
// database yet: the IDBFS one is, and nothing else may be.
Route decide(const std::string &main_rel)
{
	const std::string legacy = porting::path_user + DIR_DELIM + main_rel;
	auto legacy_exists = [&legacy] {
		int exists = 0;
		return g_default->xAccess(g_default, legacy.c_str(), SQLITE_ACCESS_EXISTS, &exists) ==
			SQLITE_OK && exists;
	};

	const std::string marker = main_rel + ".migrating";
	IoCall check{IO_STAT};
	check.path = marker.c_str();
	const int marker_rc = run_io(check);
	if (marker_rc != IO_ENOENT) {
		if (marker_rc < 0) {
			errorstream << "OPFS: cannot look up " << marker << " (" << marker_rc << ")" << std::endl;
			return Route::Error;
		}
		if (legacy_exists()) {
			infostream << "OPFS: " << main_rel << " was not fully copied; using IDBFS" << std::endl;
			return Route::Legacy;
		}
		errorstream << "OPFS: " << main_rel << " was not fully copied and its IDBFS copy "
			"is gone; not opening it" << std::endl;
		return Route::Error;
	}

	IoCall stat{IO_STAT};
	stat.path = main_rel.c_str();
	const int rc = run_io(stat);
	if ((rc >= 0 && stat.value > 0) || rc == IO_EBUSY)
		return Route::Opfs;
	if (rc < 0 && rc != IO_ENOENT) {
		errorstream << "OPFS: cannot look up " << main_rel << " (" << rc << ")" << std::endl;
		return Route::Error;
	}
	if (legacy_exists()) {
		infostream << "OPFS: " << main_rel << " is still on IDBFS; using it there" << std::endl;
		return Route::Legacy;
	}
	return Route::Opfs;
}

// Caller holds g_mutex.
Route route_for(const std::string &main_rel)
{
	auto it = g_routes.find(main_rel);
	if (it != g_routes.end())
		return it->second;
	if (g_nodes.count(main_rel))
		return Route::Opfs;
	return decide(main_rel);
}

int file_close(sqlite3_file *file)
{
	auto *f = reinterpret_cast<OpfsFile *>(file);
	std::lock_guard<std::mutex> lock(g_mutex);
	Node *node = f->node;
	if (!node)
		return SQLITE_OK;
	if (f->lock > SQLITE_LOCK_SHARED) {
		if (node->pending == f)
			node->pending = nullptr;
		if (node->reserved == f)
			node->reserved = nullptr;
	}
	if (f->lock >= SQLITE_LOCK_SHARED)
		node->shared--;
	f->lock = SQLITE_LOCK_NONE;
	f->node = nullptr;
	if (--node->refs > 0)
		return SQLITE_OK;

	int status = SQLITE_OK;
	if (node->dirty.load()) {
		IoCall flush{IO_FLUSH};
		flush.fid = node->fid;
		if (run_io(flush) < 0)
			status = SQLITE_IOERR_CLOSE;
	}
	IoCall close{IO_CLOSE};
	close.fid = node->fid;
	if (run_io(close) < 0)
		status = SQLITE_IOERR_CLOSE;
	if (node->delete_on_close) {
		IoCall remove{IO_DELETE};
		remove.path = node->rel.c_str();
		run_io(remove);
	}
	g_nodes.erase(node->rel);
	delete node;
	return status;
}

int file_read(sqlite3_file *file, void *buf, int amount, sqlite3_int64 offset)
{
	Node *node = reinterpret_cast<OpfsFile *>(file)->node;
	if (offset >= node->size.load()) {
		std::memset(buf, 0, amount);
		return SQLITE_IOERR_SHORT_READ;
	}
	IoCall read{IO_READ};
	read.fid = node->fid;
	read.buf = buf;
	read.len = static_cast<std::uint32_t>(amount);
	read.offset = static_cast<double>(offset);
	const int got = run_io(read);
	if (got < 0)
		return SQLITE_IOERR_READ;
	if (got < amount) {
		std::memset(static_cast<char *>(buf) + got, 0, amount - got);
		return SQLITE_IOERR_SHORT_READ;
	}
	return SQLITE_OK;
}

int file_write(sqlite3_file *file, const void *buf, int amount, sqlite3_int64 offset)
{
	Node *node = reinterpret_cast<OpfsFile *>(file)->node;
	IoCall write{IO_WRITE};
	write.fid = node->fid;
	write.buf = const_cast<void *>(buf);
	write.len = static_cast<std::uint32_t>(amount);
	write.offset = static_cast<double>(offset);
	const int put = run_io(write);
	if (put == IO_ENOSPC)
		return SQLITE_FULL;
	if (put != amount)
		return SQLITE_IOERR_WRITE;
	node->dirty.store(true);
	const sqlite3_int64 end = offset + amount;
	sqlite3_int64 size = node->size.load();
	while (size < end && !node->size.compare_exchange_weak(size, end)) {
	}
	return SQLITE_OK;
}

int file_truncate(sqlite3_file *file, sqlite3_int64 size)
{
	Node *node = reinterpret_cast<OpfsFile *>(file)->node;
	IoCall truncate{IO_TRUNCATE};
	truncate.fid = node->fid;
	truncate.offset = static_cast<double>(size);
	const int rc = run_io(truncate);
	if (rc == IO_ENOSPC)
		return SQLITE_FULL;
	if (rc < 0)
		return SQLITE_IOERR_TRUNCATE;
	node->size.store(size);
	node->dirty.store(true);
	return SQLITE_OK;
}

int file_sync(sqlite3_file *file, int)
{
	Node *node = reinterpret_cast<OpfsFile *>(file)->node;
	if (!node->dirty.exchange(false))
		return SQLITE_OK;
	IoCall flush{IO_FLUSH};
	flush.fid = node->fid;
	if (run_io(flush) < 0) {
		node->dirty.store(true);
		return SQLITE_IOERR_FSYNC;
	}
	return SQLITE_OK;
}

int file_size(sqlite3_file *file, sqlite3_int64 *size)
{
	*size = reinterpret_cast<OpfsFile *>(file)->node->size.load();
	return SQLITE_OK;
}

// The same lock levels as os_unix.c, kept between the connections of this
// tab. SQLite asks for SHARED, RESERVED and EXCLUSIVE (PENDING is set on the
// way to EXCLUSIVE while readers remain).
int file_lock(sqlite3_file *file, int level)
{
	auto *f = reinterpret_cast<OpfsFile *>(file);
	std::lock_guard<std::mutex> lock(g_mutex);
	Node *node = f->node;
	if (f->lock >= level)
		return SQLITE_OK;
	if (level == SQLITE_LOCK_SHARED) {
		if (node->pending && node->pending != f)
			return SQLITE_BUSY;
		node->shared++;
		f->lock = SQLITE_LOCK_SHARED;
		return SQLITE_OK;
	}
	if (f->lock < SQLITE_LOCK_SHARED)
		return SQLITE_MISUSE;
	if ((node->reserved && node->reserved != f) || (node->pending && node->pending != f))
		return SQLITE_BUSY;
	node->reserved = f;
	if (level == SQLITE_LOCK_RESERVED) {
		f->lock = SQLITE_LOCK_RESERVED;
		return SQLITE_OK;
	}
	node->pending = f;
	if (node->shared > 1) {
		f->lock = SQLITE_LOCK_PENDING;
		return level == SQLITE_LOCK_PENDING ? SQLITE_OK : SQLITE_BUSY;
	}
	f->lock = level;
	return SQLITE_OK;
}

int file_unlock(sqlite3_file *file, int level)
{
	auto *f = reinterpret_cast<OpfsFile *>(file);
	std::lock_guard<std::mutex> lock(g_mutex);
	Node *node = f->node;
	if (f->lock <= level)
		return SQLITE_OK;
	if (f->lock > SQLITE_LOCK_SHARED) {
		if (node->pending == f)
			node->pending = nullptr;
		if (node->reserved == f)
			node->reserved = nullptr;
		f->lock = SQLITE_LOCK_SHARED;
	}
	if (level == SQLITE_LOCK_NONE && f->lock == SQLITE_LOCK_SHARED) {
		node->shared--;
		f->lock = SQLITE_LOCK_NONE;
	}
	return SQLITE_OK;
}

int file_check_reserved(sqlite3_file *file, int *out)
{
	auto *f = reinterpret_cast<OpfsFile *>(file);
	std::lock_guard<std::mutex> lock(g_mutex);
	*out = f->node->reserved != nullptr || f->node->pending != nullptr;
	return SQLITE_OK;
}

int file_control(sqlite3_file *, int, void *)
{
	return SQLITE_NOTFOUND;
}

int file_sector_size(sqlite3_file *)
{
	return 4096;
}

int file_device_characteristics(sqlite3_file *)
{
	// An OPFS file with an open access handle cannot be removed, so SQLite
	// closes a journal before it deletes it.
	return SQLITE_IOCAP_UNDELETABLE_WHEN_OPEN | SQLITE_IOCAP_POWERSAFE_OVERWRITE;
}

const sqlite3_io_methods g_methods = {
	1, // iVersion: no shared memory; WAL then needs locking_mode=EXCLUSIVE
	file_close,
	file_read,
	file_write,
	file_truncate,
	file_sync,
	file_size,
	file_lock,
	file_unlock,
	file_check_reserved,
	file_control,
	file_sector_size,
	file_device_characteristics,
	nullptr, // xShmMap
	nullptr, // xShmLock
	nullptr, // xShmBarrier
	nullptr, // xShmUnmap
	nullptr, // xFetch
	nullptr, // xUnfetch
};

/*
 * VFS
 */

void set_open_error(int rc)
{
	t_open_error = rc == IO_EBUSY ? opfs_vfs::OpenError::Locked :
		rc == IO_ENOSPC ? opfs_vfs::OpenError::NoSpace : opfs_vfs::OpenError::Other;
}

int vfs_open(sqlite3_vfs *, const char *name, sqlite3_file *file, int flags, int *out_flags)
{
	file->pMethods = nullptr;
	std::string rel, main_rel;
	if (!database_rel(name, rel, main_rel))
		return g_default->xOpen(g_default, name, file, flags, out_flags);

	std::unique_lock<std::mutex> lock(g_mutex);
	const bool is_main = (flags & SQLITE_OPEN_MAIN_DB) != 0;
	Route route;
	if (is_main) {
		route = g_nodes.count(rel) ? Route::Opfs : decide(rel);
		g_routes[rel] = route;
	} else {
		route = route_for(main_rel);
	}
	if (route == Route::Legacy) {
		lock.unlock();
		return g_default->xOpen(g_default, name, file, flags, out_flags);
	}
	if (route == Route::Error) {
		t_open_error = opfs_vfs::OpenError::Other;
		return SQLITE_CANTOPEN;
	}

	Node *node;
	auto it = g_nodes.find(rel);
	if (it != g_nodes.end()) {
		node = it->second;
	} else {
		IoCall open{IO_OPEN};
		open.path = rel.c_str();
		open.flags = ((flags & SQLITE_OPEN_CREATE) ? OPEN_CREATE : 0) | (is_main ? OPEN_LOCK : 0);
		const int fid = run_io(open);
		if (fid < 0) {
			set_open_error(fid);
			if (fid != IO_EBUSY)
				errorstream << "OPFS: cannot open " << rel << " (" << fid << ")" << std::endl;
			return fid == IO_EBUSY ? SQLITE_BUSY : fid == IO_ENOSPC ? SQLITE_FULL : SQLITE_CANTOPEN;
		}
		node = new Node();
		node->rel = rel;
		node->fid = fid;
		node->size.store(open.value > 0 ? static_cast<sqlite3_int64>(open.value) : 0);
		g_nodes[rel] = node;
		// A database created just now has no history: a journal left beside
		// it belonged to an earlier one of the same name and must not be
		// rolled back into it.
		if (is_main && open.out_flags) {
			for (const char *suffix : {"-journal", "-wal"}) {
				const std::string stale = rel + suffix;
				IoCall remove{IO_DELETE};
				remove.path = stale.c_str();
				run_io(remove);
			}
		}
	}
	node->refs++;
	if (flags & SQLITE_OPEN_DELETEONCLOSE)
		node->delete_on_close = true;

	auto *f = reinterpret_cast<OpfsFile *>(file);
	f->node = node;
	f->lock = SQLITE_LOCK_NONE;
	f->base.pMethods = &g_methods;
	if (out_flags)
		*out_flags = flags;
	return SQLITE_OK;
}

int vfs_delete(sqlite3_vfs *, const char *name, int sync_dir)
{
	std::string rel, main_rel;
	if (!database_rel(name, rel, main_rel))
		return g_default->xDelete(g_default, name, sync_dir);
	std::unique_lock<std::mutex> lock(g_mutex);
	const Route route = route_for(main_rel);
	if (route == Route::Legacy) {
		lock.unlock();
		return g_default->xDelete(g_default, name, sync_dir);
	}
	if (route == Route::Error || g_nodes.count(rel))
		return SQLITE_IOERR_DELETE;
	IoCall remove{IO_DELETE};
	remove.path = rel.c_str();
	const int rc = run_io(remove);
	if (rc == IO_ENOENT)
		return SQLITE_IOERR_DELETE_NOENT;
	return rc < 0 ? SQLITE_IOERR_DELETE : SQLITE_OK;
}

int vfs_access(sqlite3_vfs *, const char *name, int flags, int *out)
{
	std::string rel, main_rel;
	if (!database_rel(name, rel, main_rel))
		return g_default->xAccess(g_default, name, flags, out);
	std::unique_lock<std::mutex> lock(g_mutex);
	const Route route = route_for(main_rel);
	if (route == Route::Legacy) {
		lock.unlock();
		return g_default->xAccess(g_default, name, flags, out);
	}
	*out = 0;
	if (route == Route::Error)
		return SQLITE_IOERR_ACCESS;
	auto it = g_nodes.find(rel);
	if (it != g_nodes.end()) {
		*out = flags != SQLITE_ACCESS_EXISTS || it->second->size.load() > 0;
		return SQLITE_OK;
	}
	IoCall stat{IO_STAT};
	stat.path = rel.c_str();
	const int rc = run_io(stat);
	if (rc == IO_ENOENT)
		return SQLITE_OK;
	if (rc == IO_EBUSY) {
		*out = 1;
		return SQLITE_OK;
	}
	if (rc < 0)
		return SQLITE_IOERR_ACCESS;
	*out = flags != SQLITE_ACCESS_EXISTS || stat.value > 0;
	return SQLITE_OK;
}

int vfs_full_pathname(sqlite3_vfs *, const char *name, int size, char *out)
{
	return g_default->xFullPathname(g_default, name, size, out);
}

void *vfs_dl_open(sqlite3_vfs *, const char *name)
{
	return g_default->xDlOpen(g_default, name);
}

void vfs_dl_error(sqlite3_vfs *, int size, char *out)
{
	g_default->xDlError(g_default, size, out);
}

void (*vfs_dl_sym(sqlite3_vfs *, void *handle, const char *symbol))(void)
{
	return g_default->xDlSym(g_default, handle, symbol);
}

void vfs_dl_close(sqlite3_vfs *, void *handle)
{
	g_default->xDlClose(g_default, handle);
}

int vfs_randomness(sqlite3_vfs *, int size, char *out)
{
	return g_default->xRandomness(g_default, size, out);
}

int vfs_sleep(sqlite3_vfs *, int microseconds)
{
	return g_default->xSleep(g_default, microseconds);
}

int vfs_current_time(sqlite3_vfs *, double *out)
{
	return g_default->xCurrentTime(g_default, out);
}

int vfs_get_last_error(sqlite3_vfs *, int size, char *out)
{
	return g_default->xGetLastError(g_default, size, out);
}

int vfs_current_time_int64(sqlite3_vfs *, sqlite3_int64 *out)
{
	return g_default->xCurrentTimeInt64(g_default, out);
}

} // namespace

namespace opfs_vfs {

void ensure_registered()
{
	static std::once_flag once;
	std::call_once(once, [] {
		const int wanted = MAIN_THREAD_EM_ASM_INT({
			var storage = Module["luantiStorage"];
			return storage && typeof storage["backend"] === "function" &&
				storage["backend"]() === "opfs" ? 1 : 0;
		});
		if (!wanted) {
			infostream << "OPFS: not available; world databases stay on IDBFS" << std::endl;
			return;
		}
		if (sqlite3_initialize() != SQLITE_OK || !(g_default = sqlite3_vfs_find(nullptr))) {
			errorstream << "OPFS: SQLite has no default VFS to wrap" << std::endl;
			return;
		}
		std::memset(&g_vfs, 0, sizeof(g_vfs));
		g_vfs.iVersion = 2;
		g_vfs.szOsFile = std::max<int>(sizeof(OpfsFile), g_default->szOsFile);
		g_vfs.mxPathname = g_default->mxPathname;
		g_vfs.zName = "luanti-opfs";
		g_vfs.xOpen = vfs_open;
		g_vfs.xDelete = vfs_delete;
		g_vfs.xAccess = vfs_access;
		g_vfs.xFullPathname = vfs_full_pathname;
		g_vfs.xDlOpen = vfs_dl_open;
		g_vfs.xDlError = vfs_dl_error;
		g_vfs.xDlSym = vfs_dl_sym;
		g_vfs.xDlClose = vfs_dl_close;
		g_vfs.xRandomness = vfs_randomness;
		g_vfs.xSleep = vfs_sleep;
		g_vfs.xCurrentTime = vfs_current_time;
		g_vfs.xGetLastError = vfs_get_last_error;
		g_vfs.xCurrentTimeInt64 = vfs_current_time_int64;
		IoThread::get();
		if (sqlite3_vfs_register(&g_vfs, 1) != SQLITE_OK) {
			errorstream << "OPFS: could not register the SQLite VFS" << std::endl;
			return;
		}
		g_active.store(true);
		infostream << "OPFS: world databases are stored in the Origin Private File System"
			<< std::endl;
	});
}

bool active()
{
	return g_active.load();
}

OpenError take_open_error()
{
	const OpenError error = t_open_error;
	t_open_error = OpenError::None;
	return error;
}

std::string describe(OpenError error)
{
	switch (error) {
	case OpenError::Locked:
		return "This world is open in another browser tab or window. "
			"Close it there, then try again.";
	case OpenError::NoSpace:
		return "The browser has no storage space left for this world.";
	case OpenError::Other:
		return "The browser could not open this world's storage (see the log).";
	case OpenError::None:
	default:
		return "";
	}
}

} // namespace opfs_vfs

namespace {

// "worlds/<world>" for a world directory under <path_user>/worlds, else "".
std::string world_rel(const std::string &world_path)
{
	std::string path = world_path;
	while (path.size() > 1 && path.back() == '/')
		path.pop_back();
	const std::string prefix = worlds_prefix();
	if (path.compare(0, prefix.size(), prefix) != 0)
		return "";
	const std::string world = path.substr(prefix.size());
	if (world.empty() || world[0] == '.' || world.find('/') != std::string::npos)
		return "";
	return "worlds/" + world;
}

} // namespace

namespace opfs_vfs {

bool world_storage_exists(const std::string &world_path)
{
	ensure_registered();
	if (!active())
		return false;
	const std::string rel = world_rel(world_path);
	if (rel.empty())
		return false;
	IoCall stat{IO_STAT};
	stat.path = rel.c_str();
	stat.flags = STAT_DIRECTORY;
	const int rc = run_io(stat);
	if (rc == IO_ENOENT)
		return false;
	if (rc < 0) {
		// Unknown counts as taken: a new world must never land on data.
		errorstream << "OPFS: cannot look up " << rel << " (" << rc << ")" << std::endl;
	}
	return true;
}

bool remove_world_storage(const std::string &world_path)
{
	ensure_registered();
	if (!active())
		return true;
	const std::string rel = world_rel(world_path);
	if (rel.empty())
		return false;

	std::lock_guard<std::mutex> lock(g_mutex);
	for (const auto &node : g_nodes) {
		if (node.first.compare(0, rel.size() + 1, rel + "/") == 0) {
			errorstream << "OPFS: not removing " << rel << ": "
				<< node.first << " is open" << std::endl;
			return false;
		}
	}
	for (auto it = g_routes.begin(); it != g_routes.end();) {
		if (it->first.compare(0, rel.size() + 1, rel + "/") == 0)
			it = g_routes.erase(it);
		else
			++it;
	}
	IoCall remove{IO_REMOVE_TREE};
	remove.path = rel.c_str();
	const int rc = run_io(remove);
	if (rc < 0 && rc != IO_ENOENT) {
		errorstream << "OPFS: could not remove " << rel << " (" << rc << ")" << std::endl;
		return false;
	}
	return true;
}

} // namespace opfs_vfs

#endif // __EMSCRIPTEN__
