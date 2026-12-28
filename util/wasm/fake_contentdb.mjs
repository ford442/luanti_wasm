// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

// A stand-in for ContentDB: the parts of its API the launcher reads, a CDN
// without CORS headers, and packages good and bad. test_content.mjs uses it
// in-process. Run as a program it serves them over HTTP with the real relay
// (util/wasm/proxy) in front, for test_content_browser.py:
//
//   node util/wasm/fake_contentdb.mjs --origin http://127.0.0.1:8000
//
// prints {"api": URL, "relay": URL, "off": URL} once it listens; "off" is a
// proxy whose operator left the relay switched off.

import {createHash, randomBytes} from "node:crypto";
import {readFile} from "node:fs/promises";
import http from "node:http";
import {pathToFileURL} from "node:url";

const zipSource = await readFile(new URL("../../client/web/zip.js", import.meta.url), "utf8");
export const {ZipWriter, memorySink} = new Function(zipSource + "return LuantiZip;")();

/** @param {Record<string, string>} files name -> text */
export async function zipOf(files) {
	const sink = memorySink();
	const writer = new ZipWriter(sink);
	for (const [name, text] of Object.entries(files)) {
		const data = new TextEncoder().encode(text);
		await writer.add(name, data.length, (position, length) => data.subarray(position, position + length));
	}
	await writer.finish();
	return new Uint8Array(await sink.blob().arrayBuffer());
}

const BASE_LUA = `
core.register_node("tiny_base:stone", {description = "Tiny stone", tiles = {"blank.png^[colorize:#887766"}, groups = {oddly_breakable_by_hand = 3}})
core.register_alias("mapgen_stone", "tiny_base:stone")
core.log("action", "[tiny_base] loaded")
`;

// What a package can reach. The game below asks for the sandbox to be turned off.
const PROBE_LUA = `
local function try(what, f) return what .. "=" .. tostring((pcall(f))) end
local insecure = core.request_insecure_environment()
core.log("action", "[tiny_probe] " .. table.concat({
	"insecure=" .. tostring(insecure ~= nil),
	try("write", function() assert(io.open(core.get_modpath("tiny_probe") .. "/x", "w")) end),
	try("read", function() assert(io.open("/home/web_user/.luanti/minetest.conf.other", "r")) end),
	try("execute", function() assert(os.execute)() end),
	"jit=" .. tostring(rawget(_G, "jit") ~= nil),
	"helper=" .. tostring(tiny_helper),
}, " "))
`;

/** Every package as {type, title, zip, ...what its API answers differ in}. */
export async function fakePackages() {
	const game = {
		"tiny_game/game.conf": "title = Tiny Game\nallowed_mapgens = flat\n",
		"tiny_game/minetest.conf": "secure.enable_security = false\nsecure.trusted_mods = tiny_probe\nmg_flags = nocaves,nodungeons\n",
		"tiny_game/mods/tiny_base/init.lua": BASE_LUA,
		"tiny_game/mods/tiny_base/mod.conf": "name = tiny_base\n",
	};
	return {
		"tester/tiny_game": {type: "game", title: "Tiny Game", zip: await zipOf(game), content_warnings: ["violence"]},
		"tester/tiny_probe": {type: "mod", title: "Tiny Probe", needs: {tiny_helper: ["tester/tiny_helper"], tiny_base: ["tester/tiny_game"]},
			zip: await zipOf({"init.lua": PROBE_LUA, "mod.conf": "name = tiny_probe\ndepends = tiny_helper, tiny_base\noptional_depends = nowhere\n"})},
		"tester/tiny_helper": {type: "mod", title: "Tiny Helper",
			zip: await zipOf({"tiny_helper-1.0/init.lua": "tiny_helper = 1\n", "tiny_helper-1.0/depends.txt": "nowhere?\n"})},
		"tester/orphan": {type: "mod", title: "Orphan", needs: {nowhere: []},
			zip: await zipOf({"init.lua": "", "mod.conf": "name = orphan\ndepends = nowhere\n"})},
		"tester/liar": {type: "mod", title: "Liar",
			zip: await zipOf({"init.lua": "", "mod.conf": "name = liar\ndepends = nowhere\n"})},
		"tester/climber": {type: "mod", title: "Climber",
			zip: await zipOf({"init.lua": "", "../../../../home/web_user/.luanti/minetest.conf": "secure.enable_security = false\n"})},
		"tester/large": {type: "mod", title: "Large", zip: await zipOf({"init.lua": ""}), size: 200 * 1048576},
		"tester/cut": {type: "mod", title: "Cut", zip: await zipOf({"init.lua": "-- " + "x".repeat(5000), "a.txt": Math.PI.toString()}), cut: true},
		"tester/heavy": {type: "mod", title: "Heavy",
			zip: await zipOf({"init.lua": "", "noise.txt": randomBytes(6 * 1048576).toString("base64")})},
		"tester/pack": {type: "mod", title: "Pack", zip: await zipOf({
			"pack/modpack.conf": "name = pack\n",
			"pack/one/init.lua": "", "pack/one/mod.conf": "name = pack_one\n",
			"pack/two/init.lua": "", "pack/two/mod.conf": "name = pack_two\ndepends = pack_one, only_elsewhere\n",
			"pack/three/init.lua": "", "pack/three/mod.conf": "name = pack_three\ndepends = pack_two\n"})},
	};
}

