// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

// Streamed asset packages.
// This file is included with --pre-js. The engine no longer preloads a single
// luanti.data: util/wasm/build_packages.py writes content-addressed
// assets/<name>.<hash>.data files plus asset-manifest.json, and this service
// downloads them on demand (with byte progress), checks them against the
// manifest hash and writes them into the Emscripten filesystem.
// Package layout is documented in build_packages.py ("LWP1").
// Property names on Module are quoted so they survive Closure.

(function() {
	"use strict";
	// In PROXY_TO_PTHREAD builds this program is also evaluated in workers;
	// the filesystem is owned by the browser main thread.
	if (typeof window === "undefined" && typeof document === "undefined")
		return;

	/**
	 * Per-package load state (one per name ever requested), kept in `states`.
	 * @typedef {Object} PackageLoadState
	 * @property {string} name
	 * @property {string} state "loading", "loaded" or "error".
	 * @property {number} loaded
	 * @property {number} total
	 * @property {Promise<void> | null} promise The load in flight or finished; null after a failure so it can be retried.
	 * @property {Array<(loaded: number, total: number) => void>} listeners
	 */
	/**
	 * One file of a package's trailing JSON index (build_packages.py, "LWP1"):
	 * path inside the filesystem, start and end offsets into the package.
	 * @typedef {{p: string, s: number, e: number}} PackageIndexFile
	 */
	/** @typedef {{files: PackageIndexFile[], payloadEnd: number}} PackageIndex */

	var MAGIC = "LWP1";
	var manifestUrl = Module["luantiAssetManifestUrl"] || "asset-manifest.json";
	/** @type {Promise<LuantiAssetManifest> | null} */
	var manifestPromise = null;
	/** @type {Record<string, PackageLoadState>} */
	var states = {};

	/**
	 * @param {string} name
	 * @param {string} state
	 * @param {number} loaded
	 * @param {number} total
	 * @param {string} [error]
	 */
	function emit(name, state, loaded, total, error) {
		var detail = {"name": name, "state": state, "loaded": loaded, "total": total, "error": error || null};
		try {
			window.dispatchEvent(new CustomEvent("luanti:package", {"detail": detail}));
		} catch (_) {}
	}

	/** @returns {Promise<LuantiAssetManifest>} */
	function loadManifest() {
		if (!manifestPromise) {
			manifestPromise = fetch(manifestUrl, {"cache": "no-cache"}).then(function(response) {
				if (!response.ok)
					throw new Error("asset-manifest.json: HTTP " + response.status);
				return response.json();
			}).then(function(manifest) {
				if (!manifest || !manifest["packages"] || !manifest["games"])
					throw new Error("asset-manifest.json is malformed");
				return manifest;
			});
			manifestPromise.catch(function() { manifestPromise = null; });
		}
		return manifestPromise;
	}

	/**
	 * @param {string} relative
	 * @returns {string}
	 */
	function resolve(relative) {
		// Package URLs are relative to the manifest, not to the page.
		return new URL(relative, new URL(manifestUrl, document.baseURI)).href;
	}

	/**
	 * @param {ArrayBuffer} buffer
	 * @returns {string}
	 */
	function toHex(buffer) {
		return Array.prototype.map.call(new Uint8Array(buffer), /** @param {number} byte */ function(byte) {
			return (byte < 16 ? "0" : "") + byte.toString(16);
		}).join("");
	}

	/**
	 * @param {LuantiAssetPackage} entry
	 * @param {(received: number) => void} onBytes
	 * @returns {Promise<Uint8Array>}
	 */
	async function download(entry, onBytes) {
		var response = await fetch(resolve(entry["url"]));
		if (!response.ok)
			throw new Error(entry["url"] + ": HTTP " + response.status);
		var expected = entry["bytes"];
		var bytes = new Uint8Array(expected);
		var received = 0;
		if (response.body && response.body.getReader) {
			var reader = response.body.getReader();
			for (;;) {
				var step = await reader.read();
				if (step.done)
					break;
				if (received + step.value.length > expected)
					throw new Error(entry["url"] + ": larger than the manifest says");
				bytes.set(step.value, received);
				received += step.value.length;
				onBytes(received);
			}
		} else {
			var whole = new Uint8Array(await response.arrayBuffer());
			if (whole.length > expected)
				throw new Error(entry["url"] + ": larger than the manifest says");
			bytes.set(whole);
			received = whole.length;
			onBytes(received);
		}
		if (received !== expected)
			throw new Error(entry["url"] + ": truncated (" + received + " of " + expected + " bytes)");
		// Content-addressed: a cache or proxy handing back the wrong bytes
		// must never reach the filesystem.
		if (window.crypto && window.crypto.subtle) {
			var digest = toHex(await window.crypto.subtle.digest("SHA-256", bytes));
			if (digest !== entry["sha256"])
				throw new Error(entry["url"] + ": hash mismatch");
		}
		return bytes;
	}

	function fsReady() {
		return typeof FS !== "undefined" && FS.root && FS.createDataFile;
	}

	function whenFsReady() {
		return new Promise(function(resolveReady) {
			(function check() {
				if (fsReady())
					resolveReady(undefined);
				else
					setTimeout(check, 20);
			})();
		});
	}

	/**
	 * @param {Uint8Array} bytes
	 * @returns {PackageIndex}
	 */
	function parseIndex(bytes) {
		var tail = new DataView(bytes.buffer, bytes.byteOffset + bytes.length - 8, 8);
		var magic = String.fromCharCode(bytes[bytes.length - 4], bytes[bytes.length - 3],
			bytes[bytes.length - 2], bytes[bytes.length - 1]);
		if (magic !== MAGIC)
			throw new Error("not a Luanti asset package");
		var length = tail.getUint32(0, true);
		var start = bytes.length - 8 - length;
		if (start < 0)
			throw new Error("corrupt asset package index");
		var text = new TextDecoder().decode(bytes.subarray(start, start + length));
		return {"files": JSON.parse(text)["files"], "payloadEnd": start};
	}

	/**
	 * @param {Uint8Array} bytes
	 * @returns {number} The number of files written.
	 */
	function mount(bytes) {
		var index = parseIndex(bytes);
		/** @type {Record<string, boolean>} */
		var made = {};
		index["files"].forEach(function(file) {
			if (file["e"] > index["payloadEnd"] || file["s"] > file["e"])
				throw new Error("corrupt asset package entry " + file["p"]);
			var slash = file["p"].lastIndexOf("/");
			var directory = file["p"].slice(0, slash) || "/";
			if (!made[directory]) {
				FS.createPath("/", directory, true, true);
				made[directory] = true;
			}
			FS.createDataFile(directory, file["p"].slice(slash + 1),
				bytes.subarray(file["s"], file["e"]), true, true, true);
		});
		return index["files"].length;
	}

	/**
	 * @param {string} name
	 * @param {(loaded: number, total: number) => void} [onProgress]
	 * @returns {Promise<void>}
	 */
	function loadPackage(name, onProgress) {
		var state = states[name];
		if (state && state.promise) {
			if (onProgress)
				state.listeners.push(onProgress);
			return state.promise;
		}
		state = states[name] = {"name": name, "state": "loading", "loaded": 0, "total": 0,
			"promise": null, "listeners": onProgress ? [onProgress] : []};
		state.promise = loadManifest().then(function(manifest) {
			var entry = manifest["packages"][name];
			if (!entry)
				throw new Error("unknown asset package: " + name);
			state["total"] = entry["bytes"];
			emit(name, "loading", 0, entry["bytes"]);
			return download(entry, function(received) {
				state["loaded"] = received;
				state.listeners.forEach(function(listener) { listener(received, entry["bytes"]); });
				emit(name, "loading", received, entry["bytes"]);
			}).then(function(bytes) {
				return whenFsReady().then(function() {
					mount(bytes);
				});
			});
		}).then(function() {
			state["state"] = "loaded";
			emit(name, "loaded", state["total"], state["total"]);
		}, function(error) {
			// Allow a retry (the user may have been offline).
			state["state"] = "error";
			state.promise = null;
			emit(name, "error", state["loaded"], state["total"], String(error && error.message || error));
			throw error;
		});
		return state.promise;
	}

	/**
	 * @param {string[]} names
	 * @param {(loaded: number, total: number) => void} [onProgress]
	 * @returns {Promise<void[]>}
	 */
	function loadAll(names, onProgress) {
		/** @type {Record<string, number>} */
		var totals = {};
		/** @type {Record<string, number>} */
		var loaded = {};
		function report() {
			var done = 0, sum = 0;
			names.forEach(function(name) {
				done += loaded[name] || 0;
				sum += totals[name] || 0;
			});
			if (onProgress)
				onProgress(done, sum);
		}
		return loadManifest().then(function(manifest) {
			names.forEach(function(name) {
				if (!manifest["packages"][name])
					throw new Error("unknown asset package: " + name);
				totals[name] = manifest["packages"][name]["bytes"];
				loaded[name] = 0;
			});
			report();
			return Promise.all(names.map(function(name) {
				return loadPackage(name, function(received) {
					loaded[name] = received;
					report();
				}).then(function() {
					loaded[name] = totals[name];
					report();
				});
			}));
		});
	}

	/**
	 * @param {LuantiAssetManifest} manifest
	 * @param {string} game
	 * @returns {LuantiAssetManifest["games"][string]}
	 */
	function gameEntry(manifest, game) {
		var entry = manifest["games"][game];
		if (!entry)
			throw new Error("This build does not include the game \"" + game + "\".");
		return entry;
	}

	/** @type {LuantiPackages} */
	var service = {
		"manifest": loadManifest,
		"load": loadAll,
		"loadCore": function(onProgress) {
			return loadManifest().then(function(manifest) {
				var names = Object.keys(manifest["packages"]).filter(function(name) {
					return manifest["packages"][name]["eager"];
				});
				return loadAll(names, onProgress);
			});
		},
		"loadGame": function(game, onProgress) {
			return loadManifest().then(function(manifest) {
				return loadAll(gameEntry(manifest, game)["packages"], onProgress);
			});
		},
		// Optional content for a game (songs): started after the world is up,
		// one package at a time so it never competes with itself.
		"loadBackground": function(game) {
			return loadManifest().then(function(manifest) {
				// Nothing for a game installed from ContentDB.
				var names = manifest["games"][game] && manifest["games"][game]["background"] || [];
				return names.reduce(function(chain, name) {
					return chain.then(function() { return loadPackage(name); });
				}, Promise.resolve());
			});
		},
		"core": Promise.resolve(), // replaced below
		"getStates": function() {
			/** @type {ReturnType<LuantiPackages["getStates"]>} */
			var result = {};
			Object.keys(states).forEach(function(name) {
				result[name] = {"state": states[name]["state"], "loaded": states[name]["loaded"],
					"total": states[name]["total"]};
			});
			return result;
		}
	};

	Module["luantiPackages"] = service;
	// Started right away so the engine data downloads while the wasm module
	// compiles; the launcher waits on it before enabling Play.
	service["core"] = service["loadCore"]();
	// The launcher reports the failure; this only keeps it from also being
	// logged as an unhandled rejection.
	service["core"].catch(function() {});
})();
