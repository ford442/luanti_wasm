// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

// Unit tests for installing from ContentDB without a browser:
// client/web/content/library.js and client/web/launcher-content.js on an
// in-memory filesystem and store, with the real worlds.js and zip.js.
// Run: node --test util/wasm/test_content.mjs
// The browser round trip lives in util/wasm/test_content_browser.py.

import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";

import {createContentLibrary, gameIdOf} from "../../client/web/content/library.js";
import {answer, fakePackages, zipOf} from "./fake_contentdb.mjs";
import {memoryFS} from "./memory_fs.mjs";

const web = name => readFile(new URL("../../client/web/" + name, import.meta.url), "utf8");
const source = await web("zip.js") + await web("worlds.js") + await web("launcher-content.js");
const ROOT = "/home/web_user/.luanti";
const packages = await fakePackages();

async function harness({storage = null, relay = "https://relay.example/"} = {}) {
	const FS = memoryFS();
	for (const dir of ["/home", "/home/web_user", ROOT, ROOT + "/worlds", "/games", "/games/bundled", "/games/bundled/mods",
		"/games/bundled/mods/tiny_base"])
		FS.mkdir(dir);
	const worldText = {};
	for (const [name, game] of [["Home", "bundled"], ["Tiny", "tiny_game"]]) {
		FS.mkdir(ROOT + "/worlds/" + name);
		worldText[name] = "gameid = " + game + "\n";
		FS.writeFile(ROOT + "/worlds/" + name + "/world.mt", worldText[name]);
	}
	const loaded = [];
	const Module = {
		luantiPersistence: {getState: () => ({state: "ready", fatal: false}), requestSync: () => Promise.resolve()},
		luantiPackages: {
			manifest: () => Promise.resolve({games: {bundled: {packages: ["b"]}}, packages: {b: {label: "Bundled"}}}),
			loadGame: id => id === "bundled" ? (loaded.push(id), Promise.resolve()) :
				Promise.reject(new Error("This build does not include the game")),
		},
		_luanti_engine_version: () => 0
	};
	const shell = {ui: {moreGames: {addEventListener() {}}}, appendLog() {}, query: new URLSearchParams()};
	new Function("Module", "FS", "window", "location", "navigator", "fetch", "CustomEvent", source)(
		Module, FS, {addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, luantiShell: shell},
		{href: "https://play.example/luanti.html", origin: "https://play.example"}, {storage}, null, class {});
	const content = shell.content;
	const stored = new Map();
	Object.assign(content.store, {
		list: async () => [...stored.values()],
		put: async records => records.forEach(record => stored.set(record.id, record)),
		remove: async id => { stored.delete(id); },
	});
	const requests = [];
	const mine = {...packages};
	const library = createContentLibrary({worlds: Module.luantiWorlds, content, api: "https://contentdb.example/",
		engine: "5.17.0-dev", relay: () => relay, now: () => 5,
		async fetch(href) {
			const url = new URL(href);
			requests.push(href);
			if (url.host === "contentdb.example") {
				const {status, json} = answer(mine, url);
				return new Response(JSON.stringify(json), {status});
			}
			assert.equal(url.host, "relay.example");
			if (url.pathname === "/contentdb/")
				return Response.json({relay: 1, maxBytes: 1});
			const [, , author, name] = url.pathname.split("/");
			const entry = mine[author + "/" + name];
			return new Response(entry.cut ? entry.zip.slice(0, 100) : entry.zip);
		}});
	const install = async (id, game = "bundled") => library.commit(await library.stage(await library.plan(id, game)));
	return {FS, content, library, stored, requests, install, loaded, mine, worlds: Module.luantiWorlds,
		conf: world => FS.readFile(ROOT + "/worlds/" + world + "/world.mt", {encoding: "utf8"}),
		tree: () => [...FS.nodes].map(([path, node]) => path + ":" + (node.data ? node.data.length : "")).sort().join("\n"),
		prepare: (game, world) => content.prepare({game, world}, () => {})};
}

/** The promise rejects with this code, and neither the store nor the filesystem changed. */
async function leavesNothing(h, code, act) {
	const before = [h.tree(), [...h.stored.keys()].join()];
	await assert.rejects(act, error => (assert.equal(error.code, code, error.message), assert.ok(error.message.length > 20), true));
	assert.deepEqual([h.tree(), [...h.stored.keys()].join()], before);
}

