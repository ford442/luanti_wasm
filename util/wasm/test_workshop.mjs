// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

// Unit tests for the mod workshop without a browser: client/web/workshop/mods.js
// on a small in-memory FS through the real worlds.js and zip.js, and the Lua
// error reporting of client/web/library_luanti.js.
// Run: node --test util/wasm/test_workshop.mjs
// The browser round trip lives in util/wasm/test_workshop_browser.py.

import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";

import {createModStore, isTextFile, locateError} from "../../client/web/workshop/mods.js";
import {templates} from "../../client/web/workshop/templates.js";

const web = name => readFile(new URL("../../client/web/" + name, import.meta.url), "utf8");
const zipSource = await web("zip.js");
const source = zipSource + await web("worlds.js");
const {ZipWriter, memorySink} = new Function(zipSource + "return LuantiZip;")();

const DIR = 0o040000;
const FILE = 0o100000;
const ROOT = "/home/web_user/.luanti";

function memoryFS() {
	const nodes = new Map([["/", {mode: DIR}]]);
	const parent = path => path.slice(0, path.lastIndexOf("/")) || "/";
	const need = path => {
		if (!nodes.has(path))
			throw Object.assign(new Error("ENOENT: " + path), {code: "ENOENT"});
		return nodes.get(path);
	};
	const names = path => [...nodes.keys()].filter(key => key !== "/" && parent(key) === path)
		.map(key => key.slice(key.lastIndexOf("/") + 1));
	return {
		nodes,
		isDir: mode => (mode & 0o170000) === DIR,
		isFile: mode => (mode & 0o170000) === FILE,
		stat: path => ({mode: need(path).mode, size: need(path).data?.length || 0, mtime: new Date(0)}),
		mkdir(path) {
			assert.ok(!nodes.has(path) && need(parent(path)));
			nodes.set(path, {mode: DIR});
		},
		rmdir(path) {
			assert.equal(names(path).length, 0);
			nodes.delete(path);
		},
		unlink(path) {
			need(path);
			nodes.delete(path);
		},
		readdir: path => (need(path), [".", "..", ...names(path)]),
		rename(from, to) {
			assert.ok(need(from) && need(parent(to)) && !nodes.has(to));
			for (const [key, value] of [...nodes])
				if (key === from || key.startsWith(from + "/")) {
					nodes.delete(key);
					nodes.set(to + key.slice(from.length), value);
				}
		},
		writeFile(path, value) {
			need(parent(path));
			nodes.set(path, {mode: FILE, data: typeof value === "string" ? new TextEncoder().encode(value) : new Uint8Array(value)});
		},
		readFile: (path, options) => options?.encoding === "utf8" ?
			new TextDecoder().decode(need(path).data) : need(path).data.slice(),
		open: path => need(path),
		read(stream, buffer, offset, length, position) {
			const slice = stream.data.subarray(position, position + length);
			buffer.set(slice, offset);
			return slice.length;
		},
		close() {}
	};
}

function harness(fetch) {
	const FS = memoryFS();
	for (const dir of ["/home", "/home/web_user", ROOT, ROOT + "/worlds", ROOT + "/worlds/Home"])
		FS.mkdir(dir);
	FS.writeFile(ROOT + "/worlds/Home/world.mt", "gameid = devtest\n");
	const Module = {
		luantiWorldLimits: {archiveBytes: 1 << 20, uncompressedBytes: 1 << 20},
		luantiPersistence: {getState: () => ({state: "ready", fatal: false}), requestSync: () => Promise.resolve()},
		luantiPackages: {manifest: () => Promise.resolve({games: {}, packages: {}})},
		_luanti_engine_version: () => 0
	};
	new Function("Module", "FS", "window", "location", "navigator", "fetch", "CustomEvent", source)(
		Module, FS, {addEventListener() {}, removeEventListener() {}, dispatchEvent() {}},
		{href: "https://play.example/luanti.html", origin: "https://play.example"}, {storage: null}, fetch,
		class {});
	const library = Module.luantiPersistence.library || Module.luantiWorlds;
	return {FS, library, store: createModStore(library),
		worldConfig: () => FS.readFile(ROOT + "/worlds/Home/world.mt", {encoding: "utf8"})};
}

async function archive(files) {
	const sink = memorySink();
	const writer = new ZipWriter(sink);
	for (const [name, text] of Object.entries(files)) {
		const data = new TextEncoder().encode(text);
		await writer.add(name, data.length, (position, length) => data.subarray(position, position + length));
	}
	await writer.finish();
	return sink.blob();
}

