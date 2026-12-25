// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

// @ts-check

// The workshop's mods: folders under /home/web_user/.luanti/mods, which the
// engine reads as user mods and IDBFS persists. Creating, editing, enabling
// in a world, zip export, and import of an untrusted zip.
//
// No DOM and no globals: everything comes in through `library`
// (Module.luantiWorlds, whose `_files` are the helpers of worlds.js), so
// util/wasm/test_workshop.mjs runs it on an in-memory filesystem.

import {templates} from "./templates.js";

// Written next to the files of an imported mod: where it came from. Never
// exported, listed or imported.
const META_FILE = "web_mod.json";
// MODNAME_ALLOWED_CHARS in src/content/mods.h.
const MOD_NAME = /^[a-z0-9_]{1,48}$/;
const FILE_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
const MAX_TEXT_BYTES = 1024 * 1024;
const MAX_TEXTURE_BYTES = 4 * 1024 * 1024;
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const TEXT_FILE = /\.(lua|conf|txt|md|json|tr|po|pot|csv|glsl|obj)$|^(license|readme|copying)$/i;

/** @typedef {{path: string, size: number}} ModFile A path relative to the mod folder. */
/**
 * Of an imported mod. `approved`: the player agreed to run it.
 * @typedef {{source: string | null, approved: boolean}} ModOrigin
 */
/**
 * What importing a zip would do. `entries` are the checked zip entries.
 * @typedef {{name: string, files: ModFile[], bytes: number, exists: boolean, enabledIn: string[],
 *   entries: Array<{path: string, entry: any}>}} ModPlan
 */

/** @param {string} path */
export function isTextFile(path) {
	return TEXT_FILE.test(path.slice(path.lastIndexOf("/") + 1));
}

/**
 * The mod and the file in it that a Lua error happened in, or null when that is
 * not one of `mods`. Lua shortens a long path from the left
 * ("...uanti/mods/hello/init.lua").
 * @param {LuantiLuaError} error
 * @param {string[]} mods
 * @param {(mod: string) => ModFile[]} filesOf
 * @returns {{mod: string, path: string, line: number} | null}
 */
export function locateError(error, mods, filesOf) {
	const match = /(?:^|\/)mods\/([a-z0-9_]+)\/(.+)$/.exec(error.file);
	if (match && !error.file.startsWith("/games/") && mods.includes(match[1]) &&
			filesOf(match[1]).some((file) => file.path === match[2]))
		return {mod: match[1], path: match[2], line: error.line};
	if (error.file.startsWith("...") && mods.includes(error.mod)) {
		// Shortened inside the mod's own name.
		const file = filesOf(error.mod).find((entry) => error.file.endsWith("/" + entry.path));
		if (file)
			return {mod: error.mod, path: file.path, line: error.line};
	}
	return null;
}