test("a game is installed, listed and unpacked where the engine looks", async () => {
	const h = await harness();
	const [found] = await h.library.search("game", "tiny");
	assert.equal(found.id, "tester/tiny_game");
	assert.ok(h.requests[0].includes("engine_version=5.17.0"), h.requests[0]);
	const plan = await h.library.plan(found.id, "bundled");
	assert.equal(plan.packages[0].license, "MIT, CC-BY-SA-4.0");
	assert.deepEqual(plan.packages[0].warnings, ["violence"]);
	assert.ok(!h.requests.some(url => url.includes("relay")), "looking at a package downloads nothing");
	const staged = await h.library.stage(plan);
	assert.equal(h.stored.size, 0, "nothing is stored before commit()");
	await h.library.commit(staged);
	const record = h.stored.get("tester/tiny_game");
	assert.equal(record.gameId, "tiny");
	assert.deepEqual(record.mods, [{name: "tiny_base", depends: []}]);

	await h.prepare("tiny", "Tiny");
	assert.ok(h.FS.nodes.has("/games/tiny/mods/tiny_base/init.lua"));
	assert.ok(!h.tree().includes(ROOT + "/games"), "nothing is unpacked into the persistent tree");
	assert.deepEqual(h.loaded, []);
	assert.equal((await h.worlds.list()).find(world => world.name === "Tiny").game, "tiny");
});

test("a mod brings what it needs, and only runs in worlds it is turned on in", async () => {
	const h = await harness();
	const plan = await h.library.plan("tester/tiny_probe", "bundled");
	assert.deepEqual(plan.packages.map(info => info.id), ["tester/tiny_probe", "tester/tiny_helper"]);
	const staged = await h.library.stage(plan);
	assert.equal(staged.warnings.length, 1);
	assert.match(staged.warnings[0], /^Tiny Probe .*insecure environment/);
	await h.library.commit(staged);
	await h.prepare("bundled", "Home");
	assert.ok(!h.FS.nodes.has("/mods"), "an installed mod is off until it is turned on");

	const result = await h.library.setWorldMods("Home", ["tester/tiny_probe"]);
	assert.deepEqual(result.ids.sort(), ["tester/tiny_helper", "tester/tiny_probe"]);
	assert.match(h.conf("Home"), /load_mod_tiny_probe = true/);
	assert.match(h.conf("Home"), /load_mod_tiny_helper = true/);
	await h.prepare("bundled", "Home");
	assert.ok(h.FS.nodes.has("/mods/tiny_probe/init.lua"));
	assert.ok(h.FS.nodes.has("/mods/tiny_helper/init.lua"), "the folder inside the zip is not part of the path");

	assert.deepEqual((await h.library.usedBy("tester/tiny_helper")).map(({world, also}) => [world, also]),
		[["Home", ["Tiny Probe"]]]);
	await h.library.remove("tester/tiny_helper");
	assert.deepEqual([...h.stored.keys()], ["tester/tiny_probe"]);
	assert.match(h.conf("Home"), /load_mod_tiny_probe = false/);
	assert.match(h.conf("Home"), /load_mod_tiny_helper = false/);
});

test("a world whose mods lack something is refused before the engine starts", async () => {
	const h = await harness();
	await h.install("tester/tiny_probe");
	h.FS.writeFile(ROOT + "/worlds/Home/world.mt", "gameid = bundled\nload_mod_tiny_probe = true\n");
	await assert.rejects(h.prepare("bundled", "Home"), /needs tiny_helper/);
	h.FS.mkdir(ROOT + "/mods");
	for (const name of ["tiny_helper", "tiny_probe"]) {
		h.FS.mkdir(ROOT + "/mods/" + name);
		h.FS.writeFile(ROOT + "/mods/" + name + "/init.lua", "");
	}
	await assert.rejects(h.prepare("bundled", "Home"), /both installed and one of your own/);
});

test("the mods of a pack that a world cannot run stay off", async () => {
	const h = await harness();
	await h.install("tester/pack");
	await h.library.setWorldMods("Home", ["tester/pack"]);
	assert.equal(h.conf("Home"), "gameid = bundled\nload_mod_pack_one = true\n");
	await h.library.setWorldMods("Home", []);
	assert.equal(h.conf("Home"), "gameid = bundled\nload_mod_pack_one = false\n");
});

test("what a game or a mod needs and nobody has is a refusal", async () => {
	const h = await harness();
	await leavesNothing(h, "missing-dependency", () => h.install("tester/orphan"));
	await leavesNothing(h, "missing-dependency", () => h.install("tester/liar")); // Only its mod.conf says so.
	// tiny_base only comes with a game: say which.
	h.FS.rmdir("/games/bundled/mods/tiny_base");
	await assert.rejects(h.library.plan("tester/tiny_probe", "bundled"), /comes with some games.* such as Tiny Game/);
});