test("templates become mods with their own name", () => {
	const {store} = harness();
	for (const {id, title, description} of templates) {
		assert.ok(title && description);
		store.create("my_" + id, id);
		const lua = store.readText("my_" + id, "init.lua");
		assert.ok(!lua.includes("@MOD@"), id);
		assert.match(store.readText("my_" + id, "mod.conf"), new RegExp("^name = my_" + id + "$", "m"));
	}
	assert.deepEqual(store.list(), ["my_abm", "my_command", "my_node", "my_tool"]);
	assert.throws(() => store.create("my_node", "node"), /already exists/);
	for (const name of ["", "Upper", "a b", "../x", "a/b", "x".repeat(49)])
		assert.throws(() => store.create(name, "node"), /Mod names/);
});

test("files stay inside the mod", () => {
	const {store} = harness();
	store.create("m", "node");
	for (const path of ["../../minetest.conf", "/etc/x", "a/../../b", "a b.lua", ".hidden", "web_mod.json"])
		assert.throws(() => store.write("m", path, "x"), undefined, path);
	store.write("m", "sub/more.lua", "return 1");
	const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
	assert.equal(store.addTexture("m", "My block!.PNG", png), "textures/My_block_.png");
	assert.throws(() => store.addTexture("m", "x.png", new Uint8Array(20)), /not a PNG/);
	assert.deepEqual(store.files("m").map(file => file.path),
		["init.lua", "mod.conf", "sub/more.lua", "textures/My_block_.png"]);
	assert.ok(isTextFile("a/b.lua") && isTextFile("LICENSE") && !isTextFile("a.png"));
});

test("a mod is enabled per world, and deleting it takes it out", () => {
	const {store, worldConfig} = harness();
	store.create("m", "node");
	assert.equal(store.isEnabled("m", "Home"), false);
	store.setEnabled("m", "Home", true);
	assert.match(worldConfig(), /^gameid = devtest$/m);
	assert.match(worldConfig(), /^load_mod_m = true$/m);
	assert.deepEqual(store.enabledIn("m"), ["Home"]);
	store.write("m", "mod.conf", "name = other\n");
	assert.throws(() => store.setEnabled("m", "Home", true), /mod\.conf calls this mod other/);
	store.remove("m");
	assert.match(worldConfig(), /^load_mod_m = false$/m);
	assert.deepEqual(store.list(), []);
});

test("export and import round-trip; an import runs only once approved", async () => {
	const {FS, store, worldConfig} = harness();
	store.create("m", "node");
	store.setEnabled("m", "Home", true);
	const before = store.files("m");
	const zip = await store.exportMod("m");
	const plan = await store.inspect(zip, "whatever.zip");
	assert.equal(plan.name, "m");
	assert.equal(plan.exists, true);
	assert.deepEqual(plan.enabledIn, ["Home"]);
	assert.equal(await store.importMod(zip, plan, "https://x.example/m.zip"), "m");
	assert.deepEqual(store.files("m").map(file => file.path).sort(), before.map(file => file.path).sort());

	// Not where the engine looks, whatever a world.mt says; and not enabled.
	assert.ok(!FS.nodes.has(ROOT + "/mods/m"));
	assert.match(worldConfig(), /^load_mod_m = false$/m);
	assert.deepEqual(store.list(), ["m"]);
	assert.deepEqual(store.origin("m"), {source: "https://x.example/m.zip", approved: false});
	assert.throws(() => store.setEnabled("m", "Home", true), /not been approved/);
	assert.throws(() => store.create("m", "node"), /already exists/);

	store.approve("m");
	assert.ok(FS.nodes.has(ROOT + "/mods/m/init.lua"));
	assert.ok(!FS.nodes.has(ROOT + "/mods-pending/m"));
	assert.deepEqual(store.origin("m"), {source: "https://x.example/m.zip", approved: true});
	store.setEnabled("m", "Home", true);
	assert.ok(!(await store.inspect(await store.exportMod("m"), "m.zip")).files.some(file => file.path === "web_mod.json"));
});

