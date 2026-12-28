// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

// World library: list, create, rename, duplicate, delete, export and import
// singleplayer worlds stored under /home/web_user/.luanti/worlds.
//
// This is an Emscripten --pre-js that runs after persistence.js and
// storage.js and installs Module.luantiPersistence.library. Every operation
// runs on the browser main thread before the engine starts (the launcher
// hides itself once callMain runs), so no world of this tab is ever open in
// SQLite while it is copied, zipped or replaced; a world another tab has open
// is refused ("in-use").
//
// A world is its folder on the Emscripten filesystem (IDBFS) plus, when the
// page uses OPFS (storage.js), its SQLite databases in OPFS. Changes that
// touch both halves are recorded in storage.js's journal first, add to OPFS
// before the folder is committed and remove from OPFS only after it is, so a
// tab closed half way leaves a world whole or gone, never a mix. Worlds whose
// databases are still on IDBFS (made before OPFS was used) are copied over
// once, at startup, by prepareStorage below.
//
// Archives (.luantiworld) are plain zip files:
//   luanti-world.json   manifest (format, engine, game, required content)
//   world/...           the world directory, world.mt at world/world.mt
// Import also accepts a zip of a bare world folder (world.mt at the root or
// in a single top-level directory), which is what an OS "compress folder"
// produces from a native Luanti world.
//
// Zip handling is done in the page (zip.js, a --pre-js before this one)
// rather than with libzip: it streams entry by entry (a world is never held
// twice in memory), keeps the browser UI thread responsive, and needs no engine
// relink to change. Only stored and deflated entries without zip64 or
// encryption are read, which covers every mainstream zip tool.
/* global LuantiZip */

