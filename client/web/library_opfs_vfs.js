// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

// Emscripten --js-library for src/database/sqlite_vfs_opfs.cpp.
//
// luanti_opfs_serve() runs on the VFS's dedicated I/O pthread (a dedicated
// worker), never on the browser main thread. It owns every
// FileSystemSyncAccessHandle of the engine's world databases: a handle can
// only be used by the worker that created it and creating one is
// asynchronous, while the engine threads that run SQLite never return to
// their event loop.
//
// Protocol: the C++ side fills the request block (IoBlock), bumps word 0 and
// waits on word 1. This loop waits on word 0 with Atomics.wait, runs the
// request and stores its sequence number in word 1. Reads, writes, truncate,
// flush and close are synchronous and are served inside the loop; open, stat,
// delete and remove-tree need promises, so the loop returns to the event loop
// and resumes from the promise's continuation. No message passes through the
// browser main thread.
//
// Files live in <OPFS root>/luanti/<path>, <path> being the database's path
// below /home/web_user/.luanti (worlds/<world>/map.sqlite). The page's side of
// the same layout is client/web/storage.js.

addToLibrary({
	luanti_opfs_serve__deps: ["$UTF8ToString"],
	luanti_opfs_serve__sig: "vp",
	/** @param {number} block Address of the IoBlock. */
	luanti_opfs_serve: function(block) {
		// Word indexes into IoBlock (sqlite_vfs_opfs.cpp).
		var REQ = block >>> 2;
		var DONE = REQ + 1;
		var OP = REQ + 2;
		var FID = REQ + 3;
		var FLAGS = REQ + 4;
		var RESULT = REQ + 5;
		var BUF = REQ + 6;
		var LEN = REQ + 7;
		var PATH = REQ + 8;
		var READY = REQ + 9;
		var OFFSET = (block + 40) >>> 3;
		var VALUE = (block + 48) >>> 3;

		var OP_OPEN = 1;
		var OP_CLOSE = 2;
		var OP_READ = 3;
		var OP_WRITE = 4;
		var OP_TRUNCATE = 5;
		var OP_FLUSH = 6;
		var OP_STAT = 8;
		var OP_DELETE = 9;
		var OP_REMOVE_TREE = 10;

		var OPEN_CREATE = 1;
		var OPEN_LOCK = 2;
		var STAT_DIRECTORY = 1;

		// Negative errno values, as sqlite_vfs_opfs.cpp reads them.
		var ENOENT = -2;
		var EIO = -5;
		var EACCES = -13;
		var EBUSY = -16;
		var ENOSPC = -28;

		/**
		 * One open database file. `release` gives back its Web Lock, if one was
		 * taken (main databases only).
		 * @typedef {{handle: FileSystemSyncAccessHandle, release: (() => void) | null}} OpenFile
		 */
		/** @type {Map<number, OpenFile>} */
		var files = new Map();
		var nextId = 1;
		var lastSeq = Atomics.load(HEAP32, REQ);
		// Sync access handles copy through a private buffer: browsers may refuse
		// a view of the (shared, possibly growable) Wasm heap.
		var scratch = new Uint8Array(1 << 16);
		/** @type {Promise<FileSystemDirectoryHandle> | null} */
		var root = null;

		/**
		 * @param {number} length
		 * @returns {Uint8Array<ArrayBuffer>}
		 */
		function scratchFor(length) {
			if (scratch.length < length)
				scratch = new Uint8Array(Math.max(length, scratch.length * 2));
			return scratch.subarray(0, length);
		}

		/**
		 * @param {any} error
		 * @param {boolean} opening InvalidStateError means "in use" only while opening.
		 * @returns {number}
		 */
		function errno(error, opening) {
			var name = error && error.name;
			if (name === "NotFoundError" || name === "TypeMismatchError")
				return ENOENT;
			if (name === "QuotaExceededError")
				return ENOSPC;
			if (name === "NoModificationAllowedError" || (opening && name === "InvalidStateError"))
				return EBUSY;
			if (name === "SecurityError" || name === "NotAllowedError")
				return EACCES;
			console.error("Luanti OPFS:", error);
			return EIO;
		}

		/**
		 * A value, or (older Safari, whose sync access handle methods returned
		 * promises) a promise of one.
		 * @template T, U
		 * @param {T | Promise<T>} value
		 * @param {(value: T) => U} next
		 * @returns {U | Promise<U>}
		 */
		function then(value, next) {
			if (value && typeof (/** @type {any} */ (value)).then === "function")
				return /** @type {Promise<T>} */ (value).then(next);
			return next(/** @type {T} */ (value));
		}

		/** @param {string} path */
		function split(path) {
			var parts = path.split("/");
			var name = /** @type {string} */ (parts.pop());
			return {parts: parts, name: name};
		}

		/**
		 * @param {string[]} parts
		 * @param {boolean} create
		 * @returns {Promise<FileSystemDirectoryHandle>}
		 */
		async function directory(parts, create) {
			if (!root) {
				root = navigator.storage.getDirectory().then(function(top) {
					return top.getDirectoryHandle("luanti", {"create": true});
				});
			}
			var dir = await root;
			for (var i = 0; i < parts.length; i++)
				dir = await dir.getDirectoryHandle(parts[i], {"create": create});
			return dir;
		}

		// A Web Lock held while the database is open, so that the launcher in
		// another tab can see the world is in use (storage.js inUse()). Resolves
		// to a release function, false if another context holds it, or null when
		// the browser has no Web Locks (the exclusive handle still protects the
		// file).
		/**
		 * @param {string} name
		 * @returns {Promise<(() => void) | false | null>}
		 */
		function lock(name) {
			var locks = navigator.locks;
			if (!locks)
				return Promise.resolve(null);
			return new Promise(function(resolve) {
				locks.request(name, {"ifAvailable": true}, function(held) {
					if (!held) {
						resolve(false);
						return undefined;
					}
					return new Promise(function(release) {
						resolve(function() { release(undefined); });
					});
				}).catch(function() { resolve(null); });
			});
		}

		/** @param {number} ms */
		function sleep(ms) {
			return new Promise(function(resolve) { setTimeout(resolve, ms); });
		}

		/**
		 * @param {string} path
		 * @param {number} flags
		 * @returns {Promise<number>}
		 */
		async function openOnce(path, flags) {
			var where = split(path);
			/** @type {(() => void) | false | null} */
			var release = null;
			if (flags & OPEN_LOCK) {
				release = await lock("luanti-db:" + path);
				if (release === false)
					return EBUSY;
			}
			try {
				var dir = await directory(where.parts, !!(flags & OPEN_CREATE));
				var created = 0;
				var file;
				try {
					file = await dir.getFileHandle(where.name);
				} catch (error) {
					if (/** @type {any} */ (error).name !== "NotFoundError" || !(flags & OPEN_CREATE))
						throw error;
					file = await dir.getFileHandle(where.name, {"create": true});
					created = 1;
				}
				// The default mode, "readwrite", is exclusive: a second tab
				// cannot open the file at all, whatever its build does with
				// Web Locks. wasm_porting.md ("Read-Write User Data") says why
				// "readwrite-unsafe" is not used.
				var handle = await file.createSyncAccessHandle();
				var size = await handle.getSize();
				var id = nextId++;
				files.set(id, {handle: handle, release: release || null});
				HEAPF64[VALUE] = size;
				HEAP32[FLAGS] = created;
				return id;
			} catch (error) {
				if (release)
					release();
				return errno(error, true);
			}
		}

		// A reload starts the new page while the old page's workers may still
		// hold their handles and locks for a moment (about two seconds in
		// Chrome), so "busy" is retried for about six seconds before it means
		// another tab.
		/**
		 * @param {string} path
		 * @param {number} flags
		 * @returns {Promise<number>}
		 */
		async function open(path, flags) {
			var result = await openOnce(path, flags);
			for (var delay = 100; result === EBUSY && delay <= 3200; delay *= 2) {
				await sleep(delay);
				result = await openOnce(path, flags);
			}
			return result;
		}

		/**
		 * @param {string} path
		 * @param {number} flags
		 * @returns {Promise<number>}
		 */
		async function stat(path, flags) {
			var where = split(path);
			var dir = await directory(where.parts, false);
			if (flags & STAT_DIRECTORY) {
				await dir.getDirectoryHandle(where.name);
				HEAPF64[VALUE] = 0;
				return 0;
			}
			var file = await (await dir.getFileHandle(where.name)).getFile();
			HEAPF64[VALUE] = file.size;
			return 0;
		}

		/**
		 * @param {string} path
		 * @param {boolean} recursive
		 * @returns {Promise<number>}
		 */
		async function remove(path, recursive) {
			var where = split(path);
			var dir = await directory(where.parts, false);
			await dir.removeEntry(where.name, {"recursive": recursive});
			return 0;
		}

		/** @param {number} fid */
		function opened(fid) {
			var file = files.get(fid);
			if (!file)
				throw new Error("no open OPFS file " + fid);
			return file;
		}

		/** @returns {number | Promise<number>} */
		function dispatch() {
			var op = HEAP32[OP];
			var fid = HEAP32[FID];
			var buf = HEAPU32[BUF];
			var length = HEAPU32[LEN];
			var at = HEAPF64[OFFSET];
			var bytes;
			switch (op) {
			case OP_READ:
				bytes = scratchFor(length);
				var target = bytes;
				return then(opened(fid).handle.read(target, {"at": at}), function(count) {
					HEAPU8.set(target.subarray(0, count), buf);
					return count;
				});
			case OP_WRITE:
				bytes = scratchFor(length);
				bytes.set(HEAPU8.subarray(buf, buf + length));
				return then(opened(fid).handle.write(bytes, {"at": at}), function(count) {
					return count;
				});
			case OP_TRUNCATE:
				return then(opened(fid).handle.truncate(at), function() { return 0; });
			case OP_FLUSH:
				return then(opened(fid).handle.flush(), function() { return 0; });
			case OP_CLOSE:
				var file = opened(fid);
				files.delete(fid);
				return then(file.handle.close(), /** @returns {any} */ function() {
					if (!file.release)
						return 0;
					// The lock is only given back once this worker runs its
					// microtasks, which Atomics.wait never lets it do.
					file.release();
					return Promise.resolve(0);
				});
			case OP_OPEN:
				return open(UTF8ToString(HEAPU32[PATH]), HEAP32[FLAGS]);
			case OP_STAT:
				return stat(UTF8ToString(HEAPU32[PATH]), HEAP32[FLAGS]);
			case OP_DELETE:
				return remove(UTF8ToString(HEAPU32[PATH]), false);
			case OP_REMOVE_TREE:
				return remove(UTF8ToString(HEAPU32[PATH]), true);
			}
			return EIO;
		}

		/**
		 * @param {number} seq
		 * @param {number} result
		 */
		function finish(seq, result) {
			HEAP32[RESULT] = result;
			Atomics.store(HEAP32, DONE, seq);
			Atomics.notify(HEAP32, DONE);
		}

		function serve() {
			for (;;) {
				var seq = Atomics.load(HEAP32, REQ);
				if (seq === lastSeq) {
					Atomics.wait(HEAP32, REQ, seq);
					continue;
				}
				lastSeq = seq;
				/** @type {number | Promise<number>} */
				var result;
				try {
					result = dispatch();
				} catch (error) {
					result = errno(error, false);
				}
				if (typeof result !== "number") {
					var pending = seq;
					result.then(function(value) { return value; }, function(error) {
						return errno(error, false);
					}).then(function(value) {
						finish(pending, value);
						serve();
					});
					return;
				}
				finish(seq, result);
			}
		}

		Atomics.store(HEAP32, READY, 1);
		Atomics.notify(HEAP32, READY);
		serve();
	}
});
