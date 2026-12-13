// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

// World databases in the Origin Private File System (OPFS): the page's side.
//
// The engine keeps every world's SQLite databases (map, players, auth, mod
// storage, rollback) in OPFS through its own SQLite VFS
// (src/database/sqlite_vfs_opfs.cpp, client/web/library_opfs_vfs.js). The rest
// of the user data -- world.mt, settings, thumbnails -- stays on IDBFS. This
// file decides which of the two backends this page uses, and gives worlds.js
// what it needs to list, copy, export, import and delete the OPFS half of a
// world from the browser main thread, where only the asynchronous OPFS API
// exists. It never holds a file open between calls, so it never takes a
// file the engine needs.
//
// Layout, below <OPFS root>/luanti:
//   worlds/<world>/<name>.sqlite[-journal|-wal]  the databases
//   worlds/<world>/<name>.sqlite.migrating       an unfinished copy from IDBFS
//   backups/<world>/<stamp>.luantiworld          the export taken before migrating
//   journal/<id>.json                            a world operation in progress
//
// Backend: "opfs" when a dedicated worker can create, write, read and remove
// a FileSystemSyncAccessHandle (what the engine's I/O thread needs), else
// "idbfs" -- every database then stays on IDBFS, as before. The page can force
// IDBFS with ?storage=idbfs or Module.luantiStorageOptions = {backend: "idbfs"}.
//
// Journal: worlds.js changes the OPFS half and the IDBFS half of a world in
// separate steps. Before it starts it writes the names of the worlds involved
// here; when it is done it removes the entry. On the next start, for each
// world of an entry that is left over, the OPFS half is kept exactly when the
// IDBFS half (the world folder, with world.mt) exists, which is the state
// worlds.js commits last when it adds a world and first when it removes one.