/** @param {LuantiWorldLibrary} library */
export function createModStore(library) {
	const files = library._files;
	const root = files.root + "/mods";
	// Imported mods wait here, where the engine does not look, until the player
	// approves them. Leaving them out of world.mt is not enough: a world
	// imported later can name them in its own.
	const pending = files.root + "/mods-pending";

	/**
	 * @param {string} message
	 * @param {string} [code]
	 */
	function fail(message, code) {
		return files.zip.error(message, code);
	}

	/** @param {string} name */
	function validateName(name) {
		name = String(name || "").trim();
		if (!MOD_NAME.test(name))
			throw fail("Mod names use lower-case letters, numbers and _ (at most 48).", "name");
		return name;
	}

	/** @param {string} name */
	function exists(name) {
		return files.isDir(root + "/" + name) || files.isDir(pending + "/" + name);
	}

	/** @param {string} name */
	function requireMod(name) {
		if (!MOD_NAME.test(name) || !exists(name))
			throw fail("There is no mod called " + name + ".", "missing");
		return (files.isDir(root + "/" + name) ? root : pending) + "/" + name;
	}

	/**
	 * The full path of a file in a mod. An imported mod's own file names only have
	 * to be safe; a new one has to be a name every platform and Lua path takes.
	 * @param {string} name
	 * @param {string} path
	 */
	function filePath(name, path) {
		const checked = files.zip.checkEntryPath(path, library.limits());
		const full = requireMod(name) + "/" + checked;
		if (checked === META_FILE ||
				(!files.exists(full) && checked.split("/").some((/** @type {string} */ part) => !FILE_NAME.test(part))))
			throw fail("File names use letters, numbers and _ . -", "name");
		return full;
	}

	/** null for a mod that was written here. @param {string} name @returns {ModOrigin | null} */
	function origin(name) {
		const directory = requireMod(name);
		const approved = directory.startsWith(root + "/");
		let source = null;
		try {
			source = JSON.parse(files.readText(directory + "/" + META_FILE, 16384) || "null").source;
		} catch (_) {
			if (approved)
				return null;
		}
		return {source, approved};
	}

	/** @param {string} name @returns {ModFile[]} */
	function list(name) {
		return files.walk(requireMod(name), "")
			.filter((file) => file.rel !== META_FILE)
			.map((file) => ({path: file.rel, size: file.size}))
			.sort((a, b) => a.path.split("/").length - b.path.split("/").length ||
				(a.path < b.path ? -1 : 1));
	}

	/**
	 * @param {string} name
	 * @param {string} path
	 * @param {string | Uint8Array} data
	 */
	function write(name, path, data) {
		const target = filePath(name, path);
		files.mkdirs(target.slice(0, target.lastIndexOf("/")));
		files.write(target, data);
	}

	/** @param {string} world */
	function worldConfig(world) {
		const path = files.root + "/worlds/" + world + "/world.mt";
		return {path, text: files.readText(path, 256 * 1024) || ""};
	}

	/** @param {string} name @param {string} world */
	function isEnabled(name, world) {
		const value = files.parseConf(worldConfig(world).text)["load_mod_" + name];
		return !!value && value !== "false" && value !== "nil";
	}

	/**
	 * @param {string} name
	 * @param {string} world
	 * @param {boolean} enabled
	 */
	function setEnabled(name, world, enabled) {
		const {path, text} = worldConfig(world);
		if (!text)
			throw fail("There is no world called " + world + ".", "missing");
		if (enabled) {
			requireMod(name);
			const from = origin(name);
			if (from && !from.approved)
				throw fail(name + " was imported and has not been approved yet.", "unapproved");
			// The engine goes by mod.conf, and would not find the mod.
			const named = files.parseConf(files.readText(root + "/" + name + "/mod.conf", 65536)).name;
			if (named && named !== name)
				throw fail("mod.conf calls this mod " + named + "; it has to say name = " + name + ".", "name");
		}
		if (isEnabled(name, world) !== enabled)
			files.write(path, files.setConfValue(text, "load_mod_" + name, String(enabled)));
	}

	/** @param {string} name @returns {string[]} */
	function enabledIn(name) {
		const worlds = files.root + "/worlds";
		return !files.isDir(worlds) ? [] : files.children(worlds).filter((world) =>
			!world.startsWith(".") && files.exists(worlds + "/" + world + "/world.mt") &&
			isEnabled(name, world));
	}

	/**
	 * Reads an archive's directory and decides what it would import, without
	 * writing anything. A mod is a zip of its folder, or of its files; the
	 * single top folder of e.g. a GitHub download does not name it if mod.conf does.
	 * @param {Blob} blob
	 * @param {string} fileName
	 * @returns {Promise<ModPlan>}
	 */
	async function inspect(blob, fileName) {
		const zip = files.zip;
		const limits = library.limits();
		const entries = [];
		const seen = new Set();
		for (const entry of await zip.readDirectory(blob, limits)) {
			const path = zip.checkEntryPath(entry.name, limits);
			if (entry.symlink)
				throw fail("Archive entry " + JSON.stringify(entry.name) +
					" is a symbolic link; the archive was not imported.", "unsafe-path");
			if (entry.directory)
				continue;
			if (seen.has(path.toLowerCase()))
				throw zip.readError("it contains " + JSON.stringify(path) + " twice.");
			seen.add(path.toLowerCase());
			entries.push({path, entry});
		}
		const top = entries.length ? entries[0].path.split("/")[0] + "/" : "";
		const nested = !entries.some((item) => item.path === "init.lua") &&
			entries.every((item) => item.path.startsWith(top));
		const mod = entries.map((item) => ({entry: item.entry,
			path: nested ? item.path.slice(top.length) : item.path}))
			.filter((item) => item.path !== META_FILE)
			.sort((a, b) => a.path < b.path ? -1 : 1);
		if (mod.some((item) => item.path === "modpack.conf" || item.path === "modpack.txt"))
			throw zip.readError("it is a mod pack; import its mods one by one.");
		if (!mod.some((item) => item.path === "init.lua"))
			throw zip.readError("it does not contain a Luanti mod (no init.lua).");
		const conf = mod.find((item) => item.path === "mod.conf");
		const named = conf ? files.parseConf(await zip.entryText(blob, conf.entry, 65536)).name : "";
		const name = String(named || (nested ? top.slice(0, -1) : fileName.replace(/\.zip$/i, "")))
			.replace(/-(main|master)$/, "");
		if (!MOD_NAME.test(name))
			throw zip.readError("it does not say a usable mod name (mod.conf: name = ...).");
		return {
			name,
			files: mod.map((item) => ({path: item.path, size: item.entry.size})),
			bytes: mod.reduce((sum, item) => sum + item.entry.size, 0),
			exists: exists(name),
			enabledIn: enabledIn(name),
			entries: mod,
		};
	}

	return {
		validateName,
		exists,
		origin,
		files: list,
		write,
		isEnabled,
		setEnabled,
		enabledIn,
		inspect,

		/** Save the filesystem to the browser's storage; resolves once it is on disk. */
		save() {
			return files.save("workshop");
		},

		/** @returns {string[]} */
		list() {
			return [root, pending].flatMap((parent) => !files.isDir(parent) ? [] :
				files.children(parent).filter((name) =>
					MOD_NAME.test(name) && files.isDir(parent + "/" + name) &&
					!files.exists(parent + "/" + name + "/modpack.conf") &&
					!files.exists(parent + "/" + name + "/modpack.txt"))).sort();
		},

		/**
		 * @param {string} name
		 * @param {string} template
		 */
		create(name, template) {
			name = validateName(name);
			if (exists(name))
				throw fail("A mod called " + name + " already exists.", "exists");
			const source = templates.find((entry) => entry.id === template);
			if (!source)
				throw fail("There is no template " + template + ".", "missing");
			files.mkdirs(root + "/" + name + "/textures");
			write(name, "init.lua", source.lua.replaceAll("@MOD@", name));
			write(name, "mod.conf", "name = " + name + "\ndescription = " + source.description + "\n");
			return name;
		},

		/** @param {string} name @param {string} path */
		readText(name, path) {
			return files.readText(filePath(name, path), MAX_TEXT_BYTES);
		},

		/** @param {string} name @param {string} path @returns {Uint8Array<ArrayBuffer>} */
		readBytes(name, path) {
			const file = list(name).find((entry) => entry.path === path);
			if (!file)
				throw fail("There is no file " + path + ".", "missing");
			return files.readRange(requireMod(name) + "/" + path, 0, file.size);
		},

		/**
		 * @param {string} name
		 * @param {string} fileName
		 * @param {Uint8Array} bytes
		 * @returns {string} The new file's path.
		 */
		addTexture(name, fileName, bytes) {
			if (!/\.png$/i.test(fileName) || PNG_MAGIC.some((byte, i) => bytes[i] !== byte))
				throw fail(fileName + " is not a PNG image.", "invalid");
			if (bytes.length > MAX_TEXTURE_BYTES)
				throw fail(fileName + " is larger than " + files.zip.megabytes(MAX_TEXTURE_BYTES) + ".", "too-large");
			const base = fileName.replace(/\.png$/i, "").replace(/[^A-Za-z0-9_.-]+/g, "_")
				.replace(/^[^A-Za-z0-9_]+/, "") || "texture";
			const path = "textures/" + base + ".png";
			write(name, path, bytes);
			return path;
		},

		/** @param {string} name @param {string} path */
		removeFile(name, path) {
			files.removeTree(filePath(name, path));
		},

		/** Delete the mod and stop every world from asking for it. @param {string} name */
		remove(name) {
			files.removeTree(requireMod(name));
			for (const world of enabledIn(name))
				setEnabled(name, world, false);
		},

		/** The player saw an imported mod's files and agreed to run it. @param {string} name */
		approve(name) {
			const directory = requireMod(name);
			if (directory.startsWith(root + "/"))
				return;
			files.mkdirs(root);
			files.rename(directory, root + "/" + name);
		},

		/** @param {string} name @returns {Promise<Blob>} */
		async exportMod(name) {
			const directory = requireMod(name);
			const sink = files.zip.memorySink();
			const writer = new files.zip.ZipWriter(sink);
			for (const file of list(name))
				await writer.add(name + "/" + file.path, file.size,
					(/** @type {number} */ position, /** @type {number} */ length) =>
						files.readRange(directory + "/" + file.path, position, length));
			await writer.finish();
			return sink.blob();
		},

		/**
		 * Unpacks an inspected archive. The mod is only stored: a world loads it
		 * once approve() and setEnabled() were called. Worlds that name it
		 * already stop doing so, or approving it would run it in them, too.
		 * @param {Blob} blob
		 * @param {ModPlan} plan
		 * @param {string | null} source
		 */
		async importMod(blob, plan, source) {
			const target = pending + "/" + validateName(plan.name);
			const staging = pending + "/.import-" + Date.now().toString(36);
			try {
				files.mkdirs(staging);
				for (const {path, entry} of plan.entries) {
					/** @type {Uint8Array[]} */
					const parts = [];
					await files.zip.extractEntry(blob, entry, (/** @type {Uint8Array} */ chunk) => { parts.push(chunk); });
					const file = staging + "/" + path;
					files.mkdirs(file.slice(0, file.lastIndexOf("/")));
					files.write(file, new Uint8Array(await new Blob(/** @type {BlobPart[]} */ (parts)).arrayBuffer()));
				}
				files.write(staging + "/" + META_FILE, JSON.stringify({source}));
				for (const world of enabledIn(plan.name))
					setEnabled(plan.name, world, false);
				if (exists(plan.name))
					files.removeTree(requireMod(plan.name));
				files.rename(staging, target);
			} catch (error) {
				files.removeTree(staging);
				throw error;
			}
			await files.save("workshop");
			return plan.name;
		},

		/** @param {string} url @param {(done: number, total: number) => void} onProgress */
		async fetchShared(url, onProgress) {
			const shared = await files.download(url, {onProgress}, "mod");
			return {...shared, plan: await inspect(shared.blob, shared.fileName)};
		},
	};
}
