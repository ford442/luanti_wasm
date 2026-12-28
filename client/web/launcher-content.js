// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

// @ts-check

// Games and mods installed from ContentDB, as far as a visit needs them:
//
//   - the store they are kept in (IndexedDB),
//   - the launcher's game list: the games of this build (asset-manifest.json,
//     made from util/wasm/packages.json) and the installed ones,
//   - putting the chosen world's game and mods in front of the engine.
//
// Finding, checking and installing them is client/web/content/, which is only
// downloaded when the player opens "Get more games" or a world's mods. This
// file is a shell file, so an installed game also starts offline.
//
// A package is kept as its zip, not unpacked under path_user: IDBFS holds
// every file in memory from page load on and compares all of them on every
// save. The figures are in doc/compiling/wasm.md, "ContentDB games". The
// unpacked files go to /games and /mods, which last as long as the page.
//
// Loads after launcher-library.js and before launcher-start.js.

(function() {
	"use strict";

	var found = window.luantiShell;
	if (!found)
		throw new Error("launcher-content.js must load after launcher.js");
	// Typed without undefined, so that the functions below need no check.
	var shell = found;
	var ui = shell.ui;
	var DATABASE = "luanti-content";
	var STORE = "packages";
	var DEFAULT_GAME = "luanti_web";
	// Files unpacked at the same time; DecompressionStream runs off this thread.
	var PARALLEL = 8;
	// What a package may be. The largest games on ContentDB are about 90 MB
	// zipped and 110 MB unpacked.
	var LIMITS = {archiveBytes: 128 * 1048576, uncompressedBytes: 256 * 1048576, entries: 30000,
		pathDepth: 24, nameBytes: 255};

	/** @type {Record<string, string> | null} this build's games: id -> title */
	var bundled = null;

	/** The world library, whose `_files` are the helpers used here. */
	function worldLibrary() {
		var library = Module["luantiWorlds"];
		if (!library)
			throw new Error("The world library is not available.");
		return library;
	}

	/**
	 * @param {string} message
	 * @param {string} [code]
	 */
	function fail(message, code) {
		return worldLibrary()._files.zip.error(message, code);
	}

	// --- the store. One transaction per call: several packages are all stored or none.

	/**
	 * @param {IDBTransactionMode} mode
	 * @param {(store: IDBObjectStore) => IDBRequest | void} act
	 * @returns {Promise<any>}
	 */
	function transact(mode, act) {
		return new Promise(function(resolve, reject) {
			var open = indexedDB.open(DATABASE, 1);
			open.onupgradeneeded = function() {
				open.result.createObjectStore(STORE, {keyPath: "id"});
			};
			open.onerror = function() { reject(open.error); };
			open.onsuccess = function() {
				var database = open.result;
				var transaction = database.transaction(STORE, mode);
				/** @type {IDBRequest | void} */
				var request;
				transaction.oncomplete = function() {
					database.close();
					resolve(request && request.result);
				};
				transaction.onabort = function() {
					database.close();
					reject(transaction.error || new Error("the browser stopped the save"));
				};
				try {
					request = act(transaction.objectStore(STORE));
				} catch (error) {
					transaction.abort();
					reject(error);
				}
			};
		});
	}

	/** @type {LuantiContentStore} */
	var store = {
		list: function() {
			return transact("readonly", function(packages) { return packages.getAll(); });
		},
		put: function(records) {
			return transact("readwrite", function(packages) {
				records.forEach(function(record) { packages.put(record); });
			});
		},
		remove: function(id) {
			return transact("readwrite", function(packages) { packages.delete(id); });
		}
	};

	/** What is installed; nothing where the browser refuses IndexedDB. */
	function installed() {
		return store.list().catch(function(error) {
			shell.appendLog("content", ["installed games are unavailable: " + String(error && error.message || error)]);
			return /** @type {LuantiContentPackage[]} */ ([]);
		});
	}

	// --- the game list

	function bundledGames() {
		var packages = Module["luantiPackages"];
		if (bundled || !packages || typeof packages["manifest"] !== "function")
			return Promise.resolve(bundled || {});
		return packages["manifest"]().then(function(manifest) {
			/** @type {Record<string, string>} */
			var games = {};
			Object.keys(manifest["games"]).forEach(function(id) {
				var entry = manifest["packages"][manifest["games"][id]["packages"][0]];
				games[id] = entry && entry["label"] || id;
			});
			bundled = games;
			return games;
		});
	}

	/** @returns {Promise<void>} */
	function refreshGames() {
		return Promise.all([bundledGames(), installed()]).then(function(lists) {
			var games = Object.keys(lists[0]).map(function(id) { return {id: id, title: lists[0][id]}; });
			var extra = lists[1].filter(function(entry) { return entry.gameId && !lists[0][entry.gameId]; })
				.map(function(entry) { return {id: String(entry.gameId), title: entry.title}; })
				.sort(function(a, b) { return a.title.localeCompare(b.title); });
			if (Module["luantiWorlds"])
				Module["luantiWorlds"]._setInstalledGames(extra);
			if (!games.length)
				games.push({id: DEFAULT_GAME, title: "Luanti Web Showcase"});
			var before = ui.game.value;
			ui.game.replaceChildren.apply(ui.game, games.concat(extra).map(function(game) {
				var option = document.createElement("option");
				option.value = game.id;
				option.textContent = game.title;
				return option;
			}));
			// The first time, the page address chooses.
			ui.game.value = before || shell.query.get("game") || DEFAULT_GAME;
			if (ui.game.selectedIndex < 0)
				ui.game.value = DEFAULT_GAME;
			if (ui.game.selectedIndex < 0)
				ui.game.selectedIndex = 0;
			if (ui.game.value !== before)
				ui.game.dispatchEvent(new Event("change"));
		});
	}

	/** @type {Promise<void> | null} */
	var listed = null;
	/** The game list is filled. */
	function ready() {
		if (!listed) {
			listed = refreshGames();
			listed.catch(function() { listed = null; });
		}
		return listed;
	}

	// --- unpacking

	/**
	 * A zip in memory that zip.js reads like a Blob. Reading thousands of small
	 * slices of a stored Blob takes several times as long.
	 * @param {Uint8Array<ArrayBuffer>} bytes
	 * @returns {any}
	 */
	function inMemory(bytes) {
		return {
			size: bytes.length,
			slice: function(/** @type {number} */ start, /** @type {number} */ end) {
				var part = bytes.subarray(start, end);
				return {
					arrayBuffer: function() { return Promise.resolve(part.slice().buffer); },
					stream: function() { return new Response(part).body; }
				};
			}
		};
	}

	/**
	 * @template T
	 * @param {T[]} items
	 * @param {(item: T) => Promise<unknown>} act
	 */
	function inParallel(items, act) {
		var next = 0;
		/** @returns {Promise<void>} */
		function worker() {
			if (next >= items.length)
				return Promise.resolve();
			return Promise.resolve(act(items[next++])).then(worker);
		}
		return Promise.all(Array.from({length: PARALLEL}, worker));
	}

	/**
	 * The files of an archive, each path checked (zip.js) and listed once.
	 * @param {any} blob
	 * @returns {Promise<Array<{path: string, entry: any}>>}
	 */
	function entriesOf(blob) {
		var zip = worldLibrary()._files.zip;
		return zip.readDirectory(blob, LIMITS).then(function(/** @type {any[]} */ listing) {
			/** @type {Set<string>} */
			var seen = new Set();
			var files = listing.map(function(entry) {
				var path = zip.checkEntryPath(entry.name, LIMITS);
				if (entry.symlink)
					throw fail("Archive entry " + JSON.stringify(entry.name) + " is a symbolic link.", "unsafe-path");
				return {path: path, entry: entry};
			}).filter(function(file) {
				if (file.entry.directory)
					return false;
				if (seen.has(file.path))
					throw zip.readError("it contains " + JSON.stringify(file.path) + " twice.");
				seen.add(file.path);
				return true;
			});
			files.forEach(function(file) {
				for (var at = file.path.indexOf("/"); at !== -1; at = file.path.indexOf("/", at + 1)) {
					if (seen.has(file.path.slice(0, at)))
						throw zip.readError("it uses " + JSON.stringify(file.path.slice(0, at)) + " as a file and a folder.");
				}
			});
			return files;
		});
	}

	/**
	 * @param {any} blob
	 * @param {any} entry
	 * @returns {Promise<Uint8Array>}
	 */
	function readEntry(blob, entry) {
		var out = new Uint8Array(entry.size);
		var at = 0;
		return worldLibrary()._files.zip.extractEntry(blob, entry, function(/** @type {Uint8Array} */ chunk) {
			out.set(chunk, at);
			at += chunk.length;
		}).then(function() { return out; });
	}

	/** @param {LuantiContentPackage} record */
	function mountPoint(record) {
		return record.gameId ? "/games/" + record.gameId : "/mods/" + record.name;
	}

	/**
	 * Unpacks an installed package to where the engine looks for it.
	 * @param {LuantiContentPackage} record
	 * @param {(done: number, total: number) => void} onProgress
	 */
	async function mount(record, onProgress) {
		var files = worldLibrary()._files;
		var target = mountPoint(record);
		if (files.isDir(target))
			return;
		try {
			var bytes;
			try {
				bytes = new Uint8Array(await record.zip.arrayBuffer());
			} catch (_) {
				throw fail("The browser no longer has all of " + record.title +
					". Remove it under Get more games, then install it again.", "storage");
			}
			var blob = inMemory(bytes);
			var entries = (await entriesOf(blob)).filter(function(file) { return file.path.startsWith(record.prefix); });
			var done = 0;
			await inParallel(entries, async function(file) {
				var data = await readEntry(blob, file.entry);
				var path = target + "/" + file.path.slice(record.prefix.length);
				files.mkdirs(path.slice(0, path.lastIndexOf("/")));
				files.write(path, data);
				onProgress(done += data.length, record.unpacked);
			});
			// The engine only takes a folder with a game.conf for a game.
			if (record.gameId && !files.exists(target + "/game.conf"))
				files.write(target + "/game.conf", "title = " + record.title.replace(/[\r\n]+/g, " ") + "\n");
		} catch (error) {
			files.removeTree(target);
			throw error;
		}
	}

	/**
	 * The names of the mods in a folder, as getModsInPath (src/content/mods.cpp) finds them.
	 * @param {string} directory
	 * @returns {string[]}
	 */
	function modsIn(directory) {
		var files = worldLibrary()._files;
		return !files.isDir(directory) ? [] : files.children(directory).flatMap(function(name) {
			var path = directory + "/" + name;
			if (name.charAt(0) === "." || !files.isDir(path))
				return [];
			if (files.exists(path + "/modpack.conf") || files.exists(path + "/modpack.txt"))
				return modsIn(path);
			return [files.parseConf(files.readText(path + "/mod.conf", 65536)).name || name];
		});
	}

	/**
	 * The mods a game brings along. Downloads a bundled game if it has to.
	 * @param {string} id
	 * @returns {Promise<string[]>}
	 */
	function gameMods(id) {
		return Promise.all([bundledGames(), installed()]).then(function(lists) {
			var own = lists[1].find(function(entry) { return entry.gameId === id; });
			if (own && !lists[0][id])
				return own.mods.map(function(mod) { return mod.name; });
			var packages = Module["luantiPackages"];
			if (!packages)
				throw new Error("the asset loader is not available");
			return packages["loadGame"](id).then(function() { return modsIn("/games/" + id + "/mods"); });
		});
	}

	/**
	 * What world.mt asks for, and what it can count on besides installed packages:
	 * its own mods and the ones made in the workshop.
	 * @param {string} world
	 */
	function worldMods(world) {
		var files = worldLibrary()._files;
		var folder = files.root + "/worlds/" + world;
		var conf = files.parseConf(files.readText(folder + "/world.mt", 262144));
		/** @param {string} name */
		var isEnabled = function(name) {
			var value = conf["load_mod_" + name];
			return !!value && value !== "false" && value !== "nil";
		};
		return {
			isEnabled: isEnabled,
			others: modsIn(folder + "/worldmods").concat(modsIn(files.root + "/mods").filter(isEnabled))
		};
	}

	/**
	 * Puts the session's game, and the installed mods its world uses, into the
	 * filesystem.
	 * @param {LuantiSession} session
	 * @param {(label: string, done: number, total: number) => void} onProgress
	 */
	async function prepare(session, onProgress) {
		var packages = Module["luantiPackages"];
		if (!packages)
			throw new Error("the asset loader is not available");
		var records = await installed();
		var title = (await bundledGames())[session.game];
		var own = title ? undefined :
			records.find(function(entry) { return entry.gameId === session.game; });
		/** @param {string} label */
		var progress = function(label) {
			return function(/** @type {number} */ done, /** @type {number} */ total) { onProgress(label, done, total); };
		};
		if (own)
			await mount(own, progress("Unpacking " + own.title));
		else
			await packages["loadGame"](session.game, progress("Downloading " + (title || session.game)));
		if (!session.world || !records.some(function(entry) { return !entry.gameId; }))
			return;

		var world = worldMods(session.world);
		var wanted = records.filter(function(entry) {
			return !entry.gameId && entry.mods.some(function(mod) { return world.isEnabled(mod.name); });
		});
		var enabled = wanted.flatMap(function(entry) { return entry.mods; })
			.filter(function(mod) { return world.isEnabled(mod.name); });
		var available = new Set(modsIn("/games/" + session.game + "/mods").concat(world.others,
			enabled.map(function(mod) { return mod.name; })));
		// Said here because the engine would only stop with an error.
		enabled.forEach(function(mod) {
			if (world.others.indexOf(mod.name) !== -1)
				throw fail("“" + mod.name + "” is both installed and one of your own mods. " +
					"Turn it off under Mods… in the world's menu, or rename yours.", "exists");
			var missing = mod.depends.filter(function(name) { return !available.has(name); });
			if (missing.length)
				throw fail("The mod “" + mod.name + "” needs " + missing.join(", ") +
					", which this world does not have. Change it under Mods… in the world's menu.", "missing-dependency");
		});
		for (var i = 0; i < wanted.length; i++)
			await mount(wanted[i], progress("Unpacking " + wanted[i].title));
	}

	// --- the panel

	/** @type {Promise<{browse: () => void, worldMods: (world: string) => void}> | null} */
	var loading = null;

	/** @param {(panel: {browse: () => void, worldMods: (world: string) => void}) => void} then */
	function withPanel(then) {
		if (!loading)
			loading = ready().then(function() { return import("./content/panel.js"); })
				.then(function(module) { return module.start(shell); });
		loading.then(then).catch(function(error) {
			loading = null;
			shell.showError("Could not open the ContentDB browser: " + String(error && error.message || error));
		});
	}

	ui.moreGames.addEventListener("click", function() {
		withPanel(function(panel) { panel.browse(); });
	});

	shell.content = {
		store: store,
		limits: LIMITS,
		ready: ready,
		refreshGames: refreshGames,
		bundledGames: bundledGames,
		gameMods: gameMods,
		worldMods: worldMods,
		userMods: function() { return modsIn(worldLibrary()._files.root + "/mods"); },
		prepare: prepare,
		inMemory: inMemory,
		inParallel: inParallel,
		entriesOf: entriesOf,
		readEntry: readEntry,
		chooseMods: function(world) {
			withPanel(function(panel) { panel.worldMods(world); });
		}
	};
})();
