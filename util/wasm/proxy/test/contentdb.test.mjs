// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

// The ContentDB relay against a stand-in for ContentDB and its CDN.

import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import {releasePath} from "../contentdb.mjs";
import {parseAllowedOrigins} from "../policy.mjs";
import {createProxyServer, defaultConfig} from "../server.mjs";

const PAGE = "https://play.example.org";
const ZIP = Buffer.alloc(200000, "zip!");

/** @param {http.RequestListener} listener @returns {Promise<{origin: string, server: http.Server, requests: string[]}>} */
function web(listener) {
	/** @type {string[]} */
	const requests = [];
	const server = http.createServer((request, response) => {
		requests.push(request.url || "");
		listener(request, response);
	});
	return new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve({server, requests,
		origin: "http://127.0.0.1:" + /** @type {import("node:net").AddressInfo} */ (server.address()).port})));
}

/**
 * ContentDB, its CDN, a host that is neither, and the relay in front of them.
 * @param {import("node:test").TestContext} t
 * @param {Partial<import("../server.mjs").ProxyOptions>} [options]
 */
async function setup(t, options = {}) {
	const elsewhere = await web((request, response) => response.end("secret"));
	/** @type {http.ServerResponse[]} */
	const held = [];
	const cdn = await web((request, response) => {
		if (request.url === "/hold.zip") {
			response.writeHead(200, {"Content-Length": ZIP.length});
			response.write(ZIP.subarray(0, 1000));
			held.push(response);
		} else if (request.url === "/cut.zip") {
			response.writeHead(200, {"Content-Length": ZIP.length});
			response.write(ZIP.subarray(0, 1000), () => response.destroy());
		} else if (request.url === "/chunked.zip") {
			response.write(ZIP);
			response.end(ZIP);
		} else {
			response.writeHead(200, {"Content-Length": ZIP.length, "Content-Type": "text/html"});
			response.end(ZIP);
		}
	});
	/** @type {Record<string, string>} release -> where its download redirects */
	const releases = {
		1: cdn.origin + "/file.zip", 2: elsewhere.origin + "/file.zip", 3: "/loop",
		4: cdn.origin + "/chunked.zip", 5: cdn.origin + "/cut.zip", 6: cdn.origin + "/hold.zip",
		7: "file:///etc/passwd", 8: cdn.origin.replace("//", "//user:pass@") + "/file.zip",
	};
	const contentdb = await web((request, response) => {
		// As the real one does.
		if (/^(Luanti|Minetest)/.test(request.headers["user-agent"] || "")) {
			response.writeHead(500).end();
			return;
		}
		const match = /^\/packages\/someone\/thing\/releases\/(\d+)\/download\/$/.exec(request.url || "");
		const target = request.url === "/loop" ? "/loop" : match && releases[match[1]];
		response.writeHead(target ? 302 : 404, target ? {Location: target} : {});
		response.end();
	});
	const relay = createProxyServer({host: "127.0.0.1", port: 0, log: () => {}, contentdb: true,
		contentdbUrl: contentdb.origin, contentdbOrigins: [contentdb.origin, cdn.origin],
		allowedOrigins: parseAllowedOrigins(PAGE), ...options});
	await new Promise(resolve => relay.once("listening", resolve));
	t.after(() => {
		relay.close();
		for (const {server} of [elsewhere, cdn, contentdb]) {
			server.close();
			server.closeAllConnections();
		}
	});
	const base = "http://127.0.0.1:" + relay.address().port;
	/** @param {string} path @param {RequestInit} [init] */
	const get = (path, init) => fetch(base + path, {headers: {Origin: PAGE}, ...init});
	return {base, get, relay, elsewhere, contentdb, cdn, held};
}

/** @param {Response} response @param {number} status @param {string} tag */
async function refused(response, status, tag) {
	assert.equal(response.status, status);
	assert.equal((await response.json()).error, tag);
}

test("the relay is off unless its operator turns it on", async t => {
	assert.equal(defaultConfig({}).contentdb, false);
	assert.equal(defaultConfig({LUANTI_PROXY_CONTENTDB: "1"}).contentdb, true);
	const {get, contentdb} = await setup(t, {contentdb: false});
	assert.equal((await get("/contentdb/")).status, 404);
	assert.equal((await get("/contentdb/someone/thing/1")).status, 404);
	assert.deepEqual(contentdb.requests, []);
});

test("the environment cannot point the relay somewhere else", () => {
	const config = defaultConfig({LUANTI_PROXY_CONTENTDB: "1", LUANTI_PROXY_CONTENTDB_URL: "http://10.0.0.1",
		LUANTI_PROXY_CONTENTDB_ORIGINS: "http://10.0.0.1"});
	assert.equal(config.contentdbUrl, "https://content.luanti.org");
	assert.deepEqual(config.contentdbOrigins, ["https://content.luanti.org", "https://cdn.content.luanti.org"]);
});

