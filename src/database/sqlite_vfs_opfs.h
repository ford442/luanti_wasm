// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

#pragma once

#ifndef __EMSCRIPTEN__
#error "sqlite_vfs_opfs.h is only for the browser build"
#endif

#include <string>

// SQLite VFS that keeps world databases in the browser's Origin Private File
// System (OPFS) instead of on the IDBFS-backed Emscripten filesystem.
//
// Every SQLite read and write on the legacy filesystem is a synchronous call
// proxied to the browser main thread, which in the proxied render mode is also
// draining WebGL, so the server starved (wasm_porting.md, "Read-Write User
// Data"). Here every file operation runs on one dedicated I/O pthread that
// owns all FileSystemSyncAccessHandles (client/web/library_opfs_vfs.js); the
// calling engine thread hands it the request through shared memory and
// waits, never touching the main thread.
//
// Only "<path_user>/worlds/<world>/<name>.sqlite" and its -journal/-wal go to
// OPFS. A world whose database is still on IDBFS (not migrated yet) keeps
// using SQLite's default VFS for that database, and everything else (the
// client's own mod storage, temporary files) always does.
namespace opfs_vfs {

// Registers the VFS as SQLite's default, once, if the page chose OPFS
// (Module.luantiStorage.backend() is "opfs", see client/web/storage.js).
// Any thread; call before opening a database.
void ensure_registered();

// True once the VFS is registered.
bool active();

// Why the most recent failed open on the calling thread was refused.
enum class OpenError {
	None,
	// Another tab or window holds the database open.
	Locked,
	// The origin ran out of storage quota.
	NoSpace,
	// Anything else; details are in the log.
	Other,
};
OpenError take_open_error();

// A user-facing sentence for an open error, or an empty string for None.
std::string describe(OpenError error);

// True if OPFS holds databases for the world at `world_path` (a world
// directory under <path_user>/worlds), or if that cannot be told. A new world
// never takes such a path: whatever is there is somebody's map, and a new
// world must neither pick it up nor delete it.
bool world_storage_exists(const std::string &world_path);

// Removes the OPFS databases of the world at `world_path`. Called when a
// world is deleted, before its folder goes. No-op if the VFS is not active.
// False if the databases are open (in this or another tab) or could not be
// removed.
bool remove_world_storage(const std::string &world_path);

} // namespace opfs_vfs
