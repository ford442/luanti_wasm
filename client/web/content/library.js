// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

// @ts-check

// Games and mods from ContentDB: search, details, what else a mod needs,
// install, update, remove, and which mods a world uses.
//
// ContentDB's API is read directly. Its downloads cannot be: they redirect to a
// CDN that sends no CORS header, so they come through the relay of a
// deployment's proxy (util/wasm/proxy/contentdb.mjs). Everything downloaded is
// checked against the size and hash ContentDB states and then read as a
// hostile archive. It is stored in one transaction with all it needs, or not
// at all (client/web/launcher-content.js, which also unpacks it at start).
//
// No DOM and no globals: everything comes in through `options`, so
// util/wasm/test_content.mjs runs it in Node.

/** @typedef {{name: string, packages: string[]}} Dependency A mod, and the packages that provide it. */
/**
 * A package as ContentDB describes it.
 * @typedef {{id: string, author: string, name: string, title: string, type: string, summary: string,
 *   license: string, warnings: string[], release: number, size: number, sha256: string | null,
 *   provides: string[], games: string[], anyGame: boolean, page: string}} PackageDetails
 */
/** @typedef {{id: string, title: string, author: string, type: string, summary: string}} SearchResult */
/**
 * What installing a package means: `packages[0]` is the one asked for, the rest
 * is what it needs. `have`: mods that are there already.
 * @typedef {{packages: PackageDetails[], have: Set<string>}} InstallPlan
 */
/** @typedef {{records: LuantiContentPackage[], warnings: string[]}} StagedInstall */
/**
 * @typedef {{worlds: LuantiWorldLibrary, content: LuantiLauncherContent, api: string, engine: string,
 *   relay: () => string, fetch: typeof fetch, now?: () => number}} ContentOptions
 */

const MAX_PACKAGES = 30;
const SCRIPT_BYTES = 4 * 1024 * 1024;
const PACKAGE_ID = /^[A-Za-z0-9._-]{1,64}\/[a-z0-9_]{1,100}$/;
const MOD_NAME = /^[a-z0-9_]{1,100}$/;
const INSECURE = /\brequest_insecure_environment\b/;

/** The engine drops this suffix, so `minetest_game` is the game `minetest`. @param {string} name */
export function gameIdOf(name) {
	return name.replace(/(.)_game$/, "$1");
}