test("a release is relayed, readable by the allowed page", async t => {
	const {get, relay} = await setup(t);
	assert.deepEqual(await (await get("/contentdb/")).json(), {relay: 1, maxBytes: 134217728});
	const response = await get("/contentdb/someone/thing/1");
	assert.equal(response.status, 200);
	assert.equal(response.headers.get("access-control-allow-origin"), PAGE);
	assert.equal(response.headers.get("content-type"), "application/zip");
	assert.equal(response.headers.get("content-disposition"), "attachment");
	assert.equal(response.headers.get("content-length"), String(ZIP.length));
	assert.deepEqual(Buffer.from(await response.arrayBuffer()), ZIP);
	const metrics = relay.proxy.metrics.render();
	assert.match(metrics, /luanti_proxy_contentdb_requests_total\{result="ok"\} \d/);
	assert.ok(metrics.includes("luanti_proxy_contentdb_bytes_total " + ZIP.length));
});

test("only a release can be asked for, never a URL", async t => {
	for (const path of ["/contentdb/a/b/1/", "/contentdb/../b/1", "/contentdb/./b/1", "/contentdb/a/B/1",
		"/contentdb/a/b/0", "/contentdb/a/b/x", "/contentdb/a/b", "/contentdb/a%2fb/c/1", "/contentdb/a/b/1/download",
		"/contentdb/https://example.org/x/1", "/contentdb/a\\b/c/1", "/contentdb/a@b/c/1", "/contentdb/a/../1"])
		assert.equal(releasePath(path), null, path);
	assert.equal(releasePath("/contentdb/Some-One.x/a_b2/17"), "/packages/Some-One.x/a_b2/releases/17/download/");
	const {get, contentdb} = await setup(t);
	await refused(await get("/contentdb/http%3A%2F%2F127.0.0.1/thing/1"), 400, "request");
	await refused(await get("/contentdb/someone/thing/1", {method: "POST", headers: {Origin: PAGE}}), 405, "method");
	assert.deepEqual(contentdb.requests, []);
});

test("a redirect to another host is not followed", async t => {
	const {get, elsewhere} = await setup(t);
	for (const release of [2, 7, 8])
		await refused(await get("/contentdb/someone/thing/" + release), 502, "redirect");
	await refused(await get("/contentdb/someone/thing/3"), 502, "redirect");
	assert.deepEqual(elsewhere.requests, []);
	await refused(await get("/contentdb/someone/thing/99"), 404, "not_found");
});

test("other origins get no file, and are told why", async t => {
	const {get, contentdb} = await setup(t);
	for (const headers of [{Origin: "https://evil.example"}, /** @type {Record<string, string>} */ ({})])
		for (const path of ["/contentdb/", "/contentdb/someone/thing/1"]) {
			const response = await get(path, {headers});
			assert.equal(response.headers.get("access-control-allow-origin"), "*");
			await refused(response, 403, "origin");
		}
	assert.deepEqual(contentdb.requests, []);
});

test("requests are limited per address", async t => {
	const {get, contentdb} = await setup(t, {contentdbRequestsPerMinute: 2});
	for (let i = 0; i < 2; i++)
		await (await get("/contentdb/someone/thing/1")).arrayBuffer();
	await refused(await get("/contentdb/someone/thing/1"), 429, "rate_limited");
	assert.equal(contentdb.requests.length, 2);
});

test("downloads at once are limited, and leaving frees the place", async t => {
	const {get, relay} = await setup(t, {contentdbMaxDownloadsPerIp: 1});
	const leave = new AbortController();
	const first = await get("/contentdb/someone/thing/6", {signal: leave.signal});
	assert.equal(first.status, 200);
	await refused(await get("/contentdb/someone/thing/1"), 429, "per_ip_limit");
	leave.abort();
	await first.arrayBuffer().catch(() => {});
	for (let i = 0; i < 100 && !relay.proxy.metrics.render().includes("luanti_proxy_contentdb_active 0"); i++)
		await new Promise(resolve => setTimeout(resolve, 20));
	assert.equal((await get("/contentdb/someone/thing/1")).status, 200);
});

test("a package over the size limit is refused, or cut off when it did not say", async t => {
	const {get} = await setup(t, {contentdbMaxBytes: 150000});
	await refused(await get("/contentdb/someone/thing/1"), 413, "too_large");
	await assert.rejects(async () => {
		const response = await get("/contentdb/someone/thing/4");
		await response.arrayBuffer();
	});
});

test("a download that breaks off or stalls never looks complete", async t => {
	const {get} = await setup(t, {contentdbIdleMs: 300});
	for (const release of [5, 6])
		await assert.rejects(async () => (await get("/contentdb/someone/thing/" + release)).arrayBuffer());
});