(function() {
	"use strict";
	if (typeof window === "undefined" && typeof document === "undefined")
		return;

	/** @typedef {Record<string, string>} ConfValues Parsed `key = value` text (world.mt, game.conf). */

	/** @typedef {Record<string, unknown>} LibraryMeta The JSON in web_library.json: created, lastPlayed, imported, source. */

	/** @typedef {{rel: string, path: string, size: number, mtime: number}} WorldFile One file below a world directory. */

	/**
	 * One file of a world wherever it is stored (worldContents).
	 * @typedef {{rel: string, size: number, mtime: number, source: "idbfs" | "opfs",
	 *   read: ChunkReader}} WorldEntry
	 */

	/**
	 * What prepareStorage did (Module.luantiWorlds.migration()).
	 * @typedef {{backend: string, migrated: string[], failed: Array<{world: string, error: string}>,
	 *   backups: string[], recovered: string[]}} MigrationReport
	 */

	/** @typedef {{id: string, title: string, source: "bundled" | "installed"}} WorldGame */

	/** @typedef {{usage: number | null, quota: number | null, persisted: boolean | null}} StorageInfo */

	/** @typedef {(done: number, total: number) => void} ProgressCallback */

	/** @typedef {{writable?: WorldWritable, onProgress?: ProgressCallback, store?: boolean, preferLegacy?: boolean}} ExportOptions */
	/** @typedef {{name?: string, fileName?: string, source?: string | null, onProgress?: ProgressCallback}} ImportOptions */
	/** @typedef {{fileName?: string, games?: WorldGame[]}} InspectOptions */
	/** @typedef {{signal?: AbortSignal, onProgress?: ProgressCallback}} FetchOptions */
	/** @typedef {{name?: string, game?: string, seed?: string | null, creative?: boolean, damage?: boolean}} CreateOptions */

	/**
	 * luanti-world.json. Read from an untrusted archive, so inspect() checks `format`.
	 * @typedef {{format: number, kind?: string, name?: string, game?: string, engine?: string,
	 *   exported?: string, files?: number, bytes?: number, content?: LuantiWorldArchivePlan["content"]}} WorldManifest
	 */

	/**
	 * What importing would do, plus the entries to extract (inspect).
	 * @typedef {ZipEntry & {path: string}} CheckedEntry An entry with its checked path.
	 * @typedef {LuantiWorldArchivePlan & {_entries: CheckedEntry[], _prefix: string}} WorldPlan
	 */

	var ROOT = "/home/web_user/.luanti";
	var WORLDS = ROOT + "/worlds";
	var LIBRARY_FILE = "web_library.json";
	var THUMBNAIL_FILE = "web_thumbnail.jpg";
	var MANIFEST_NAME = "luanti-world.json";
	var ARCHIVE_FORMAT = 1;
	var CHUNK = LuantiZip.CHUNK;
	var MAX_CONF_BYTES = 256 * 1024;
	// SQLite database files directly in a world folder; in OPFS when the page
	// uses it (src/database/sqlite_vfs_opfs.cpp routes the same names).
	var DATABASE = /^[^/]+\.sqlite(-journal|-wal)?$/;
	// The first bytes of a rollback journal that still has to be played back.
	// A journal without them (zeroed, as SQLite leaves it in exclusive
	// locking mode) holds nothing and is not exported.
	var HOT_JOURNAL = [0xd9, 0xd5, 0x05, 0xf9, 0x20, 0xa1, 0x63, 0xd7];

	var storage = Module["luantiStorage"] || null;
	// storage.js, once it chose OPFS; null while worlds live wholly on IDBFS.
	/** @returns {LuantiStorage | null} */
	function opfs() {
		return storage && storage["backend"]() === "opfs" ? storage : null;
	}

	// Caps for anything imported. The whole world lives in memory while IDBFS
	// is the backend, so these are well below the Wasm heap limit. An embedder
	// or test may lower them with Module.luantiWorldLimits.
	/** @type {Limits} */
	var limits = {
		"archiveBytes": 512 * 1024 * 1024,
		"uncompressedBytes": 1024 * 1024 * 1024,
		"entries": 50000,
		"pathDepth": 24,
		"nameBytes": 255
	};
	var overrides = Module["luantiWorldLimits"] || {};
	Object.keys(limits).forEach(/** @param {LimitKey} key */ function(key) {
		if (typeof overrides[key] === "number" && overrides[key] > 0)
			limits[key] = overrides[key];
	});

	var LibraryError = LuantiZip.error;
	var megabytes = LuantiZip.megabytes;
	var readError = LuantiZip.readError;
	var encoder = new TextEncoder();
	var decoder = new TextDecoder();

	// -------------------------------------------------------------- FS helpers

	/** @param {string} path */
	function stat(path) {
		try {
			return FS.stat(path);
		} catch (_) {
			return null;
		}
	}

	/**
	 * @param {string} path
	 * @returns {boolean}
	 */
	function exists(path) {
		return stat(path) !== null;
	}

	/**
	 * @param {string} path
	 * @returns {boolean}
	 */
	function isDir(path) {
		var info = stat(path);
		return !!info && FS.isDir(info.mode);
	}

	/**
	 * @param {string} path
	 * @returns {string[]}
	 */
	function children(path) {
		return FS.readdir(path).filter(/** @param {string} name */ function(name) {
			return name !== "." && name !== "..";
		}).sort();
	}

	/** @param {string} path */
	function mkdirs(path) {
		var parts = path.split("/").filter(Boolean);
		var current = "";
		parts.forEach(function(part) {
			current += "/" + part;
			if (!exists(current))
				FS.mkdir(current);
		});
	}

	/** @param {string} path */
	function removeTree(path) {
		if (isDir(path)) {
			children(path).forEach(function(name) { removeTree(path + "/" + name); });
			FS.rmdir(path);
		} else if (exists(path)) {
			FS.unlink(path);
		}
	}

	// Files below `dir` as {rel, path, size, mtime}, directories first-seen
	// order, sorted for reproducible archives.
	/**
	 * @param {string} dir
	 * @param {string} prefix
	 * @param {WorldFile[]} [out]
	 * @returns {WorldFile[]}
	 */
	function walk(dir, prefix, out) {
		out = out || [];
		children(dir).forEach(function(name) {
			var path = dir + "/" + name;
			var rel = prefix ? prefix + "/" + name : name;
			var info = FS.stat(path);
			if (FS.isDir(info.mode))
				walk(path, rel, out);
			else if (FS.isFile(info.mode))
				out.push({"rel": rel, "path": path, "size": info.size,
					"mtime": info.mtime ? +new Date(info.mtime) : Date.now()});
		});
		return out;
	}

	/**
	 * @param {string} rel A path relative to the world folder.
	 * @returns {boolean}
	 */
	function isDatabase(rel) {
		return DATABASE.test(rel);
	}

	/**
	 * @param {string} name
	 * @returns {string} The main database a -journal or -wal belongs to.
	 */
	function mainOf(name) {
		return name.replace(/-(journal|wal)$/, "");
	}

	/**
	 * @param {string} path
	 * @param {number} position
	 * @param {number} length
	 * @returns {Uint8Array<ArrayBuffer>}
	 */
	function readRange(path, position, length) {
		var stream = FS.open(path, "r");
		try {
			var buffer = new Uint8Array(length);
			var read = FS.read(stream, buffer, 0, length, position);
			return read === length ? buffer : buffer.subarray(0, read);
		} finally {
			FS.close(stream);
		}
	}

	/**
	 * @param {string} from
	 * @param {string} to
	 */
	function copyFile(from, to) {
		var size = FS.stat(from).size;
		var output = FS.open(to, "w");
		try {
			for (var position = 0; position < size; position += CHUNK) {
				var bytes = readRange(from, position, Math.min(CHUNK, size - position));
				FS.write(output, bytes, 0, bytes.length);
			}
		} finally {
			FS.close(output);
		}
	}

	/**
	 * @param {string} from
	 * @param {string} to
	 */
	function copyTree(from, to) {
		FS.mkdir(to);
		children(from).forEach(function(name) {
			var source = from + "/" + name;
			if (isDir(source))
				copyTree(source, to + "/" + name);
			else
				copyFile(source, to + "/" + name);
		});
	}

	/**
	 * @param {string} path
	 * @param {number} [maxBytes]
	 * @returns {string | null}
	 */
	function readText(path, maxBytes) {
		var info = stat(path);
		if (!info || FS.isDir(info.mode))
			return null;
		if (maxBytes && info.size > maxBytes)
			throw LibraryError(path.split("/").pop() + " is too large.", "invalid");
		return decoder.decode(FS.readFile(path));
	}

	// ------------------------------------------------- Luanti .conf (world.mt)

	/**
	 * @param {string | null} text
	 * @returns {ConfValues}
	 */
	function parseConf(text) {
		/** @type {ConfValues} */
		var values = {};
		String(text || "").split(/\r?\n/).forEach(function(line) {
			var match = /^\s*([^#=\s][^=]*?)\s*=\s*(.*?)\s*$/.exec(line);
			if (match)
				values[match[1]] = match[2];
		});
		return values;
	}

	/**
	 * @param {string | null} text
	 * @param {string} key
	 * @param {string} value
	 * @returns {string}
	 */
	function setConfValue(text, key, value) {
		var lines = String(text || "").split(/\r?\n/);
		if (lines.length && lines[lines.length - 1] === "")
			lines.pop();
		var found = false;
		lines = lines.map(function(line) {
			var match = /^\s*([^#=\s][^=]*?)\s*=/.exec(line);
			if (match && match[1] === key) {
				found = true;
				return key + " = " + value;
			}
			return line;
		});
		if (!found)
			lines.push(key + " = " + value);
		return lines.join("\n") + "\n";
	}

	/**
	 * @param {unknown} value
	 * @returns {string}
	 */
	function singleLine(value) {
		return String(value).replace(/[\r\n]+/g, " ").trim();
	}

	// ------------------------------------------------------------ world names

	// A world name is also its directory name, so it must be a single safe
	// path component. Leading dots are reserved for staging directories.
	var NAME_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N} _.,()'+-]*$/u;
	var NAME_MAX = 48;

	/**
	 * @param {string} [name]
	 * @returns {string}
	 */
	function validateName(name) {
		name = String(name || "").trim();
		if (!name)
			throw LibraryError("Give the world a name.", "name");
		if (name.length > NAME_MAX)
			throw LibraryError("World names can be at most " + NAME_MAX + " characters.", "name");
		if (!NAME_PATTERN.test(name) || /[. ]$/.test(name))
			throw LibraryError("World names may use letters, numbers, spaces and _ . , ( ) ' + - " +
				"and must start with a letter or number.", "name");
		return name;
	}

	/**
	 * @param {string} raw
	 * @param {string} [fallback]
	 * @returns {string}
	 */
	function sanitizeName(raw, fallback) {
		var name = String(raw || "").normalize("NFC")
			.replace(/[^\p{L}\p{N} _.,()'+-]+/gu, " ")
			.replace(/\s+/g, " ").trim()
			.replace(/^[^\p{L}\p{N}]+/u, "")
			.slice(0, NAME_MAX).replace(/[. ]+$/, "");
		return name || fallback || "Imported world";
	}

	// A name is taken by a world folder, and (OPFS) by databases that have
	// none: a new world must neither pick those up nor delete them.
	/**
	 * @param {string} name
	 * @returns {Promise<boolean>}
	 */
	async function taken(name) {
		if (exists(WORLDS + "/" + name))
			return true;
		var store = opfs();
		return !!store && await store["worldExists"](name);
	}

	/**
	 * @param {string} base
	 * @returns {Promise<string>}
	 */
	async function uniqueName(base) {
		base = sanitizeName(base);
		if (!(await taken(base)))
			return base;
		var stem = base.replace(/ \(\d+\)$/, "").slice(0, NAME_MAX - 6).replace(/[. ]+$/, "");
		for (var n = 2; n < 1000; n++) {
			var candidate = stem + " (" + n + ")";
			if (!(await taken(candidate)))
				return candidate;
		}
		throw LibraryError("Too many worlds named " + base + ".", "name");
	}

	/**
	 * @param {string} name
	 * @returns {string}
	 */
	function worldPath(name) {
		return WORLDS + "/" + validateName(name);
	}

	// Worlds made elsewhere (the engine's own main menu, an older launcher)
	// may have names the New world dialog would not allow; they only need to
	// be one safe path component to be managed.
	/**
	 * @param {string} name
	 * @returns {string}
	 */
	function requireWorld(name) {
		name = String(name || "");
		if (!name || name.charAt(0) === "." || name.indexOf("/") !== -1 || name.indexOf("\0") !== -1)
			throw LibraryError("There is no world called " + name + ".", "missing");
		var path = WORLDS + "/" + name;
		if (!exists(path + "/world.mt"))
			throw LibraryError("There is no world called " + name + ".", "missing");
		return path;
	}

	/**
	 * @param {string} name
	 * @returns {Promise<string>}
	 */
	async function requireFree(name) {
		var path = worldPath(name);
		if (await taken(validateName(name)))
			throw LibraryError("A world called " + name + " already exists.", "exists");
		return path;
	}

	// The OPFS half of a world must not be read or changed while another
	// tab's engine has it open. Right after a reload the previous page's
	// workers keep their locks for a moment (about two seconds in Chrome), so
	// a world only counts as open elsewhere once it stays busy for a while.
	var IDLE_GRACE_MS = 5000;
	var IDLE_POLL_MS = 250;

	/**
	 * @param {string} name
	 * @returns {Promise<void>}
	 */
	async function requireIdle(name) {
		var store = opfs();
		if (!store)
			return;
		var deadline = Date.now() + IDLE_GRACE_MS;
		while (await store["inUse"](name)) {
			if (Date.now() >= deadline)
				throw LibraryError("This world is open in another browser tab or window. " +
					"Close it there, then try again.", "in-use");
			await new Promise(function(resolve) { setTimeout(resolve, IDLE_POLL_MS); });
		}
	}

	/**
	 * A storage.js error as a library error, so the launcher shows it.
	 * @param {any} error
	 * @returns {any}
	 */
	function libraryError(error) {
		if (error && error.name === "LuantiStorageError")
			return LibraryError(error.message, error.code === "quota" ? "quota" :
				error.code === "in-use" ? "in-use" : "storage");
		return error;
	}

	// ------------------------------------------------------- library metadata

	/**
	 * @param {string} path
	 * @returns {LibraryMeta}
	 */
	function readLibraryMeta(path) {
		try {
			var text = readText(path + "/" + LIBRARY_FILE, 16384);
			var value = text ? JSON.parse(text) : {};
			return value && typeof value === "object" ? value : {};
		} catch (_) {
			return {};
		}
	}

	/**
	 * @param {string} path
	 * @param {LibraryMeta} changes
	 * @returns {LibraryMeta}
	 */
	function writeLibraryMeta(path, changes) {
		var meta = readLibraryMeta(path);
		Object.keys(changes).forEach(function(key) { meta[key] = changes[key]; });
		FS.writeFile(path + "/" + LIBRARY_FILE, JSON.stringify(meta));
		return meta;
	}

	// A world's files as the engine sees them: its folder, each database
	// taken from OPFS or from the folder by the rule of the engine's VFS
	// (src/database/sqlite_vfs_opfs.cpp): from OPFS once OPFS holds it (and
	// no copy into OPFS is unfinished, which storage.js already leaves out),
	// else from the folder. preferLegacy takes a database from the folder
	// whenever the folder has one: the backup of a copy about to be removed.
	/**
	 * @param {string} name
	 * @param {boolean} [preferLegacy]
	 * @returns {Promise<WorldEntry[]>}
	 */
	async function worldContents(name, preferLegacy) {
		var path = WORLDS + "/" + name;
		var local = walk(path, "");
		var store = opfs();
		var remote = store ? await store["worldFiles"](name) : [];
		/** @type {Record<string, boolean>} */
		var inOpfs = {};
		remote.forEach(function(file) {
			if (file["name"] === mainOf(file["name"]) && file["size"] > 0)
				inOpfs[file["name"]] = true;
		});
		/** @type {Record<string, boolean>} */
		var inFolder = {};
		local.forEach(function(file) {
			if (isDatabase(file.rel) && file.rel === mainOf(file.rel) && file.size > 0)
				inFolder[file.rel] = true;
		});
		/** @param {string} main */
		var fromOpfs = function(main) {
			return !!inOpfs[main] && !(preferLegacy && inFolder[main]);
		};
		/** @type {WorldEntry[]} */
		var out = [];
		local.forEach(function(file) {
			if (store && isDatabase(file.rel) && fromOpfs(mainOf(file.rel)))
				return;
			out.push({"rel": file.rel, "size": file.size, "mtime": file.mtime, "source": "idbfs",
				"read": function(position, length) { return readRange(file.path, position, length); }});
		});
		remote.forEach(function(file) {
			if (!fromOpfs(mainOf(file["name"])))
				return;
			var data = file["file"];
			out.push({"rel": file["name"], "size": file["size"], "mtime": file["mtime"] || Date.now(),
				"source": "opfs",
				"read": async function(position, length) {
					return new Uint8Array(await data.slice(position, position + length).arrayBuffer());
				}});
		});
		out.sort(function(a, b) { return a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0; });
		return out;
	}

	/**
	 * Whether a database file belongs in an export: an empty write-ahead log
	 * or a rollback journal with nothing to play back does not.
	 * @param {WorldEntry} file
	 * @returns {Promise<boolean>}
	 */
	async function worthExporting(file) {
		if (!isDatabase(file.rel) || file.rel === mainOf(file.rel))
			return true;
		if (/-wal$/.test(file.rel))
			return file.size > 0;
		if (file.size < HOT_JOURNAL.length)
			return false;
		var head = await file.read(0, HOT_JOURNAL.length);
		return HOT_JOURNAL.every(function(byte, i) { return head[i] === byte; });
	}

	/**
	 * @param {string} name
	 * @returns {Promise<LuantiWorld>}
	 */
	async function describe(name) {
		var path = WORLDS + "/" + name;
		var conf = parseConf(readText(path + "/world.mt", MAX_CONF_BYTES));
		var busy = false;
		var store = opfs();
		if (store)
			busy = await store["inUse"](name);
		/** @type {Array<{rel: string, size: number, mtime: number}>} */
		var files;
		try {
			files = await worldContents(name);
		} catch (error) {
			if (!error || /** @type {any} */ (error).code !== "in-use")
				throw error;
			// Another tab has the databases open: list what can be seen.
			busy = true;
			files = walk(path, "");
		}
		var size = 0;
		var newest = 0;
		files.forEach(function(file) {
			size += file.size;
			if (file.rel !== THUMBNAIL_FILE && file.rel !== LIBRARY_FILE)
				newest = Math.max(newest, file.mtime);
		});
		var meta = readLibraryMeta(path);
		return {
			"name": name,
			"path": path,
			"game": gameIdOf(conf["gameid"]),
			"creative": conf["creative_mode"] === "true",
			"damage": conf["enable_damage"] === "true",
			"size": size,
			"files": files.length,
			"created": Number(meta["created"]) || null,
			"lastPlayed": Number(meta["lastPlayed"]) || null,
			"modified": newest || null,
			"hasThumbnail": exists(path + "/" + THUMBNAIL_FILE),
			"inUse": busy
		};
	}

	// ------------------------------------------------------------ readiness

	var persistence = Module["luantiPersistence"];

	/** @returns {LuantiPersistenceEvent} */
	function storageState() {
		return persistence && persistence["getState"] ? persistence["getState"]() : {"state": "ready"};
	}

	/** @returns {Promise<void>} */
	function whenReady() {
		var state = storageState();
		if (state["fatal"])
			return Promise.reject(LibraryError("Storage is unavailable: " + (state["error"] || "unknown error"), "storage"));
		if (state["state"] !== "loading")
			return Promise.resolve();
		return new Promise(function(resolve, reject) {
			window.addEventListener("luanti:persistence", function listener(event) {
				var detail = /** @type {CustomEvent} */ (event).detail || {};
				if (detail["fatal"]) {
					window.removeEventListener("luanti:persistence", listener);
					reject(LibraryError("Storage is unavailable: " + (detail["error"] || "unknown error"), "storage"));
				} else if (detail["state"] !== "loading") {
					window.removeEventListener("luanti:persistence", listener);
					resolve(undefined);
				}
			});
		});
	}

	/**
	 * @param {string} [reason]
	 * @returns {Promise<unknown>}
	 */
	function save(reason) {
		if (!persistence || !persistence["requestSync"])
			return Promise.resolve();
		return persistence["requestSync"]({"reason": reason || "library", "urgent": true});
	}

	/**
	 * @param {string} operation
	 * @param {Record<string, unknown>} [detail]
	 */
	function emit(operation, detail) {
		var payload = storageState();
		payload["library"] = Object.assign({"operation": operation}, detail || {});
		var event;
		if (typeof CustomEvent === "function")
			event = new CustomEvent("luanti:persistence", {"detail": payload});
		else {
			event = document.createEvent("CustomEvent");
			event.initCustomEvent("luanti:persistence", false, false, payload);
		}
		window.dispatchEvent(event);
	}

	// Saves made through the library go through the ordinary persistence
	// queue; the change is visible to every listener once it is on disk.
	/**
	 * @param {string} operation
	 * @param {Record<string, unknown>} [detail]
	 * @returns {Promise<Record<string, unknown> | undefined>}
	 */
	function commit(operation, detail) {
		return save("library-" + operation).then(function() {
			emit(operation, detail);
			requestDurableStorage();
			return detail;
		});
	}

	// ------------------------------------------------------ browser storage

	var persistRequested = false;

	// Ask the browser not to evict this origin once there is something worth
	// keeping. Browsers decide silently (Chrome grants it to engaged sites,
	// Firefox may prompt), so this is requested once per page and never
	// treated as an error.
	/** @returns {Promise<boolean>} */
	function requestDurableStorage() {
		if (persistRequested || typeof navigator === "undefined" || !navigator.storage ||
				typeof navigator.storage.persist !== "function")
			return Promise.resolve(false);
		persistRequested = true;
		return navigator.storage.persisted().then(function(already) {
			return already || navigator.storage.persist();
		}).catch(function() { return false; });
	}

	/** @returns {Promise<StorageInfo>} */
	function storageInfo() {
		var storage = typeof navigator !== "undefined" ? navigator.storage : null;
		if (!storage || typeof storage.estimate !== "function")
			return Promise.resolve({"usage": null, "quota": null, "persisted": null});
		return Promise.all([
			storage.estimate(),
			typeof storage.persisted === "function" ? storage.persisted() : Promise.resolve(null)
		]).then(function(results) {
			return {"usage": results[0].usage || 0, "quota": results[0].quota || 0, "persisted": results[1]};
		}, /** @returns {StorageInfo} */ function() {
			return {"usage": null, "quota": null, "persisted": null};
		});
	}

	if (window.addEventListener) {
		window.addEventListener("luanti:persistence", function(event) {
			var detail = /** @type {CustomEvent} */ (event).detail || {};
			if (detail["state"] === "saved" && !detail["library"])
				requestDurableStorage();
		});
	}

	// ----------------------------------------------------------- games

	// Installed from ContentDB (launcher-content.js); not in the filesystem
	// until they are played.
	/** @type {Array<{id: string, title: string}>} */
	var installedGames = [];

	/**
	 * The engine takes `minetest_game` and `minetest` for the same game
	 * (src/content/subgames.cpp).
	 * @param {string} [id]
	 * @returns {string}
	 */
	function gameIdOf(id) {
		return String(id || "").replace(/(.)_game$/, "$1");
	}

	/** @returns {Promise<WorldGame[]>} */
	function availableGames() {
		var bundled = Module["luantiPackages"] && Module["luantiPackages"]["manifest"] ?
			Module["luantiPackages"]["manifest"]().catch(/** @returns {LuantiAssetManifest | null} */ function() { return null; }) :
			Promise.resolve(null);
		return bundled.then(function(manifest) {
			/** @type {Record<string, WorldGame>} */
			var games = {};
			if (manifest && manifest["games"]) {
				Object.keys(manifest["games"]).forEach(function(id) {
					var first = (manifest["games"][id]["packages"] || [])[0];
					var info = first && manifest["packages"] ? manifest["packages"][first] : null;
					games[id] = {"id": id, "title": info && info["label"] || id, "source": "bundled"};
				});
			}
			installedGames.forEach(function(game) {
				if (!games[game.id])
					games[game.id] = {"id": game.id, "title": game.title, "source": "installed"};
			});
			[ROOT + "/games", "/games"].forEach(function(dir) {
				if (!isDir(dir))
					return;
				children(dir).forEach(function(id) {
					if (games[id] || !exists(dir + "/" + id + "/game.conf"))
						return;
					/** @type {ConfValues} */
					var conf = {};
					try {
						conf = parseConf(readText(dir + "/" + id + "/game.conf", MAX_CONF_BYTES));
					} catch (_) {}
					games[id] = {"id": id, "title": conf["title"] || id,
						"source": dir === "/games" ? "bundled" : "installed"};
				});
			});
			return Object.keys(games).sort().map(function(id) { return games[id]; });
		});
	}

	// Exports may only be called once the runtime is up: a migration backup
	// is written before it (an ASSERTIONS build aborts on an early call), so
	// the version CMake recorded in the build info comes first.
	var runtimeReady = false;
	var postRunHooks = Module["postRun"];
	if (!Array.isArray(postRunHooks))
		postRunHooks = postRunHooks ? [postRunHooks] : [];
	postRunHooks.push(function() { runtimeReady = true; });
	Module["postRun"] = postRunHooks;

	/** @returns {string} */
	function engineVersion() {
		var build = Module["luantiBuild"];
		if (build && build["version"])
			return build["version"];
		try {
			var fn = Module["_luanti_engine_version"];
			if (runtimeReady && typeof fn === "function" && typeof UTF8ToString === "function")
				return UTF8ToString(fn());
		} catch (_) {}
		return "unknown";
	}

	// ------------------------------------------------------- archive layout

	// Reads an archive's directory and decides what it would import, without
	// writing anything to storage.
	/**
	 * @param {Blob} blob
	 * @param {InspectOptions} [options]
	 * @returns {Promise<WorldPlan>}
	 */
	async function inspect(blob, options) {
		options = options || {};
		var listed = await LuantiZip.readDirectory(blob, limits);
		/** @type {Record<string, boolean>} */
		var seen = {};
		var entries = listed.map(function(entry) {
			var path = LuantiZip.checkEntryPath(entry["name"], limits);
			var checked = Object.assign(entry, {"path": path});
			if (entry["symlink"])
				throw LibraryError("Archive entry " + JSON.stringify(entry["name"]) +
					" is a symbolic link; the archive was not imported.", "unsafe-path");
			if (!entry["directory"]) {
				var key = path.toLowerCase();
				if (seen[key])
					throw readError("it contains " + JSON.stringify(path) + " twice.");
				seen[key] = true;
			}
			return checked;
		});
		var files = entries.filter(function(entry) { return !entry["directory"]; });
		/** @type {Record<string, CheckedEntry>} */
		var byPath = {};
		files.forEach(function(entry) { byPath[entry["path"]] = entry; });

		/** @type {WorldManifest | null} */
		var manifest = null;
		/** @type {string | null} */
		var prefix = null;
		var warnings = [];
		if (byPath[MANIFEST_NAME]) {
			try {
				manifest = JSON.parse(await LuantiZip.entryText(blob, byPath[MANIFEST_NAME], 65536));
			} catch (error) {
				if (error && error.name === "LuantiWorldError")
					throw error;
				throw readError(MANIFEST_NAME + " is not valid JSON.");
			}
			if (!manifest || typeof manifest !== "object" || manifest["format"] !== ARCHIVE_FORMAT)
				throw readError("it was written in an unknown format (" +
					JSON.stringify(manifest && manifest["format"]) + ").");
			prefix = "world/";
		} else if (byPath["world.mt"]) {
			prefix = "";
		} else {
			/** @type {Record<string, boolean>} */
			var tops = {};
			files.forEach(function(entry) { tops[entry["path"].split("/")[0]] = true; });
			var names = Object.keys(tops);
			if (names.length === 1 && byPath[names[0] + "/world.mt"])
				prefix = names[0] + "/";
		}
		if (prefix === null || !byPath[prefix + "world.mt"])
			throw readError("it does not contain a Luanti world (no world.mt).");

		const folder = prefix;
		var worldFiles = files.filter(function(entry) {
			return entry["path"].startsWith(folder) && entry["path"] !== MANIFEST_NAME;
		});
		var ignored = files.length - worldFiles.length - (manifest ? 1 : 0);
		if (ignored > 0)
			warnings.push(ignored + " file(s) outside the world folder will be skipped.");

		var conf = parseConf(await LuantiZip.entryText(blob, byPath[prefix + "world.mt"], MAX_CONF_BYTES));
		var game = gameIdOf(conf["gameid"]);
		if (!/^[a-z0-9_-]+$/.test(game))
			throw readError("world.mt does not name a valid game.");
		if (manifest && manifest["game"] && manifest["game"] !== game)
			warnings.push("The manifest says game " + manifest["game"] + " but world.mt says " + game + "; using " + game + ".");

		var games = options["games"] || await availableGames();
		var gameInfo = games.filter(function(entry) { return entry["id"] === game; })[0] || null;
		var engine = engineVersion();
		if (manifest && manifest["engine"] && engine !== "unknown" && manifest["engine"] !== engine)
			warnings.push("Exported from Luanti " + manifest["engine"] + "; this is " + engine + ".");

		var bytes = 0;
		worldFiles.forEach(function(entry) { bytes += entry["size"]; });
		var suggested = sanitizeName((manifest && manifest["name"]) || conf["world_name"] ||
			(prefix && prefix !== "world/" ? prefix.slice(0, -1) : "") ||
			String(options["fileName"] || "").replace(/\.(luantiworld|zip)$/i, ""));
		return {
			"name": suggested,
			"game": game,
			"gameTitle": gameInfo ? gameInfo["title"] : game,
			"gameAvailable": !!gameInfo,
			"engine": manifest && manifest["engine"] || null,
			"exported": manifest && manifest["exported"] || null,
			"content": manifest && Array.isArray(manifest["content"]) ? manifest["content"] : [],
			"archiveBytes": blob.size,
			"uncompressedBytes": bytes,
			"files": worldFiles.length,
			"warnings": warnings,
			"_entries": worldFiles,
			"_prefix": prefix
		};
	}

	/**
	 * @param {WorldPlan} plan
	 * @returns {LuantiWorldArchivePlan}
	 */
	function publicPlan(plan) {
		/** @type {Partial<Record<keyof WorldPlan, unknown>>} */
		var copy = {};
		Object.keys(plan).forEach(/** @param {keyof WorldPlan} key */ function(key) {
			if (key.charAt(0) !== "_")
				copy[key] = plan[key];
		});
		return /** @type {LuantiWorldArchivePlan} */ (copy);
	}

	// --------------------------------------------------------------- import

	/**
	 * @param {Blob} blob
	 * @param {ImportOptions} [options]
	 * @returns {Promise<LuantiWorld>}
	 */
	async function importArchive(blob, options) {
		options = options || {};
		await whenReady();
		var plan = await inspect(blob, options);
		if (!plan["gameAvailable"])
			throw LibraryError("This world needs the game \"" + plan["game"] +
				"\", which is not available in this browser.", "missing-game");

		var info = await storageInfo();
		if (info["quota"] && info["usage"] !== null &&
				info["quota"] - info["usage"] < plan["uncompressedBytes"] * 1.1)
			throw LibraryError("Not enough browser storage: the world needs " +
				megabytes(plan["uncompressedBytes"]) + " and " +
				megabytes(Math.max(0, info["quota"] - info["usage"])) + " is free.", "quota");

		var name = options["name"] ? validateName(options["name"]) : await uniqueName(plan["name"]);
		var target = await requireFree(name);
		mkdirs(WORLDS);
		var staging = WORLDS + "/.import-" + Date.now().toString(36) +
			Math.random().toString(36).slice(2, 8);
		var progress = typeof options["onProgress"] === "function" ? options["onProgress"] : null;
		var written = 0;
		// The databases go straight to OPFS; the folder, committed last, makes
		// the world exist (storage.js journal).
		var store = opfs();
		var finished = store ? await store["journal"]("import", [name]) : null;
		try {
			FS.mkdir(staging);
			for (var i = 0; i < plan["_entries"].length; i++) {
				var entry = plan["_entries"][i];
				var rel = entry["path"].slice(plan["_prefix"].length);
				/** @param {Uint8Array} chunk */
				var counted = function(chunk) {
					written += chunk.length;
					if (progress)
						progress(written, plan["uncompressedBytes"]);
				};
				if (store && isDatabase(rel)) {
					var remote = await store["writer"](name, rel);
					try {
						// Sequential: each piece is written before the next is inflated.
						await LuantiZip.extractEntry(blob, entry, function(chunk) {
							counted(chunk);
							return remote["write"](chunk);
						});
						await remote["close"]();
					} catch (error) {
						await remote["abort"]();
						throw error;
					}
					continue;
				}
				var dest = staging + "/" + rel;
				mkdirs(dest.slice(0, dest.lastIndexOf("/")));
				var output = FS.open(dest, "w");
				try {
					await LuantiZip.extractEntry(blob, entry, function(chunk) {
						FS.write(output, chunk, 0, chunk.length);
						counted(chunk);
					});
				} finally {
					FS.close(output);
				}
			}
			var mtPath = staging + "/world.mt";
			FS.writeFile(mtPath, setConfValue(readText(mtPath, MAX_CONF_BYTES), "world_name", name));
			var now = Date.now();
			FS.writeFile(staging + "/" + LIBRARY_FILE, JSON.stringify({
				"created": now, "imported": now, "lastPlayed": null,
				"source": options["source"] ? String(options["source"]).slice(0, 512) : null
			}));
			if (exists(target))
				throw LibraryError("A world called " + name + " already exists.", "exists");
			FS.rename(staging, target);
		} catch (error) {
			try {
				removeTree(staging);
			} catch (_) {}
			if (store && finished) {
				await store["removeWorld"](name).catch(function(cleanup) {
					console.error("Luanti: could not remove a failed import", cleanup);
				});
				await finished();
			}
			throw libraryError(error);
		}
		var result = await describe(name);
		await commit("import", {"world": name});
		if (finished)
			await finished();
		return result;
	}

	// --------------------------------------------------------------- export

	/**
	 * @param {string} name
	 * @param {ExportOptions} [options]
	 * @returns {Promise<Blob | null>}
	 */
	async function exportWorld(name, options) {
		await whenReady();
		requireWorld(name);
		await requireIdle(name);
		try {
			return await writeArchive(name, options || {});
		} catch (error) {
			throw libraryError(error);
		}
	}

	// exportWorld without the readiness and in-use checks: also what
	// prepareStorage backs a world up with, before storage is ready.
	/**
	 * @param {string} name
	 * @param {ExportOptions} options
	 * @returns {Promise<Blob | null>}
	 */
	async function writeArchive(name, options) {
		var path = requireWorld(name);
		var world = await describe(name);
		var conf = parseConf(readText(path + "/world.mt", MAX_CONF_BYTES));
		/** @type {WorldEntry[]} */
		var files = [];
		var contents = await worldContents(name, options["preferLegacy"]);
		for (var f = 0; f < contents.length; f++) {
			if (contents[f].rel !== LIBRARY_FILE && await worthExporting(contents[f]))
				files.push(contents[f]);
		}
		var bytes = 0;
		files.forEach(function(file) { bytes += file.size; });
		/** @type {LuantiWorldArchivePlan["content"]} */
		var content = [{"type": "game", "name": world["game"]}];
		Object.keys(conf).sort().forEach(function(key) {
			var match = /^load_mod_(.+)$/.exec(key);
			if (match && conf[key] !== "false" && conf[key] !== "")
				content.push({"type": "mod", "name": match[1],
					"bundled": isDir(path + "/worldmods/" + match[1])});
		});
		/** @type {WorldManifest} */
		var manifest = {
			"format": ARCHIVE_FORMAT,
			"kind": "luanti-world",
			"name": name,
			"game": world["game"],
			"engine": engineVersion(),
			"exported": new Date().toISOString(),
			"files": files.length,
			"bytes": bytes,
			"content": content
		};
		var writable = options["writable"];
		/** @type {ReturnType<typeof LuantiZip.memorySink> | null} */
		var memory = null;
		var sink = writable ? LuantiZip.streamSink(writable) : (memory = LuantiZip.memorySink());
		// TypeScript 7 gives an ES5 constructor function no construct signature.
		/** @type {ZipWriterInstance} */
		// @ts-expect-error
		var writer = new LuantiZip.ZipWriter(sink, options);
		var progress = typeof options["onProgress"] === "function" ? options["onProgress"] : null;
		var done = 0;
		try {
			await writer.addBytes(MANIFEST_NAME, encoder.encode(JSON.stringify(manifest, null, "\t") + "\n"));
			for (var i = 0; i < files.length; i++) {
				var file = files[i];
				await writer.add("world/" + file.rel, file.size, async function(position, length) {
					var chunk = await file.read(position, length);
					if (chunk.length !== length)
						throw LibraryError(file.rel + " changed while it was exported.", "storage");
					done += chunk.length;
					if (progress)
						progress(done, bytes);
					return chunk;
				}, file.mtime);
			}
			await writer.finish();
		} catch (error) {
			if (!memory && options["writable"] && typeof options["writable"].abort === "function")
				options["writable"].abort().catch(function() {});
			throw error;
		}
		emit("export", {"world": name, "bytes": writer.offset});
		return memory ? memory["blob"]() : null;
	}

	// ------------------------------------------------- IDBFS -> OPFS, startup

	/** @type {MigrationReport} */
	var migration = {"backend": "idbfs", "migrated": [], "failed": [], "backups": [], "recovered": []};

	/** @returns {Promise<void>} */
	function syncIdbfs() {
		return new Promise(function(resolve, reject) {
			FS.syncfs(false, /** @param {Error | null} error */ function(error) {
				if (error)
					reject(error);
				else
					resolve();
			});
		});
	}

	/**
	 * Byte-for-byte comparison of a folder file with an OPFS one.
	 * @param {string} path
	 * @param {File} copy
	 * @returns {Promise<boolean>}
	 */
	async function sameBytes(path, copy) {
		var size = FS.stat(path).size;
		if (copy.size !== size)
			return false;
		var step = 4 * CHUNK;
		for (var position = 0; position < size; position += step) {
			var length = Math.min(step, size - position);
			var mine = readRange(path, position, length);
			var theirs = new Uint8Array(await copy.slice(position, position + length).arrayBuffer());
			if (theirs.length !== mine.length)
				return false;
			for (var i = 0; i < mine.length; i++) {
				if (mine[i] !== theirs[i])
					return false;
			}
		}
		return true;
	}

	/**
	 * @param {Uint8Array} head
	 * @returns {boolean}
	 */
	function isHot(head) {
		return head.length >= HOT_JOURNAL.length &&
			HOT_JOURNAL.every(function(byte, i) { return head[i] === byte; });
	}

	// Whether a database's folder copy says the same as its OPFS copy:
	// the same database file, and on both sides the same journal or none that
	// would be played back.
	/**
	 * @param {LuantiStorage} store
	 * @param {string} world
	 * @param {string} main
	 * @returns {Promise<boolean>}
	 */
	async function sameDatabase(store, world, main) {
		var folder = WORLDS + "/" + world;
		var names = [main, main + "-journal", main + "-wal"];
		for (var i = 0; i < names.length; i++) {
			var local = exists(folder + "/" + names[i]) ? folder + "/" + names[i] : null;
			var copy = await store["file"](world, names[i]);
			if (i === 1) {
				var localHot = !!local && isHot(readRange(local, 0, HOT_JOURNAL.length));
				var copyHot = !!copy && isHot(new Uint8Array(await copy.slice(0, HOT_JOURNAL.length).arrayBuffer()));
				if (!localHot && !copyHot)
					continue;
				if (localHot !== copyHot)
					return false;
			}
			if (i === 2 && (!local || !FS.stat(local).size) && (!copy || !copy.size))
				continue;
			if (!local || !copy || !(await sameBytes(local, copy)))
				return false;
		}
		return true;
	}

	/**
	 * Copies a folder file into OPFS and reads the copy back.
	 * @param {LuantiStorage} store
	 * @param {string} world
	 * @param {string} name
	 * @returns {Promise<void>}
	 */
	async function copyIntoOpfs(store, world, name) {
		var path = WORLDS + "/" + world + "/" + name;
		var size = FS.stat(path).size;
		var out = await store["writer"](world, name);
		try {
			for (var position = 0; position < size; position += 4 * CHUNK)
				await out["write"](readRange(path, position, Math.min(4 * CHUNK, size - position)));
			await out["close"]();
		} catch (error) {
			await out["abort"]();
			throw error;
		}
		var copy = await store["file"](world, name);
		if (!copy || !(await sameBytes(path, copy)))
			throw new Error(name + " did not read back the same from OPFS");
	}

	/**
	 * The export prepareStorage keeps before it changes a world.
	 * @param {LuantiStorage} store
	 * @param {string} world
	 * @returns {Promise<void>}
	 */
	async function backUp(store, world) {
		var out = await store["backupWriter"](world);
		/** @type {WorldWritable} */
		var writable = /** @type {any} */ ({
			"write": async function(/** @type {Blob} */ blob) {
				await out["write"](new Uint8Array(await blob.arrayBuffer()));
			},
			"close": function() { return out["close"](); },
			"abort": function() { return out["abort"](); }
		});
		try {
			await writeArchive(world, {"writable": writable, "preferLegacy": true});
		} catch (error) {
			await out["abort"]();
			throw error;
		}
		migration["backups"].push(world);
	}

	// Moves the databases a world still has in its folder into OPFS. For each
	// one: back the world up (an export into OPFS, once), mark the database
	// as being copied, copy its journal and then the database, read every
	// copy back, remove the mark -- from here on OPFS is the database -- and
	// only then delete the folder copies. A database that is already in OPFS
	// wins; a folder copy that says something else is backed up first.
	/**
	 * @param {LuantiStorage} store
	 * @param {string} world
	 * @returns {Promise<boolean>} Whether a folder file was deleted.
	 */
	async function migrateWorld(store, world) {
		var folder = WORLDS + "/" + world;
		var local = children(folder).filter(function(name) {
			var info = stat(folder + "/" + name);
			return !!info && FS.isFile(info.mode) && isDatabase(name);
		});
		if (!local.length)
			return false;
		/** @type {Record<string, string[]>} */
		var groups = {};
		local.forEach(function(name) {
			var main = mainOf(name);
			(groups[main] = groups[main] || []).push(name);
		});
		var opfsNames = await store["worldEntries"](world);
		var backedUp = false;
		var deleted = false;
		/** @param {string[]} names */
		var dropLocal = function(names) {
			names.forEach(function(name) { FS.unlink(folder + "/" + name); });
			deleted = true;
		};
		var mains = Object.keys(groups).sort();
		for (var i = 0; i < mains.length; i++) {
			var main = mains[i];
			var marked = opfsNames.indexOf(main + store["marker"]) !== -1;
			var copy = marked ? null : await store["file"](world, main);
			if (copy && copy.size > 0) {
				if (!(await sameDatabase(store, world, main)) && !backedUp) {
					await backUp(store, world);
					backedUp = true;
				}
				dropLocal(groups[main]);
				continue;
			}
			var info = stat(folder + "/" + main);
			if (!info || !info.size)
				continue; // A journal without a database, or an empty one: SQLite starts afresh.

			if (!backedUp) {
				var estimate = navigator.storage && navigator.storage.estimate ?
					await navigator.storage.estimate().catch(/** @returns {null} */ function() { return null; }) : null;
				var need = 0;
				walk(folder, "").forEach(function(file) { need += file.size; });
				// The backup (at most the world's size) and the copy.
				need *= 2;
				if (estimate && estimate.quota && estimate.quota - (estimate.usage || 0) < need * 1.1)
					throw LibraryError("Not enough browser storage to move " + world + " (" +
						megabytes(need) + " needed).", "quota");
				await backUp(store, world);
				backedUp = true;
			}
			var markerWriter = await store["writer"](world, main + store["marker"]);
			await markerWriter["close"]();
			var suffixes = ["-journal", "-wal", ""];
			for (var j = 0; j < suffixes.length; j++) {
				var name = main + suffixes[j];
				if (groups[main].indexOf(name) !== -1)
					await copyIntoOpfs(store, world, name);
				else
					await store["removeFile"](world, name);
			}
			await store["removeFile"](world, main + store["marker"]);
			migration["migrated"].push(world + "/" + main);
			dropLocal(groups[main]);
		}
		return deleted;
	}

	// Runs once, after IDBFS is loaded and before the engine can start
	// (persistence.js holds its run dependency until this settles): choose the
	// backend, finish world operations a closed tab left half done, and move
	// worlds whose databases are still on IDBFS. A world that cannot be moved
	// stays on IDBFS, where the engine keeps using it.
	/**
	 * @param {(text: string) => void} [onStatus]
	 * @returns {Promise<MigrationReport>}
	 */
	async function prepareStorage(onStatus) {
		if (!storage)
			return migration;
		migration["backend"] = await storage["decide"]();
		var store = opfs();
		if (!store)
			return migration;
		migration["recovered"] = await store["recover"](function(world) {
			return isDir(WORLDS + "/" + world);
		});
		var worlds = isDir(WORLDS) ? children(WORLDS).filter(function(name) {
			return name.charAt(0) !== "." && isDir(WORLDS + "/" + name);
		}) : [];
		var deleted = false;
		for (var i = 0; i < worlds.length; i++) {
			if (onStatus)
				onStatus("Moving worlds to faster storage… (" + (i + 1) + " of " + worlds.length + ")");
			try {
				// Another tab is playing it: leave it alone; a later load
				// moves it if it still needs moving.
				if (await store["inUse"](worlds[i]))
					continue;
				if (await migrateWorld(store, worlds[i]))
					deleted = true;
			} catch (error) {
				var message = String(error && /** @type {any} */ (error).message || error);
				migration["failed"].push({"world": worlds[i], "error": message});
				console.error("Luanti: " + worlds[i] + " stays on IDBFS:", error);
			}
		}
		if (deleted) {
			try {
				await syncIdbfs();
			} catch (error) {
				// The folder copies come back on the next start and are
				// recognised as identical to OPFS then.
				console.error("Luanti: could not save the moved worlds' folders", error);
			}
		}
		if (migration["migrated"].length)
			console.info("Luanti: moved to OPFS: " + migration["migrated"].join(", "));
		return migration;
	}

	// ----------------------------------------------------------- share links

	// Downloads a shared archive for inspection: a .luantiworld, or a mod for
	// the workshop (`noun` names it in messages). Only HTTPS (or this page's own
	// origin) is accepted, credentials are never sent, and the download stops
	// at the archive cap whatever Content-Length claims.
	/**
	 * @param {string} rawUrl
	 * @param {FetchOptions | undefined} options
	 * @param {string} noun
	 * @returns {Promise<{blob: Blob, url: string, host: string, fileName: string}>}
	 */
	async function downloadShared(rawUrl, options, noun) {
		options = options || {};
		var url;
		try {
			url = new URL(String(rawUrl || ""), location.href);
		} catch (_) {
			throw LibraryError("The shared " + noun + " link is not a valid URL.", "invalid-url");
		}
		/** @param {URL} candidate */
		var allowed = function(candidate) {
			return candidate.protocol === "https:" || candidate.origin === location.origin;
		};
		if (!allowed(url))
			throw LibraryError("Shared " + noun + "s must be served over HTTPS.", "invalid-url");
		if (url.username || url.password)
			throw LibraryError("Shared " + noun + " links cannot contain a user name or password.", "invalid-url");
		var response = await fetch(url.href, {"mode": "cors", "credentials": "omit",
			"redirect": "follow", "signal": options["signal"]});
		if (response.url && !allowed(new URL(response.url)))
			throw LibraryError("The shared " + noun + " link redirected away from HTTPS.", "invalid-url");
		if (!response.ok)
			throw LibraryError("The shared " + noun + " could not be downloaded (HTTP " + response.status + ").", "download");
		var declared = Number(response.headers.get("Content-Length")) || 0;
		if (declared > limits["archiveBytes"])
			throw LibraryError("The shared " + noun + " is " + megabytes(declared) + "; the limit is " +
				megabytes(limits["archiveBytes"]) + ".", "too-large");
		var parts = [];
		var received = 0;
		if (!response.body)
			throw LibraryError("The shared " + noun + " could not be downloaded (empty response).", "download");
		var reader = response.body.getReader();
		for (;;) {
			var next = await reader.read();
			if (next.done)
				break;
			received += next.value.length;
			if (received > limits["archiveBytes"]) {
				reader.cancel().catch(function() {});
				throw LibraryError("The shared " + noun + " is larger than the " +
					megabytes(limits["archiveBytes"]) + " limit.", "too-large");
			}
			parts.push(next.value);
			if (typeof options["onProgress"] === "function")
				options["onProgress"](received, declared);
		}
		var blob = new Blob(parts, {"type": "application/zip"});
		var fileName = decodeURIComponent(url.pathname.split("/").pop() || "");
		return {"blob": blob, "url": url.href, "host": url.host, "fileName": fileName};
	}

	/**
	 * @param {string} rawUrl
	 * @param {FetchOptions} [options]
	 * @returns {Promise<{blob: Blob, url: string, host: string, fileName: string, plan: LuantiWorldArchivePlan}>}
	 */
	async function fetchShared(rawUrl, options) {
		var shared = await downloadShared(rawUrl, options, "world");
		var plan = await inspect(shared.blob, {"fileName": shared.fileName});
		return Object.assign(shared, {"plan": publicPlan(plan)});
	}

	// ------------------------------------------------------------ library API

	var library = {
		"limits": function() { return Object.assign({}, limits); },
		"ready": whenReady,
		"list": function() {
			return whenReady().then(/** @returns {Promise<LuantiWorld[]>} */ function() {
				if (!isDir(WORLDS))
					return Promise.resolve([]);
				return Promise.all(children(WORLDS).filter(function(name) {
					return name.charAt(0) !== "." && exists(WORLDS + "/" + name + "/world.mt");
				}).map(describe));
			});
		},
		/** @param {string} name */
		"get": function(name) {
			return whenReady().then(function() {
				requireWorld(name);
				return describe(name);
			});
		},
		"games": availableGames,
		/** @param {Array<{id: string, title: string}>} games */
		"_setInstalledGames": function(games) { installedGames = games; },
		"validateName": validateName,
		/** @param {string} base */
		"suggestName": function(base) {
			return whenReady().then(function() { return uniqueName(base); });
		},
		// Whether another tab (or this one's engine) has the world open.
		/** @param {string} name */
		"inUse": function(name) {
			return whenReady().then(function() {
				requireWorld(name);
				var store = opfs();
				return store ? store["inUse"](name) : false;
			});
		},
		// Waits out a previous page's locks; rejects while another tab has the world open.
		/** @param {string} name */
		"whenIdle": function(name) {
			return whenReady().then(function() {
				requireWorld(name);
				return requireIdle(name);
			});
		},
		// "opfs" or "idbfs": where world databases are kept in this page.
		"backend": function() {
			var store = opfs();
			return store ? "opfs" : "idbfs";
		},
		// What the move to OPFS at startup did.
		"migration": function() {
			return JSON.parse(JSON.stringify(migration));
		},
		// The exports taken before a world's databases moved to OPFS.
		/** @param {string} [name] */
		"backups": function(name) {
			var store = opfs();
			return store ? store["backups"](name) : Promise.resolve([]);
		},
		/**
		 * @param {string} world
		 * @param {string} name
		 */
		"backupFile": function(world, name) {
			var store = opfs();
			return store ? store["backupFile"](world, name) : Promise.resolve(null);
		},
		"pathFor": worldPath,
		/** @param {CreateOptions} [options] */
		"create": function(options) {
			options = options || {};
			return whenReady().then(async function() {
				var name = validateName(options["name"]);
				var game = String(options["game"] || "");
				if (!/^[a-z0-9_-]+$/.test(game))
					throw LibraryError("Choose a game for the new world.", "game");
				var path = await requireFree(name);
				// Same choice as loadGameConfAndInitWorld (src/content/subgames.cpp),
				// when the game's files are already in the filesystem.
				var backend = "sqlite3";
				[ROOT + "/games/" + game, "/games/" + game].forEach(function(dir) {
					try {
						if (parseConf(readText(dir + "/game.conf", MAX_CONF_BYTES))["map_persistent"] === "false")
							backend = "dummy";
					} catch (_) {}
				});
				mkdirs(path);
				var lines = [
					"world_name = " + name,
					"gameid = " + game,
					"backend = " + backend,
					"player_backend = sqlite3",
					"auth_backend = sqlite3",
					"mod_storage_backend = sqlite3"
				];
				// Left out unless chosen, so the game's and the user's
				// defaults still apply.
				if (typeof options["creative"] === "boolean")
					lines.push("creative_mode = " + options["creative"]);
				if (typeof options["damage"] === "boolean")
					lines.push("enable_damage = " + options["damage"]);
				FS.writeFile(path + "/world.mt", lines.join("\n") + "\n");
				var seed = options["seed"] === undefined || options["seed"] === null ?
					"" : singleLine(options["seed"]);
				if (seed)
					FS.writeFile(path + "/map_meta.txt", "seed = " + seed + "\n[end_of_params]\n");
				writeLibraryMeta(path, {"created": Date.now(), "lastPlayed": null});
				var result = await describe(name);
				return commit("create", {"world": name}).then(function() { return result; });
			});
		},
		/**
		 * @param {string} from
		 * @param {string} to
		 */
		"rename": function(from, to) {
			return whenReady().then(async function() {
				var source = requireWorld(from);
				var name = validateName(to);
				if (name === from)
					return describe(from);
				var target = await requireFree(name);
				await requireIdle(from);
				// OPFS has no portable directory rename: copy the databases to
				// the new name, commit the folder, then drop the old copy.
				var store = opfs();
				var finished = store ? await store["journal"]("rename", [from, name]) : null;
				if (store) {
					try {
						await store["copyWorld"](from, name);
					} catch (error) {
						await store["removeWorld"](name).catch(function() {});
						if (finished)
							await finished();
						throw libraryError(error);
					}
				}
				FS.rename(source, target);
				var mt = target + "/world.mt";
				FS.writeFile(mt, setConfValue(readText(mt, MAX_CONF_BYTES), "world_name", name));
				await save("library-rename");
				if (store) {
					await store["removeWorld"](from);
					await store["moveBackups"](from, name).catch(function(error) {
						console.error("Luanti: could not move the backups of " + from, error);
					});
					if (finished)
						await finished();
				}
				var result = await describe(name);
				return commit("rename", {"world": name, "from": from}).then(function() { return result; });
			});
		},
		/**
		 * @param {string} from
		 * @param {string} [to]
		 */
		"duplicate": function(from, to) {
			return whenReady().then(async function() {
				var source = requireWorld(from);
				var name = to ? validateName(to) : await uniqueName(from + " copy");
				var target = await requireFree(name);
				await requireIdle(from);
				var store = opfs();
				var finished = store ? await store["journal"]("duplicate", [name]) : null;
				var staging = WORLDS + "/.copy-" + Date.now().toString(36);
				try {
					if (store)
						await store["copyWorld"](from, name);
					copyTree(source, staging);
					var mt = staging + "/world.mt";
					FS.writeFile(mt, setConfValue(readText(mt, MAX_CONF_BYTES), "world_name", name));
					writeLibraryMeta(staging, {"created": Date.now(), "lastPlayed": null});
					FS.rename(staging, target);
				} catch (error) {
					try {
						removeTree(staging);
					} catch (_) {}
					if (store && finished) {
						await store["removeWorld"](name).catch(function() {});
						await finished();
					}
					throw libraryError(error);
				}
				var result = await describe(name);
				return commit("duplicate", {"world": name, "from": from}).then(async function() {
					if (finished)
						await finished();
					return result;
				});
			});
		},
		/** @param {string} name */
		"remove": function(name) {
			return whenReady().then(async function() {
				var path = requireWorld(name);
				await requireIdle(name);
				// The folder goes first and is saved; its databases follow.
				var store = opfs();
				var finished = store ? await store["journal"]("delete", [name]) : null;
				removeTree(path);
				await save("library-delete");
				if (store) {
					try {
						await store["removeWorld"](name);
						await store["removeBackups"](name);
					} catch (error) {
						// The journal entry stays; the next start finishes the job.
						console.error("Luanti: could not remove the storage of " + name, error);
						return commit("delete", {"world": name});
					}
					if (finished)
						await finished();
				}
				return commit("delete", {"world": name});
			});
		},
		/** @param {string} name */
		"markPlayed": function(name) {
			return whenReady().then(function() {
				writeLibraryMeta(requireWorld(name), {"lastPlayed": Date.now()});
				// The engine is about to start and will sync on its own.
			});
		},
		/** @param {string} name */
		"thumbnail": function(name) {
			return whenReady().then(function() {
				var path = requireWorld(name) + "/" + THUMBNAIL_FILE;
				return exists(path) ? new Blob([FS.readFile(path)], {"type": "image/jpeg"}) : null;
			});
		},
		/**
		 * @param {string} name
		 * @param {Blob} blob
		 */
		"saveThumbnail": function(name, blob) {
			return whenReady().then(function() {
				return blob.arrayBuffer();
			}).then(function(buffer) {
				if (buffer.byteLength > 512 * 1024)
					throw LibraryError("Thumbnail is too large.", "too-large");
				FS.writeFile(requireWorld(name) + "/" + THUMBNAIL_FILE, new Uint8Array(buffer));
				return commit("thumbnail", {"world": name});
			});
		},
		"exportWorld": exportWorld,
		/**
		 * @param {Blob} blob
		 * @param {InspectOptions} [options]
		 */
		"inspectArchive": function(blob, options) {
			return whenReady().then(function() {
				return inspect(blob, options);
			}).then(publicPlan);
		},
		"importArchive": importArchive,
		"fetchShared": fetchShared,
		"_prepareStorage": prepareStorage,
		// The filesystem, .conf and zip helpers above, for the mod workshop
		// (client/web/workshop/mods.js) and for installed games and mods
		// (launcher-content.js, client/web/content/library.js).
		"_files": {
			"root": ROOT,
			"zip": LuantiZip,
			"exists": exists,
			"isDir": isDir,
			"children": children,
			"mkdirs": mkdirs,
			"removeTree": removeTree,
			"walk": walk,
			"readRange": readRange,
			"readText": readText,
			/**
			 * @param {string} path
			 * @param {string | Uint8Array} data
			 */
			"write": function(path, data) { FS.writeFile(path, data); },
			/**
			 * @param {string} from
			 * @param {string} to
			 */
			"rename": function(from, to) { FS.rename(from, to); },
			"parseConf": parseConf,
			"setConfValue": setConfValue,
			"download": downloadShared,
			"save": save
		},
		"storage": storageInfo,
		"requestPersistence": function() {
			persistRequested = false;
			return requestDurableStorage();
		}
	};

	if (persistence)
		persistence["library"] = library;
	Module["luantiWorlds"] = library;
})();