(function() {
	"use strict";
	if (typeof window === "undefined" && typeof document === "undefined")
		return;

	/** @typedef {{name: string, size: number, mtime: number, file: File}} StorageFile */
	/** @typedef {{world: string, name: string, size: number, created: number}} StorageBackup */
	/** @typedef {{write: (bytes: Uint8Array) => Promise<void>, close: () => Promise<void>, abort: () => Promise<void>}} StorageWriter */
	/** @typedef {{id: number, op: string, path?: string, from?: string, to?: string, data?: ArrayBuffer, writer?: number}} HelperRequest */
	/** @typedef {{id: number, result?: unknown, error?: {name: string, message: string}}} HelperReply */

	// Database files of a world: directly in its folder, as SQLite names them.
	var DATABASE = /^[^/]+\.sqlite(-journal|-wal)?$/;
	var MARKER = ".migrating";
	var CHUNK = 4 << 20;
	var IDLE_MS = 30000;
	var PROBE_MS = 10000;

	var options = Module["luantiStorageOptions"] || {};
	/** @type {"pending" | "opfs" | "idbfs"} */
	var backend = "pending";
	/** @type {string | null} */
	var reason = null;
	/** @type {Promise<string> | null} */
	var deciding = null;

	/**
	 * @param {string} message
	 * @param {string} code
	 * @returns {Error & {code: string}}
	 */
	function storageError(message, code) {
		var error = /** @type {Error & {code: string}} */ (new Error(message));
		error.name = "LuantiStorageError";
		error.code = code;
		return error;
	}

	/** @param {any} error */
	function inUseError(error) {
		var name = error && error.name;
		return name === "NoModificationAllowedError" || name === "InvalidStateError";
	}

	/** @param {any} error */
	function notFound(error) {
		var name = error && error.name;
		return name === "NotFoundError" || name === "TypeMismatchError";
	}

	/**
	 * A world name is one path component (worlds.js validates it); refuse
	 * anything that could leave the world's directory.
	 * @param {string} world
	 * @returns {string}
	 */
	function checkWorld(world) {
		world = String(world || "");
		if (!world || world.charAt(0) === "." || world.indexOf("/") !== -1 || world.indexOf("\0") !== -1)
			throw storageError("Not a world name: " + JSON.stringify(world), "invalid");
		return world;
	}

	/**
	 * @param {string} name
	 * @returns {boolean}
	 */
	function isDatabase(name) {
		return DATABASE.test(name);
	}

	/**
	 * The main database a database file belongs to ("map.sqlite" for
	 * "map.sqlite-journal").
	 * @param {string} name
	 * @returns {string}
	 */
	function mainOf(name) {
		return name.replace(/-(journal|wal)$/, "");
	}

	// -------------------------------------------------------- main thread OPFS

	/** @type {Promise<FileSystemDirectoryHandle> | null} */
	var top = null;

	/** @returns {Promise<FileSystemDirectoryHandle>} */
	function root() {
		if (!top) {
			top = navigator.storage.getDirectory().then(function(origin) {
				return origin.getDirectoryHandle("luanti", {"create": true});
			});
			top.catch(function() { top = null; });
		}
		return top;
	}

	/**
	 * @param {string[]} parts
	 * @returns {Promise<FileSystemDirectoryHandle | null>}
	 */
	async function directory(parts) {
		var dir = await root();
		for (var i = 0; i < parts.length; i++) {
			try {
				dir = await dir.getDirectoryHandle(parts[i]);
			} catch (error) {
				if (notFound(error))
					return null;
				throw error;
			}
		}
		return dir;
	}

	/**
	 * @param {FileSystemDirectoryHandle} dir
	 * @returns {Promise<Array<[string, FileSystemHandle]>>}
	 */
	async function entries(dir) {
		/** @type {Array<[string, FileSystemHandle]>} */
		var out = [];
		// @ts-ignore entries() is missing from some DOM typings
		for await (var entry of dir.entries())
			out.push(entry);
		out.sort(function(a, b) { return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0; });
		return out;
	}

	/**
	 * Removes `name` from the directory at `parts`, recursively. Nothing there
	 * is fine; a file another tab (or the engine) has open is refused.
	 * @param {string[]} parts
	 * @param {string} name
	 * @returns {Promise<void>}
	 */
	async function removeEntry(parts, name) {
		var dir = await directory(parts);
		if (!dir)
			return;
		try {
			await dir.removeEntry(name, {"recursive": true});
		} catch (error) {
			if (notFound(error))
				return;
			if (inUseError(error))
				throw storageError("This world is open in another browser tab or window.", "in-use");
			throw error;
		}
	}

	/**
	 * @param {string} world
	 * @param {string} name
	 * @returns {Promise<File | null>}
	 */
	async function file(world, name) {
		var dir = await directory(["worlds", checkWorld(world)]);
		if (!dir)
			return null;
		try {
			return await (await dir.getFileHandle(name)).getFile();
		} catch (error) {
			if (notFound(error))
				return null;
			if (inUseError(error))
				throw storageError("This world is open in another browser tab or window.", "in-use");
			throw error;
		}
	}

	// The databases of a world as the engine would open them: a database
	// with an unfinished copy (a .migrating marker) is still on IDBFS, so its
	// OPFS files are left out.
	/**
	 * @param {string} world
	 * @returns {Promise<StorageFile[]>}
	 */
	async function worldFiles(world) {
		var dir = await directory(["worlds", checkWorld(world)]);
		if (!dir)
			return [];
		var list = await entries(dir);
		/** @type {Record<string, boolean>} */
		var pending = {};
		list.forEach(function(entry) {
			if (entry[0].endsWith(MARKER))
				pending[entry[0].slice(0, -MARKER.length)] = true;
		});
		/** @type {StorageFile[]} */
		var out = [];
		for (var i = 0; i < list.length; i++) {
			var name = list[i][0];
			var handle = list[i][1];
			if (handle.kind !== "file" || !isDatabase(name) || pending[mainOf(name)])
				continue;
			var data;
			try {
				data = await /** @type {FileSystemFileHandle} */ (handle).getFile();
			} catch (error) {
				if (notFound(error))
					continue;
				if (inUseError(error))
					throw storageError("This world is open in another browser tab or window.", "in-use");
				throw error;
			}
			out.push({"name": name, "size": data.size, "mtime": data.lastModified || 0, "file": data});
		}
		return out;
	}

	/**
	 * @param {string} world
	 * @returns {Promise<boolean>}
	 */
	async function worldExists(world) {
		return !!(await directory(["worlds", checkWorld(world)]));
	}

	/**
	 * @param {string} world
	 * @returns {Promise<string[]>} Names in the world's OPFS directory, markers included.
	 */
	async function worldEntries(world) {
		var dir = await directory(["worlds", checkWorld(world)]);
		if (!dir)
			return [];
		return (await entries(dir)).map(function(entry) { return entry[0]; });
	}

	/**
	 * @param {string} world
	 * @returns {Promise<void>}
	 */
	function removeWorld(world) {
		return removeEntry(["worlds"], checkWorld(world));
	}

	/**
	 * @param {string} world
	 * @param {string} name
	 * @returns {Promise<void>}
	 */
	function removeFile(world, name) {
		return removeEntry(["worlds", checkWorld(world)], name);
	}

	// Whether the engine of another tab (or this one) has one of the world's
	// databases open: the I/O thread holds a Web Lock per open database.
	/**
	 * @param {string} world
	 * @returns {Promise<boolean>}
	 */
	async function inUse(world) {
		var locks = navigator.locks;
		if (!locks || typeof locks.query !== "function")
			return false;
		var prefix = "luanti-db:worlds/" + checkWorld(world) + "/";
		var state = await locks.query();
		return (state.held || []).some(function(lock) {
			return String(lock.name || "").indexOf(prefix) === 0;
		});
	}

	// ------------------------------------------------------------ helper worker

	// Writes need a FileSystemSyncAccessHandle (the only OPFS write API every
	// OPFS browser has), which exists only in dedicated workers. The helper
	// opens one per call and closes it before it answers.
	function helperMain() {
		/** @type {Promise<FileSystemDirectoryHandle> | null} */
		var base = null;
		/** @type {Map<number, {handle: any, at: number, dir: FileSystemDirectoryHandle, name: string}>} */
		var writers = new Map();
		var nextWriter = 1;

		function rootDir() {
			if (!base) {
				base = navigator.storage.getDirectory().then(function(origin) {
					return origin.getDirectoryHandle("luanti", {"create": true});
				});
			}
			return base;
		}

		/**
		 * @param {string} path
		 * @param {boolean} create
		 */
		async function parent(path, create) {
			var parts = path.split("/");
			var name = /** @type {string} */ (parts.pop());
			var dir = await rootDir();
			for (var i = 0; i < parts.length; i++)
				dir = await dir.getDirectoryHandle(parts[i], {"create": create});
			return {dir: dir, name: name};
		}

		/** @param {FileSystemDirectoryHandle} dir */
		async function list(dir) {
			/** @type {Array<[string, FileSystemHandle]>} */
			var out = [];
			// @ts-ignore entries() is missing from some DOM typings
			for await (var entry of dir.entries())
				out.push(entry);
			return out;
		}

		/**
		 * @param {FileSystemFileHandle} from
		 * @param {FileSystemDirectoryHandle} dir
		 * @param {string} name
		 */
		async function copyFile(from, dir, name) {
			var source = await /** @type {any} */ (from).createSyncAccessHandle();
			try {
				var target = await /** @type {any} */ (await dir.getFileHandle(name, {"create": true})).createSyncAccessHandle();
				try {
					await target.truncate(0);
					var size = await source.getSize();
					var buffer = new Uint8Array(Math.min(size, 4 << 20) || 1);
					for (var at = 0; at < size; at += buffer.length) {
						var length = Math.min(buffer.length, size - at);
						var view = buffer.subarray(0, length);
						if (await source.read(view, {"at": at}) !== length)
							throw new Error("short read copying " + name);
						if (await target.write(view, {"at": at}) !== length)
							throw new Error("short write copying " + name);
					}
					await target.flush();
				} finally {
					await target.close();
				}
			} finally {
				await source.close();
			}
		}

		/**
		 * @param {FileSystemDirectoryHandle} from
		 * @param {FileSystemDirectoryHandle} to
		 */
		async function copyTree(from, to) {
			var items = await list(from);
			for (var i = 0; i < items.length; i++) {
				var name = items[i][0];
				var handle = items[i][1];
				if (handle.kind === "directory")
					await copyTree(/** @type {FileSystemDirectoryHandle} */ (handle),
						await to.getDirectoryHandle(name, {"create": true}));
				else
					await copyFile(/** @type {FileSystemFileHandle} */ (handle), to, name);
			}
		}

		/** @type {Record<string, (message: any) => Promise<unknown>>} */
		var ops = {
			"probe": async function() {
				var dir = await rootDir();
				var name = ".probe-" + Math.random().toString(36).slice(2);
				var handle = await dir.getFileHandle(name, {"create": true});
				try {
					var access = await /** @type {any} */ (handle).createSyncAccessHandle();
					try {
						var data = new Uint8Array([0x4c, 0x75, 0x61, 0x6e]);
						await access.write(data, {"at": 0});
						await access.flush();
						var back = new Uint8Array(4);
						if (await access.read(back, {"at": 0}) !== 4 || back.join() !== data.join())
							throw new Error("read-back mismatch");
					} finally {
						await access.close();
					}
				} finally {
					await dir.removeEntry(name);
				}
				return true;
			},
			// Creates (or empties) a file for appending.
			"begin": async function(message) {
				var where = await parent(message["path"], true);
				var access = await /** @type {any} */ (await where.dir.getFileHandle(where.name, {"create": true}))
					.createSyncAccessHandle();
				try {
					await access.truncate(0);
				} catch (error) {
					await access.close();
					throw error;
				}
				var id = nextWriter++;
				writers.set(id, {handle: access, at: 0, dir: where.dir, name: where.name});
				return id;
			},
			"append": async function(message) {
				var writer = writers.get(message["writer"]);
				if (!writer)
					throw new Error("no such writer");
				var bytes = new Uint8Array(message["data"]);
				var written = await writer.handle.write(bytes, {"at": writer.at});
				if (written !== bytes.length)
					throw new Error("short write");
				writer.at += written;
				return written;
			},
			"end": async function(message) {
				var writer = writers.get(message["writer"]);
				if (!writer)
					throw new Error("no such writer");
				writers.delete(message["writer"]);
				try {
					await writer.handle.flush();
				} finally {
					await writer.handle.close();
				}
				return writer.at;
			},
			"cancel": async function(message) {
				var writer = writers.get(message["writer"]);
				if (!writer)
					return false;
				writers.delete(message["writer"]);
				try {
					await writer.handle.close();
				} finally {
					await writer.dir.removeEntry(writer.name).catch(function() {});
				}
				return true;
			},
			"copyTree": async function(message) {
				var from = await parent(message["from"], false);
				var source = await from.dir.getDirectoryHandle(from.name);
				var to = await parent(message["to"], true);
				var target = await to.dir.getDirectoryHandle(to.name, {"create": true});
				await copyTree(source, target);
				return true;
			}
		};

		// One request at a time, in order.
		var queue = Promise.resolve();
		self.onmessage = function(event) {
			var message = event.data;
			queue = queue.then(function() {
				var op = ops[message["op"]];
				return (op ? op(message) : Promise.reject(new Error("unknown op " + message["op"])))
					.then(function(result) {
						self.postMessage({"id": message["id"], "result": result});
					}, function(error) {
						self.postMessage({"id": message["id"], "error": {
							"name": String(error && error.name || "Error"),
							"message": String(error && error.message || error)
						}});
					});
			});
		};
	}

	/** @type {Worker | null} */
	var helper = null;
	/** @type {Map<number, {resolve: (value: any) => void, reject: (error: Error) => void}>} */
	var calls = new Map();
	var nextCall = 1;
	/** @type {ReturnType<typeof setTimeout> | null} */
	var idleTimer = null;
	var openWriters = 0;

	function stopHelper() {
		if (helper)
			helper.terminate();
		helper = null;
		calls.forEach(function(call) {
			call.reject(storageError("The storage helper stopped.", "storage"));
		});
		calls.clear();
	}

	function scheduleIdle() {
		if (idleTimer)
			clearTimeout(idleTimer);
		idleTimer = setTimeout(function() {
			idleTimer = null;
			if (!calls.size && !openWriters)
				stopHelper();
		}, IDLE_MS);
	}

	/**
	 * @param {string} op
	 * @param {Record<string, unknown>} [message]
	 * @param {Transferable[]} [transfer]
	 * @returns {Promise<any>}
	 */
	function call(op, message, transfer) {
		if (!helper) {
			var source = "(" + helperMain.toString() + ")();";
			var url = URL.createObjectURL(new Blob([source], {"type": "text/javascript"}));
			try {
				helper = new Worker(url, {"name": "luanti-storage"});
			} finally {
				URL.revokeObjectURL(url);
			}
			helper.onmessage = function(event) {
				/** @type {HelperReply} */
				var reply = event.data;
				var pending = calls.get(reply["id"]);
				if (!pending)
					return;
				calls.delete(reply["id"]);
				if (reply["error"]) {
					var error = new Error(reply["error"]["message"]);
					error.name = reply["error"]["name"];
					if (inUseError(error))
						pending.reject(storageError("This world is open in another browser tab or window.", "in-use"));
					else if (error.name === "QuotaExceededError")
						pending.reject(storageError("The browser has no storage space left.", "quota"));
					else
						pending.reject(error);
				} else {
					pending.resolve(reply["result"]);
				}
				scheduleIdle();
			};
			helper.onerror = function(event) {
				event.preventDefault();
				var failed = helper;
				stopHelper();
				if (failed)
					console.error("Luanti storage helper failed", event.message);
			};
		}
		var id = nextCall++;
		var request = Object.assign({"id": id, "op": op}, message || {});
		var worker = helper;
		return new Promise(function(resolve, reject) {
			calls.set(id, {resolve: resolve, reject: reject});
			worker.postMessage(request, transfer || []);
		});
	}

	/**
	 * A file written in pieces through the helper. It replaces whatever was
	 * at `path` (relative to the luanti directory) once the first piece goes in.
	 * @param {string} path
	 * @returns {Promise<StorageWriter>}
	 */
	async function writer(path) {
		var id = await call("begin", {"path": path});
		openWriters++;
		var open = true;
		/** @param {string} op */
		function finish(op) {
			if (!open)
				return Promise.resolve();
			open = false;
			openWriters--;
			return call(op, {"writer": id}).then(function() {});
		}
		return {
			"write": function(bytes) {
				if (!open)
					return Promise.reject(new Error("writer is closed"));
				// The helper takes the bytes: hand it a copy it owns.
				var copy = bytes.slice();
				return call("append", {"writer": id, "data": copy.buffer}, [copy.buffer]).then(function() {});
			},
			"close": function() { return finish("end"); },
			"abort": function() { return finish("cancel").catch(function() {}); }
		};
	}

	/**
	 * @param {string} world
	 * @param {string} name
	 * @returns {Promise<StorageWriter>}
	 */
	function worldWriter(world, name) {
		return writer("worlds/" + checkWorld(world) + "/" + name);
	}

	/**
	 * Copies a world's OPFS directory (the target must not exist yet).
	 * @param {string} from
	 * @param {string} to
	 * @returns {Promise<void>}
	 */
	async function copyWorld(from, to) {
		checkWorld(from);
		checkWorld(to);
		if (!(await worldExists(from)))
			return;
		if (await worldExists(to))
			throw storageError("Storage for " + to + " already exists.", "exists");
		await call("copyTree", {"from": "worlds/" + from, "to": "worlds/" + to});
	}

	// ----------------------------------------------------------------- journal

	/**
	 * Records that the worlds' OPFS and IDBFS halves are about to change.
	 * The returned function removes the entry again.
	 * @param {string} operation
	 * @param {string[]} worlds
	 * @returns {Promise<() => Promise<void>>}
	 */
	async function journal(operation, worlds) {
		worlds.forEach(checkWorld);
		var id = Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
		var name = id + ".json";
		/** @type {(() => void) | null} */
		var release = null;
		var locks = navigator.locks;
		if (locks && typeof locks.request === "function") {
			release = await new Promise(function(resolve) {
				locks.request("luanti-journal:" + id, function() {
					return new Promise(function(done) {
						resolve(function() { done(undefined); });
					});
				}).catch(function() { resolve(null); });
			});
		}
		var out = await writer("journal/" + name);
		try {
			await out.write(new TextEncoder().encode(JSON.stringify({
				"operation": operation, "worlds": worlds, "time": Date.now()})));
			await out.close();
		} catch (error) {
			await out.abort();
			if (release)
				release();
			throw error;
		}
		return async function() {
			try {
				await removeEntry(["journal"], name);
			} finally {
				if (release)
					release();
			}
		};
	}

	// For every left-over entry whose operation is not still running in
	// another tab: keep a world's OPFS half exactly if hasWorld(world).
	/**
	 * @param {(world: string) => boolean} hasWorld
	 * @returns {Promise<string[]>} The worlds whose OPFS half was removed.
	 */
	async function recover(hasWorld) {
		var dir = await directory(["journal"]);
		if (!dir)
			return [];
		/** @type {string[]} */
		var removed = [];
		var list = await entries(dir);
		for (var i = 0; i < list.length; i++) {
			var name = list[i][0];
			if (!/\.json$/.test(name) || list[i][1].kind !== "file")
				continue;
			var id = name.slice(0, -5);
			var locks = navigator.locks;
			if (locks && typeof locks.query === "function") {
				var state = await locks.query();
				var running = (state.held || []).some(function(lock) {
					return lock.name === "luanti-journal:" + id;
				});
				if (running)
					continue;
			}
			var entry;
			try {
				var text = await (await /** @type {FileSystemFileHandle} */ (list[i][1]).getFile()).text();
				entry = JSON.parse(text);
			} catch (error) {
				// Written but never completed: the operation did not start.
				entry = {"worlds": []};
			}
			var worlds = Array.isArray(entry["worlds"]) ? entry["worlds"] : [];
			for (var j = 0; j < worlds.length; j++) {
				var world = String(worlds[j]);
				try {
					checkWorld(world);
				} catch (_) {
					continue;
				}
				if (!hasWorld(world) && await worldExists(world)) {
					await removeWorld(world);
					removed.push(world);
				}
			}
			await removeEntry(["journal"], name);
		}
		return removed;
	}

	// ----------------------------------------------------------------- backups

	/**
	 * @param {string} world
	 * @returns {string}
	 */
	function backupPath(world) {
		var stamp = new Date().toISOString().replace(/[:.]/g, "-");
		return "backups/" + checkWorld(world) + "/" + stamp + ".luantiworld";
	}

	/**
	 * @param {string} [world] One world's backups, or all of them.
	 * @returns {Promise<StorageBackup[]>}
	 */
	async function backups(world) {
		var dir = await directory(["backups"]);
		if (!dir)
			return [];
		var worlds = world ? [checkWorld(world)] :
			(await entries(dir)).filter(function(entry) { return entry[1].kind === "directory"; })
				.map(function(entry) { return entry[0]; });
		/** @type {StorageBackup[]} */
		var out = [];
		for (var i = 0; i < worlds.length; i++) {
			var sub = await directory(["backups", worlds[i]]);
			if (!sub)
				continue;
			var list = await entries(sub);
			for (var j = 0; j < list.length; j++) {
				if (list[j][1].kind !== "file" || !/\.luantiworld$/.test(list[j][0]))
					continue;
				var data = await /** @type {FileSystemFileHandle} */ (list[j][1]).getFile();
				out.push({"world": worlds[i], "name": list[j][0], "size": data.size,
					"created": data.lastModified || 0});
			}
		}
		return out;
	}

	/**
	 * @param {string} world
	 * @param {string} name
	 * @returns {Promise<File | null>}
	 */
	async function backupFile(world, name) {
		var dir = await directory(["backups", checkWorld(world)]);
		if (!dir || !/^[^/]+\.luantiworld$/.test(name))
			return null;
		try {
			return await (await dir.getFileHandle(name)).getFile();
		} catch (error) {
			if (notFound(error))
				return null;
			throw error;
		}
	}

	/**
	 * @param {string} world
	 * @returns {Promise<void>}
	 */
	function removeBackups(world) {
		return removeEntry(["backups"], checkWorld(world));
	}

	/**
	 * @param {string} from
	 * @param {string} to
	 * @returns {Promise<void>}
	 */
	async function moveBackups(from, to) {
		checkWorld(from);
		checkWorld(to);
		if (!(await directory(["backups", from])))
			return;
		await call("copyTree", {"from": "backups/" + from, "to": "backups/" + to});
		await removeBackups(from);
	}

	// ------------------------------------------------------------------ backend

	/** @returns {string} */
	function requestedBackend() {
		try {
			var query = new URLSearchParams(location.search).get("storage");
			if (query === "idbfs" || query === "opfs")
				return query;
		} catch (_) {}
		return options["backend"] === "idbfs" ? "idbfs" : "auto";
	}

	/** @returns {Promise<string>} */
	function decide() {
		if (deciding)
			return deciding;
		deciding = (async function() {
			if (requestedBackend() === "idbfs") {
				reason = "requested";
			} else if (typeof navigator === "undefined" || !navigator.storage ||
					typeof navigator.storage.getDirectory !== "function" || typeof Worker !== "function") {
				reason = "unsupported";
			} else {
				try {
					// A probe that never answers must not hold the engine back.
					await Promise.race([call("probe"), new Promise(function(_, reject) {
						setTimeout(function() { reject(new Error("the OPFS probe timed out")); }, PROBE_MS);
					})]);
					backend = "opfs";
					return backend;
				} catch (error) {
					stopHelper();
					reason = String(/** @type {any} */ (error) && /** @type {any} */ (error).message || error);
					console.warn("Luanti: OPFS is not usable here; worlds stay on IDBFS:", error);
				}
			}
			backend = "idbfs";
			return backend;
		})();
		return deciding;
	}

	Module["luantiStorage"] = {
		// "opfs" or "idbfs" once decided (before the engine starts), else "pending".
		"backend": function() { return backend; },
		// Why the backend is "idbfs", if it is.
		"reason": function() { return reason; },
		"decide": decide,
		"isDatabase": isDatabase,
		"mainOf": mainOf,
		"marker": MARKER,
		"worldFiles": worldFiles,
		"worldEntries": worldEntries,
		"worldExists": worldExists,
		"file": file,
		"writer": worldWriter,
		"removeFile": removeFile,
		"removeWorld": removeWorld,
		"copyWorld": copyWorld,
		"inUse": inUse,
		"journal": journal,
		"recover": recover,
		"backupWriter": function(/** @type {string} */ world) { return writer(backupPath(world)); },
		"backups": backups,
		"backupFile": backupFile,
		"removeBackups": removeBackups,
		"moveBackups": moveBackups,
		"stopHelper": stopHelper,
		"chunk": CHUNK
	};
})();