test("path traversal, an oversized, a cut and a wrong download leave nothing behind", async () => {
	const h = await harness();
	await h.install("tester/tiny_helper");
	await leavesNothing(h, "unsafe-path", () => h.install("tester/climber"));
	await leavesNothing(h, "too-large", () => h.install("tester/large"));
	assert.ok(!h.requests.some(url => url.includes("relay.example/contentdb/tester/large")), "not even downloaded");
	await leavesNothing(h, "download", () => h.install("tester/cut"));
	// The size is right, the bytes are not.
	const zip = packages["tester/pack"].zip;
	h.mine["tester/pack"] = {...packages["tester/pack"], get zip() {
		const wrong = zip.slice();
		wrong[40] ^= this.asked = (this.asked || 0) + 1;
		return wrong;
	}};
	await leavesNothing(h, "download", () => h.install("tester/pack"));
});

test("an archive that unpacks to too much, or lies about it, is refused", async () => {
	const h = await harness();
	h.content.limits.uncompressedBytes = 100000;
	h.mine["tester/pack"] = {type: "mod", title: "Bomb", zip: await zipOf({"init.lua": "", "zeros": "0".repeat(200000)})};
	await leavesNothing(h, "too-large", () => h.install("tester/pack"));
	// The same archive with a directory that claims one byte.
	const lying = h.mine["tester/pack"].zip.slice();
	const view = new DataView(lying.buffer);
	const at = Buffer.from(lying).lastIndexOf(Buffer.from([0x50, 0x4b, 1, 2]));
	assert.equal(view.getUint32(at + 24, true), 200000);
	view.setUint32(at + 24, 1, true);
	h.mine["tester/pack"] = {type: "mod", title: "Bomb", zip: lying};
	await leavesNothing(h, "invalid", () => h.install("tester/pack"));
	for (const files of [{"readme.txt": ""}, {"modpack.conf": ""}, {"init.lua": "", "mod.conf": "name = ../x"}, {"init.lua": "", "a": "", "a/b": ""}]) {
		h.mine["tester/pack"] = {type: "mod", title: "Odd", zip: await zipOf(files)};
		await leavesNothing(h, "invalid", () => h.install("tester/pack"));
	}
});

test("a full disk leaves nothing behind", async () => {
	const free = await harness({storage: {estimate: async () => ({usage: 1000, quota: 1010}), persisted: async () => true}});
	await leavesNothing(free, "quota", () => free.install("tester/tiny_probe"));
	assert.ok(!free.requests.some(url => url.includes("relay")), "not even downloaded");
	// The browser finds out only while storing.
	const h = await harness();
	h.content.store.put = async () => { throw Object.assign(new Error("full"), {name: "QuotaExceededError"}); };
	await leavesNothing(h, "quota", () => h.install("tester/tiny_probe"));
});

test("two packages cannot bring the same game or mod", async () => {
	const h = await harness();
	await h.install("tester/tiny_helper");
	h.mine["other/tiny_helper"] = {type: "mod", title: "Copy", zip: packages["tester/tiny_helper"].zip};
	await leavesNothing(h, "exists", () => h.install("other/tiny_helper"));
	h.mine["other/bundled"] = {type: "game", title: "Fake bundled", zip: packages["tester/tiny_game"].zip};
	await leavesNothing(h, "exists", () => h.install("other/bundled"));
	h.FS.mkdir(ROOT + "/mods");
	h.FS.mkdir(ROOT + "/mods/pack_two");
	await leavesNothing(h, "exists", () => h.install("tester/pack"));
	assert.equal(gameIdOf("minetest_game"), "minetest");
	assert.equal(gameIdOf("_game"), "_game");
});

test("an update replaces the package", async () => {
	const h = await harness();
	await h.install("tester/tiny_probe");
	assert.deepEqual(await h.library.updates(), []);
	h.mine["tester/tiny_probe"] = {...packages["tester/tiny_probe"], release: 2};
	delete h.mine["tester/tiny_helper"];
	assert.deepEqual((await h.library.updates()).map(info => info.id), ["tester/tiny_probe"]);
	await h.install("tester/tiny_probe");
	assert.equal(h.stored.get("tester/tiny_probe").release, 2);
	assert.equal(h.stored.size, 2);
});

test("without a relay the page says why", async () => {
	const none = await harness({relay: ""});
	assert.match((await none.library.relayStatus()).message, /no download relay/);
	await leavesNothing(none, "relay", () => none.install("tester/tiny_helper"));
	assert.equal((await (await harness()).library.relayStatus()).ok, true);
});