/** @param {ContentOptions} options */
export function createContentLibrary(options) {
	const {worlds, content} = options;
	const files = worlds._files;
	const zip = files.zip;

	/** @param {string} message @param {string} [code] */
	const fail = (message, code) => zip.error(message, code);

	/** @param {string} path @param {Record<string, string>} [query] */
	async function api(path, query) {
		const url = new URL("api/" + path, options.api);
		for (const [key, value] of Object.entries(query || {}))
			url.searchParams.set(key, value);
		let response;
		try {
			response = await options.fetch(url.href, {credentials: "omit"});
		} catch (_) {
			throw fail("ContentDB could not be reached. Check your connection and try again.", "offline");
		}
		if (response.status === 404)
			throw fail("ContentDB does not have this package.", "missing");
		if (!response.ok)
			throw fail("ContentDB answered with HTTP " + response.status + ". Try again later.", "offline");
		return response.json();
	}

	/** Only releases that run on this engine. @returns {Record<string, string>} */
	function forEngine() {
		const version = /^\d+\.\d+(\.\d+)?/.exec(options.engine);
		return version ? {engine_version: version[0]} : {};
	}

	/** @param {"game" | "mod"} type @param {string} text @returns {Promise<SearchResult[]>} */
	async function search(type, text) {
		/** @type {any[]} */
		const found = await api("packages/", {type, limit: "60", hide: "nonfree", ...(text ? {q: text} : {sort: "score"}),
			...forEngine()});
		return found.filter((entry) => entry && entry.type === type && entry.release &&
			PACKAGE_ID.test(entry.author + "/" + entry.name))
			.map((entry) => ({id: entry.author + "/" + entry.name, title: String(entry.title || entry.name),
				author: String(entry.author), type, summary: String(entry.short_description || "")}));
	}

	/** @param {string} id @returns {Promise<PackageDetails>} */
	async function details(id) {
		if (!PACKAGE_ID.test(id))
			throw fail("That is not a ContentDB package.", "missing");
		const info = await api("packages/" + id + "/", forEngine());
		const release = Number(info.release);
		if (!Number.isInteger(release) || release < 1)
			throw fail((info.title || id) + " has no release for this version of Luanti.", "missing");
		const file = await api("packages/" + id + "/releases/" + release + "/");
		const licenses = Array.isArray(info.licenses) && info.licenses.length ? info.licenses :
			[info.license, info.media_license];
		const named = licenses.map((/** @type {any} */ entry) => String(entry && entry.name || entry || ""));
		return {
			id, author: id.split("/")[0], name: id.split("/")[1],
			title: String(info.title || info.name), type: String(info.type),
			summary: String(info.short_description || ""),
			license: [...new Set(named.filter(Boolean))].join(", "),
			warnings: (info.content_warnings || []).map(String),
			release,
			size: Number(file.size) || 0,
			sha256: /^[0-9a-f]{64}$/i.test(file.sha256 || "") ? file.sha256.toLowerCase() : null,
			provides: (info.provides || []).map(String),
			games: (info.game_support || []).filter((/** @type {any} */ entry) => entry.supports === "supported")
				.map((/** @type {any} */ entry) => String(entry.game && entry.game.title || "")).filter(Boolean),
			anyGame: !!info.supports_all_games,
			page: new URL("packages/" + id + "/", options.api).href,
		};
	}

	/** Hard dependencies only. @param {string} id @returns {Promise<Dependency[]>} */
	async function dependencies(id) {
		const all = await api("packages/" + id + "/dependencies/", {only_hard: "1"});
		// A renamed author's packages answer under the new name.
		const renamed = Object.keys(all).find((key) => key.split("/")[1] === id.split("/")[1]);
		return (all[id] || all[renamed || ""] || []).filter((/** @type {any} */ entry) => !entry.is_optional)
			.map((/** @type {any} */ entry) => ({name: String(entry.name),
				packages: (entry.packages || []).map(String).filter((/** @type {string} */ name) => PACKAGE_ID.test(name))}));
	}

	/**
	 * The mod to install for something `by` needs: the one named like it
	 * when there is one, else ContentDB's first suggestion.
	 * @param {Dependency} need
	 * @param {PackageDetails} by
	 */
	async function provider(need, by) {
		const suggested = need.packages.slice(0, 40);
		suggested.sort((a, b) => Number(b.endsWith("/" + need.name)) - Number(a.endsWith("/" + need.name)));
		/** @type {string[]} */
		const games = [];
		for (const id of suggested.slice(0, 6)) {
			let found;
			try {
				found = await details(id);
			} catch (error) {
				if (error.code === "missing")
					continue;
				throw error;
			}
			if (found.type === "mod")
				return found;
			if (found.type === "game")
				games.push(found.title);
		}
		const made = by.games.length ? by.games : games;
		throw fail(by.title + " needs the mod “" + need.name + "”, " + (games.length ?
			"which comes with some games. Choose a game it is made for, such as " + made.slice(0, 3).join(" or ") + "." :
			"and ContentDB has no mod that provides it for this version of Luanti."), "missing-dependency");
	}

	/** @param {LuantiContentPackage[]} installed */
	const modNames = (installed) => installed.filter((entry) => !entry.gameId)
		.flatMap((entry) => entry.mods.map((mod) => mod.name));

	/**
	 * What installing a package would download. Nothing is downloaded or stored.
	 * @param {string} id
	 * @param {string} gameId The game a mod is for; it brings mods of its own.
	 * @returns {Promise<InstallPlan>}
	 */
	async function plan(id, gameId) {
		const main = await details(id);
		if (main.type !== "game" && main.type !== "mod")
			throw fail("Only games and mods can be installed here.", "invalid");
		const packages = [main];
		if (main.type === "game")
			return {packages, have: new Set()};
		const installed = await content.store.list();
		// An update may rely on what the installed release already found.
		const before = installed.filter((entry) => entry.id === id).flatMap((entry) => entry.mods)
			.flatMap((mod) => mod.depends);
		const have = new Set([...await content.gameMods(gameId), ...modNames(installed), ...content.userMods(), ...before]);
		const offered = new Set([...have, ...main.provides]);
		for (let i = 0; i < packages.length; i++) {
			for (const need of await dependencies(packages[i].id)) {
				if (offered.has(need.name))
					continue;
				const found = await provider(need, packages[i]);
				if (!packages.some((entry) => entry.id === found.id))
					packages.push(found);
				if (packages.length > MAX_PACKAGES)
					throw fail(main.title + " needs more than " + MAX_PACKAGES + " other mods.", "too-large");
				found.provides.concat(need.name).forEach((name) => offered.add(name));
			}
		}
		return {packages, have};
	}

	/** Whether this page can install, and if not, why. @returns {Promise<{ok: boolean, message: string}>} */
	async function relayStatus() {
		const base = options.relay();
		if (!base)
			return {ok: false, message: "This site has no download relay, so you can look around ContentDB here but not " +
				"install anything. The games that come with this site work as always."};
		// A proxy without the relay answers in a way the page may not read.
		let message = "This site's proxy (" + new URL(base).host + ") does not relay ContentDB downloads, or cannot be reached, " +
			"so nothing can be installed right now.";
		try {
			const response = await options.fetch(new URL("contentdb/", base).href, {credentials: "omit"});
			const body = await response.json().catch(() => ({}));
			if (response.ok && body.relay === 1)
				return {ok: true, message: ""};
			if (response.status !== 404)
				message = "The download relay refused: " + String(body.message || "HTTP " + response.status);
		} catch (_) {}
		return {ok: false, message};
	}

	/**
	 * @param {PackageDetails} info
	 * @param {(received: number) => void} onBytes
	 * @param {AbortSignal} signal
	 * @returns {Promise<Uint8Array<ArrayBuffer>>}
	 */
	async function download(info, onBytes, signal) {
		const base = options.relay();
		if (!base)
			throw fail((await relayStatus()).message, "relay");
		const cap = content.limits.archiveBytes;
		const tooLarge = () => fail(info.title + " is larger than " + zip.megabytes(cap) +
			", the most this page installs.", "too-large");
		if (info.size > cap)
			throw tooLarge();
		const cut = () => fail("The download of " + info.title + " was cut off. Try again.", "download");
		let response;
		try {
			response = await options.fetch(new URL("contentdb/" + info.id + "/" + info.release, base).href,
				{credentials: "omit", signal});
		} catch (_) {
			throw fail("The download relay could not be reached.", "relay");
		}
		if (!response.ok || !response.body) {
			const body = await response.json().catch(() => ({}));
			throw fail(info.title + " could not be downloaded: " + String(body.message || "HTTP " + response.status), "relay");
		}
		const expected = info.size || Number(response.headers.get("Content-Length")) || 0;
		/** @type {Uint8Array<ArrayBuffer>[]} */
		const parts = [];
		let received = 0;
		const reader = response.body.getReader();
		for (;;) {
			let step;
			try {
				step = await reader.read();
			} catch (_) {
				throw cut();
			}
			if (step.done)
				break;
			received += step.value.length;
			if (received > cap || (expected && received > expected)) {
				reader.cancel().catch(() => {});
				throw received > cap ? tooLarge() :
					fail("The download of " + info.title + " is not the file ContentDB describes.", "download");
			}
			parts.push(step.value);
			onBytes(received);
		}
		if (expected && received !== expected)
			throw cut();
		const bytes = new Uint8Array(received);
		let at = 0;
		for (const part of parts) {
			bytes.set(part, at);
			at += part.length;
		}
		if (info.sha256) {
			const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
				.map((byte) => byte.toString(16).padStart(2, "0")).join("");
			if (digest !== info.sha256)
				throw fail("The download of " + info.title + " is not the file ContentDB describes.", "download");
		}
		return bytes;
	}

	/**
	 * Reads a downloaded archive: every path, size and checksum is checked, and
	 * its mods and what they need are listed. Nothing is written.
	 * @param {Uint8Array<ArrayBuffer>} bytes
	 * @param {PackageDetails} info
	 * @returns {Promise<LuantiContentPackage>}
	 */
	async function inspect(bytes, info) {
		const blob = content.inMemory(bytes);
		const entries = await content.entriesOf(blob);
		/** @type {Map<string, any>} */
		const byPath = new Map(entries.map((file) => [file.path, file.entry]));
		const isGame = info.type === "game";
		/** @param {string} prefix */
		const holds = (prefix) => isGame ?
			byPath.has(prefix + "game.conf") || entries.some((file) => file.path.startsWith(prefix + "mods/")) :
			["init.lua", "modpack.conf", "modpack.txt"].some((name) => byPath.has(prefix + name));
		const top = entries.length ? entries[0].path.split("/")[0] + "/" : "";
		const prefix = holds("") ? "" : top;
		if (!holds(prefix) || !entries.every((file) => file.path.startsWith(prefix)))
			throw zip.readError("it does not contain a Luanti " + info.type + ".");

		/** @type {Set<string>} */
		const insecure = new Set();
		/** @type {Map<string, string>} */
		const texts = new Map();
		let unpacked = 0;
		const decoder = new TextDecoder();
		await content.inParallel(entries, async ({path, entry}) => {
			const data = await content.readEntry(blob, entry);
			unpacked += data.length;
			if (path.endsWith(".lua") && data.length <= SCRIPT_BYTES && INSECURE.test(decoder.decode(data)))
				insecure.add(path);
			if (/(^|\/)(mod\.conf|depends\.txt)$/.test(path) && data.length <= 65536)
				texts.set(path, decoder.decode(data));
		});

		/** @type {Map<string, Set<string>>} */
		const folders = new Map();
		for (const {path} of entries) {
			const parts = path.split("/");
			for (let i = 1, parent = ""; i < parts.length; parent += parts[i - 1] + "/", i++) {
				if (!folders.has(parent))
					folders.set(parent, new Set());
				/** @type {Set<string>} */ (folders.get(parent)).add(parts[i - 1]);
			}
		}
		/** @type {LuantiContentPackage["mods"]} */
		const mods = [];
		/** @param {string} path @param {string} fallback */
		const add = (path, fallback) => {
			const conf = files.parseConf(texts.get(path + "mod.conf") || "");
			const name = conf.name || fallback;
			if (!MOD_NAME.test(name))
				throw zip.readError("it has a mod with the unusable name " + JSON.stringify(name.slice(0, 60)) + ".");
			const listed = conf.depends !== undefined ? conf.depends.split(",") :
				texts.has(path + "mod.conf") && !texts.has(path + "depends.txt") ? [] :
					(texts.get(path + "depends.txt") || "").split(/\r?\n/).filter((line) => !line.trim().endsWith("?"));
			mods.push({name, depends: listed.map((entry) => entry.trim()).filter((entry) => MOD_NAME.test(entry))});
		};
		/** @param {string} path */
		const scan = (path) => {
			for (const name of folders.get(path) || []) {
				const inner = path + name + "/";
				if (name.startsWith("."))
					continue;
				if (byPath.has(inner + "modpack.conf") || byPath.has(inner + "modpack.txt"))
					scan(inner);
				else if (byPath.has(inner + "init.lua"))
					add(inner, name);
			}
		};
		if (isGame)
			scan(prefix + "mods/");
		else if (byPath.has(prefix + "modpack.conf") || byPath.has(prefix + "modpack.txt"))
			scan(prefix);
		else
			add(prefix, info.name);
		if (!isGame && !mods.length)
			throw zip.readError("it is a mod pack without mods.");
		return {
			id: info.id, author: info.author, name: info.name, title: info.title,
			gameId: isGame ? gameIdOf(info.name) : null,
			release: info.release, license: info.license, warnings: info.warnings, page: info.page,
			insecure: insecure.size > 0,
			installed: (options.now || Date.now)(),
			size: bytes.length, unpacked, prefix, mods,
			zip: new Blob([bytes], {type: "application/zip"}),
		};
	}

	/**
	 * Two packages must not bring the same game or mod: the engine could load only one.
	 * @param {LuantiContentPackage[]} records
	 */
	async function refuseClashes(records) {
		const bundled = await content.bundledGames();
		const own = new Set(content.userMods());
		const others = (await content.store.list()).filter((entry) => !records.some((record) => record.id === entry.id));
		records.forEach((record, i) => {
			const rest = others.concat(records.slice(0, i));
			if (record.gameId) {
				const other = rest.find((entry) => entry.gameId === record.gameId);
				if (bundled[record.gameId] || other)
					throw fail("There already is a game called " + record.gameId + " here (" +
						(other ? other.title + " by " + other.author : bundled[record.gameId]) + ").", "exists");
				return;
			}
			for (const {name} of record.mods) {
				const other = rest.find((entry) => !entry.gameId && entry.mods.some((mod) => mod.name === name));
				if (other)
					throw fail(record.title + " and " + other.title + " both contain the mod “" + name +
						"”. Remove " + other.title + " first.", "exists");
				if (own.has(name))
					throw fail("You already have a mod called “" + name + "” in the mod workshop.", "exists");
			}
			const folder = rest.find((entry) => !entry.gameId && entry.name === record.name);
			if (folder)
				throw fail("There already is a mod called " + record.name + " here (by " + folder.author + ").", "exists");
		});
	}

	/** @param {number} needed bytes */
	async function requireSpace(needed) {
		const info = await worlds.storage();
		if (info.quota && info.usage !== null && info.quota - info.usage < needed * 1.05)
			throw noSpace(needed, Math.max(0, info.quota - info.usage));
	}

	/** @param {number} needed @param {number} [free] */
	function noSpace(needed, free) {
		return fail("There is not enough browser storage: this needs " + zip.megabytes(needed) +
			(free === undefined ? "" : " and " + zip.megabytes(free) + " is free") + ". Nothing was installed.", "quota");
	}

	/**
	 * Downloads and checks everything in a plan. Nothing is stored until commit().
	 * @param {InstallPlan} chosen
	 * @param {(done: number, total: number) => void} [onProgress]
	 * @returns {Promise<StagedInstall>}
	 */
	async function stage(chosen, onProgress) {
		const total = chosen.packages.reduce((sum, info) => sum + info.size, 0);
		await requireSpace(total);
		const stop = new AbortController();
		/** @type {LuantiContentPackage[]} */
		const records = [];
		let before = 0;
		try {
			for (const info of chosen.packages) {
				const bytes = await download(info, (received) => onProgress && onProgress(before + received, total), stop.signal);
				before += bytes.length;
				try {
					records.push(await inspect(bytes, info));
				} catch (error) {
					throw fail(info.title + " cannot be installed. " + error.message, error.code);
				}
			}
		} finally {
			stop.abort();
		}
		await refuseClashes(records);
		// The archives have the last word on what is needed; ContentDB's list may
		// lag behind. A mod pack may hold mods for games other than this one.
		const have = new Set([...chosen.have, ...modNames(records)]);
		for (const record of records) {
			const missing = record.gameId || record.mods.length > 1 ? undefined :
				record.mods[0].depends.find((name) => !have.has(name));
			if (missing)
				throw fail(record.title + " needs the mod “" + missing + "”, which is not available.", "missing-dependency");
		}
		return {records, warnings: records.filter((record) => record.insecure).map((record) => record.title +
			" can ask for the “insecure environment”, which would let it out of Luanti's sandbox. This page never grants " +
			"that, so parts of it may not work.")};
	}

	/** Stores what stage() checked: all of it, or nothing. @param {StagedInstall} staged */
	async function commit(staged) {
		try {
			await content.store.put(staged.records);
		} catch (error) {
			if (error && error.name === "QuotaExceededError")
				throw noSpace(staged.records.reduce((sum, record) => sum + record.size, 0));
			throw fail("The browser could not store the download: " + String(error && error.message || error), "storage");
		}
		worlds.requestPersistence().catch(() => {});
		return staged.records;
	}

	/** Installed packages with a newer release. @returns {Promise<PackageDetails[]>} */
	async function updates() {
		const installed = await content.store.list();
		/** @type {any} */
		let failure = null;
		// One that is gone or renamed on ContentDB stays as it is.
		const latest = await Promise.all(installed.map((entry) => details(entry.id).catch((error) => {
			if (error.code !== "missing")
				failure = error;
			return null;
		})));
		if (failure && !latest.some(Boolean))
			throw failure;
		return /** @type {PackageDetails[]} */ (latest.filter((info, i) => info && info.release > installed[i].release));
	}

	// --- the mods of a world

	/** @param {string} world */
	async function worldState(world) {
		const info = await worlds.get(world);
		const {isEnabled, others} = content.worldMods(world);
		const installed = (await content.store.list()).filter((entry) => !entry.gameId)
			.sort((a, b) => a.title.localeCompare(b.title));
		return {
			installed,
			enabled: installed.filter((entry) => entry.mods.some((mod) => isEnabled(mod.name))).map((entry) => entry.id),
			present: new Set([...await content.gameMods(info.game), ...others]),
		};
	}

	/**
	 * Which mods to turn on for the packages `ids`, and the installed packages
	 * those need. A mod pack's mods that this world cannot satisfy stay off; a
	 * package none of whose mods can run is in `missing`.
	 * @param {{installed: LuantiContentPackage[], present: Set<string>}} state
	 * @param {string[]} ids
	 */
	function resolve(state, ids) {
		const chosen = new Set(ids);
		const {installed, present} = state;
		for (let grew = true; grew;) {
			grew = false;
			const offered = new Set([...present, ...modNames(installed.filter((entry) => chosen.has(entry.id)))]);
			for (const entry of installed.filter((candidate) => chosen.has(candidate.id))) {
				for (const need of entry.mods.flatMap((mod) => mod.depends).filter((name) => !offered.has(name))) {
					const other = installed.find((candidate) => candidate.mods.some((mod) => mod.name === need));
					if (other && !chosen.has(other.id)) {
						chosen.add(other.id);
						grew = true;
					}
				}
			}
		}
		/** @type {Map<string, {id: string, title: string, depends: string[]}>} */
		const on = new Map();
		for (const entry of installed) {
			if (chosen.has(entry.id))
				entry.mods.forEach((mod) => on.set(mod.name, {id: entry.id, title: entry.title, depends: mod.depends}));
		}
		/** @type {Map<string, {title: string, needs: string}>} */
		const off = new Map();
		for (let shrank = true; shrank;) {
			shrank = false;
			for (const [name, mod] of on) {
				const need = mod.depends.find((other) => !on.has(other) && !present.has(other));
				if (need) {
					on.delete(name);
					off.set(name, {title: mod.title, needs: need});
					shrank = true;
				}
			}
		}
		const missing = installed.filter((entry) => chosen.has(entry.id) && !entry.mods.some((mod) => on.has(mod.name)))
			.map((entry) => ({id: entry.id, title: entry.title,
				needs: String((off.get(entry.mods[0].name) || {}).needs || "")}));
		return {ids: [...chosen], mods: new Set(on.keys()), missing};
	}

	/**
	 * @param {string} world
	 * @param {LuantiContentPackage[]} installed
	 * @param {Set<string>} mods
	 */
	function writeWorldMods(world, installed, mods) {
		const path = files.root + "/worlds/" + world + "/world.mt";
		const before = files.readText(path, 262144) || "";
		const conf = files.parseConf(before);
		let text = before;
		for (const {name} of installed.flatMap((entry) => entry.mods)) {
			const key = "load_mod_" + name;
			if (mods.has(name) ? conf[key] !== "true" : conf[key] !== undefined && conf[key] !== "false")
				text = files.setConfValue(text, key, String(mods.has(name)));
		}
		if (text !== before)
			files.write(path, text);
	}

	/**
	 * Turns exactly these installed packages on in a world, with what they need.
	 * @param {string} world
	 * @param {string[]} ids
	 */
	async function setWorldMods(world, ids) {
		await worlds.whenIdle(world);
		const state = await worldState(world);
		const result = resolve(state, ids);
		if (result.missing.length)
			throw fail(result.missing[0].title + " needs the mod “" + result.missing[0].needs +
				"”, which this world does not have.", "missing-dependency");
		writeWorldMods(world, state.installed, result.mods);
		await files.save("content");
		return result;
	}

	/**
	 * The worlds that use a package, and which of their other mods need it.
	 * @param {string} id
	 * @returns {Promise<Array<{world: string, mods: Set<string>, also: string[]}>>}
	 */
	async function usedBy(id) {
		const installed = await content.store.list();
		const record = installed.find((entry) => entry.id === id);
		if (!record)
			throw fail("That is not installed.", "missing");
		const all = await worlds.list();
		if (record.gameId)
			return all.filter((world) => world.game === record.gameId)
				.map((world) => ({world: world.name, mods: new Set(), also: []}));
		const used = [];
		for (const {name: world} of all) {
			const enabled = content.worldMods(world).isEnabled;
			if (!record.mods.some((mod) => enabled(mod.name)))
				continue;
			// Going by names alone keeps this from downloading the worlds' games.
			const gone = new Set(record.mods.map((mod) => mod.name));
			const rest = installed.filter((entry) => !entry.gameId && entry.id !== id);
			for (let grew = true; grew;) {
				grew = false;
				for (const mod of rest.flatMap((entry) => entry.mods)) {
					if (!gone.has(mod.name) && mod.depends.some((name) => gone.has(name))) {
						gone.add(mod.name);
						grew = true;
					}
				}
			}
			used.push({world,
				mods: new Set(rest.flatMap((entry) => entry.mods).map((mod) => mod.name)
					.filter((name) => enabled(name) && !gone.has(name))),
				also: rest.filter((entry) => entry.mods.some((mod) => enabled(mod.name) && gone.has(mod.name)))
					.map((entry) => entry.title)});
		}
		return used;
	}

	/**
	 * Removes a package. Worlds stop asking for its mods and the ones that need
	 * them; the worlds of a removed game stay, for when it is installed again.
	 * @param {string} id
	 */
	async function remove(id) {
		const used = await usedBy(id);
		const installed = await content.store.list();
		if (!installed.some((entry) => entry.id === id && entry.gameId)) {
			for (const {world} of used)
				await worlds.whenIdle(world);
			for (const {world, mods} of used)
				writeWorldMods(world, installed.filter((entry) => !entry.gameId), mods);
			if (used.length)
				await files.save("content");
		}
		await content.store.remove(id);
	}

	return {search, details, plan, relayStatus, stage, commit, updates, worldState, resolve, setWorldMods, usedBy, remove,
		installed: () => content.store.list()};
}