test("an archive cannot approve itself, and a bad one stores nothing", async () => {
	const {FS, store} = harness();
	const forged = await archive({"m/init.lua": "", "m/web_mod.json": '{"approved":true}'});
	await store.importMod(forged, await store.inspect(forged, "m.zip"), null);
	assert.deepEqual(store.origin("m"), {source: null, approved: false});

	const before = [...FS.nodes.keys()].sort();
	const cases = [
		[{"m/init.lua": "", "m/../../../minetest.conf": "x"}, /points outside|not imported/],
		[{"/abs/init.lua": ""}, /not imported/],
		[{"m/readme.txt": ""}, /no init\.lua/],
		[{"p/modpack.conf": "", "p/a/init.lua": ""}, /mod pack/],
		[{"init.lua": "", "mod.conf": "name = ../x"}, /usable mod name/],
		[{"m/init.lua": "", "m/big": "x".repeat(2 << 20)}, /./],
	];
	for (const [files, pattern] of cases)
		await assert.rejects(async () => {
			const zip = await archive(files);
			await store.importMod(zip, await store.inspect(zip, "Bad Name.zip"), null);
		}, pattern);
	assert.deepEqual([...FS.nodes.keys()].sort(), before);
});

test("a GitHub download is named by mod.conf, or by its folder", async () => {
	const {store} = harness();
	const named = await archive({"repo-main/init.lua": "", "repo-main/mod.conf": "name = nice\n"});
	assert.equal((await store.inspect(named, "x.zip")).name, "nice");
	assert.equal((await store.inspect(await archive({"repo-main/init.lua": ""}), "x.zip")).name, "repo");
	assert.equal((await store.inspect(await archive({"init.lua": ""}), "flat.zip")).name, "flat");
});

test("shared mods follow the rules of shared worlds", async () => {
	const zip = await archive({"m/init.lua": ""});
	const {store} = harness(url => Promise.resolve(Object.defineProperty(
		new Response(url.includes("big") ? new Uint8Array(2 << 20) : zip), "url", {value: url})));
	assert.equal((await store.fetchShared("https://x.example/m.zip", () => {})).plan.name, "m");
	await assert.rejects(store.fetchShared("http://x.example/m.zip", () => {}), /HTTPS/);
	await assert.rejects(store.fetchShared("https://x.example/big.zip", () => {}), /larger than/);
});

test("errors are found in the mod they belong to", () => {
	const files = {hello: ["init.lua", "sub/a.lua"], other: ["init.lua"]};
	const locate = (file, mod = "") => locateError({mod, file, line: 7, message: ""}, Object.keys(files),
		name => files[name].map(path => ({path, size: 1})));
	assert.deepEqual(locate(ROOT + "/mods/hello/sub/a.lua"), {mod: "hello", path: "sub/a.lua", line: 7});
	assert.deepEqual(locate("...uanti/mods/hello/init.lua"), {mod: "hello", path: "init.lua", line: 7});
	assert.deepEqual(locate("...lo/sub/a.lua", "hello"), {mod: "hello", path: "sub/a.lua", line: 7});
	assert.equal(locate("/games/devtest/mods/hello/init.lua"), null);
	assert.equal(locate("/builtin/game/register.lua"), null);
	assert.equal(locate(""), null);
});

test("the engine's Lua errors carry the line in the mod", async () => {
	const Module = {};
	let functions = {};
	new Function("Module", "UTF8ToString", "LibraryManager", "mergeInto", await web("library_luanti.js"))(
		Module, text => text, {library: {}}, (_, added) => { functions = added; });
	const seen = [];
	Module.luantiOnLuaError = error => seen.push([error.mod, error.file.split("/").pop(), error.line]);
	const report = functions.luanti_js_lua_error;
	report("m", ROOT + "/mods/m/init.lua:3: unexpected symbol near '='");
	report("m", "Runtime error from mod 'm' in callback on_x(): /builtin/game/item.lua:12: bad argument\n" +
		"stack traceback:\n\t[C]: in function 'error'\n\t/builtin/game/item.lua:12: in function 'f'\n\t" +
		ROOT + "/mods/m/a.lua:41: in function <" + ROOT + "/mods/m/a.lua:40>");
	report("??", "out of memory");
	assert.deepEqual(seen, [["m", "init.lua", 3], ["m", "a.lua", 41], ["??", "", 0]]);
	for (let i = 0; i < 300; i++) {
		report("m", "x");
		functions.luanti_js_chat_message("line " + i);
	}
	assert.equal(Module.luantiLuaErrors.length, 20);
	assert.equal(Module.luantiChatLog.length, 200);
	assert.equal(Module.luantiChatLog.at(-1), "line 299");
});