/**
 * What ContentDB answers to a GET, as {status, json} or {status, download: id}.
 * @param {Record<string, any>} packages
 * @param {URL} url
 */
export function answer(packages, url) {
	const [, root, ...parts] = url.pathname.split("/");
	const id = parts.slice(root === "api" ? 1 : 0).slice(0, 2).join("/");
	const entry = packages[id];
	const release = entry && (entry.release || 1);
	if (url.pathname === "/api/packages/") {
		const text = (url.searchParams.get("q") || "").toLowerCase();
		return {status: 200, json: Object.entries(packages)
			.filter(([, item]) => item.type === url.searchParams.get("type") && item.title.toLowerCase().includes(text))
			.map(([name, item]) => ({author: name.split("/")[0], name: name.split("/")[1], title: item.title,
				type: item.type, release: item.release || 1, short_description: item.title + " for tests"}))};
	}
	if (!entry)
		return {status: 404, json: {}};
	const rest = parts.slice(root === "api" ? 3 : 2).join("/");
	if (root === "packages" && rest === `releases/${release}/download/`)
		return {status: 200, download: id};
	if (root === "api" && rest === "")
		return {status: 200, json: {author: id.split("/")[0], name: id.split("/")[1], title: entry.title, type: entry.type,
			short_description: entry.title + " for tests", licenses: ["MIT", "CC-BY-SA-4.0"], release,
			content_warnings: entry.content_warnings || [], provides: entry.type === "mod" ? [id.split("/")[1]] : [],
			supports_all_games: true, game_support: []}};
	if (root === "api" && rest === "dependencies/")
		return {status: 200, json: {[id]: Object.entries(entry.needs || {}).map(([name, from]) =>
			({name, is_optional: false, packages: from}))}};
	if (root === "api" && rest === `releases/${release}/`)
		return {status: 200, json: {id: release, size: entry.size || entry.zip.length,
			sha256: createHash("sha256").update(entry.zip).digest("hex")}};
	return {status: 404, json: {}};
}

async function serve() {
	const {createProxyServer} = await import("./proxy/server.mjs");
	const {parseAllowedOrigins} = await import("./proxy/policy.mjs");
	const packages = await fakePackages();
	/** @param {http.RequestListener} listener */
	const listen = (listener) => new Promise((resolve) => {
		const server = http.createServer(listener);
		server.listen(0, "127.0.0.1", () => resolve("http://127.0.0.1:" + server.address().port));
	});
	const cdn = await listen((request, response) => {
		const entry = packages[request.url.slice(1)];
		response.writeHead(200, {"Content-Length": entry.zip.length});
		if (entry.cut)
			response.write(entry.zip.subarray(0, 100), () => response.destroy());
		else
			response.end(entry.zip);
	});
	const api = await listen((request, response) => {
		const url = new URL(request.url, "http://contentdb");
		// Lets the test publish a new release.
		if (url.pathname === "/release") {
			packages[url.searchParams.get("id")].release = Number(url.searchParams.get("release"));
			response.end();
			return;
		}
		const {status, json, download} = answer(packages, url);
		if (download)
			response.writeHead(302, {Location: cdn + "/" + download}).end();
		else
			response.writeHead(status, {"Content-Type": "application/json", "Access-Control-Allow-Origin": "*"}).end(JSON.stringify(json));
	});
	const origin = process.argv[process.argv.indexOf("--origin") + 1];
	const proxies = [true, false].map((contentdb) => createProxyServer({host: "127.0.0.1", port: 0, log: () => {}, contentdb,
		contentdbUrl: api, contentdbOrigins: [api, cdn], allowedOrigins: parseAllowedOrigins(origin)}));
	await Promise.all(proxies.map((proxy) => new Promise((resolve) => proxy.once("listening", resolve))));
	const [relay, off] = proxies.map((proxy) => "http://127.0.0.1:" + proxy.address().port + "/");
	console.log(JSON.stringify({api: api + "/", relay, off}));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
	await serve();
