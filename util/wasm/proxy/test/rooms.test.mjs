// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import {WebSocket} from "ws";
import {decodeFrame, encodeFrame, parseRoomCommand} from "../protocol.mjs";
import {createProxyServer, defaultConfig} from "../server.mjs";

const hex = (/** @type {number} */ bytes) => crypto.randomBytes(bytes).toString("hex");

/**
 * @param {import("node:test").TestContext} t
 * @param {Partial<import("../server.mjs").ProxyOptions>} [options]
 */
async function startProxy(t, options = {}) {
	/** @type {Array<Record<string, unknown>>} */
	const logs = [];
	const server = createProxyServer({
		host: "127.0.0.1", port: 0, allowPublic: false, rooms: true,
		log: (level, event, fields) => logs.push({level, event, ...fields}), ...options,
	});
	if (!server.address())
		await new Promise(resolve => server.once("listening", resolve));
	t.after(() => server.close());
	return {server, logs, url: `ws://127.0.0.1:${server.address().port}`};
}

/** @typedef {{data: import("ws").RawData, isBinary: boolean}} Received */

// A fake client: queues every message so a test can await them in order.
/**
 * @param {import("node:test").TestContext} t
 * @param {string} url
 */
async function connect(t, url) {
	const websocket = new WebSocket(url);
	/** @type {Received[]} */
	const inbox = [];
	/** @type {Array<(item: Received | null) => void>} */
	const waiters = [];
	/** @type {{code: number, reason: string}} */
	let closed = null;
	const push = (/** @type {Received} */ item) => waiters.length ? waiters.shift()(item) : inbox.push(item);
	websocket.on("message", (data, isBinary) => push({data, isBinary}));
	const closedPromise = new Promise(resolve => websocket.on("close", (code, reason) => {
		closed = {code, reason: reason.toString()};
		resolve(closed);
		while (waiters.length)
			waiters.shift()(null);
	}));
	await new Promise((resolve, reject) => {
		websocket.once("open", resolve);
		websocket.once("error", reject);
	});
	t.after(() => websocket.terminate());
	const next = () => inbox.length ? Promise.resolve(inbox.shift()) :
		closed ? Promise.resolve(null) : new Promise(resolve => waiters.push(resolve));
	const text = async () => {
		const message = await next();
		assert.ok(message, "socket closed before a text reply: " + JSON.stringify(closed));
		assert.equal(message.isBinary, false);
		return message.data.toString();
	};
	websocket.send("PROXY IPV4 UDP 1");
	assert.equal(await text(), "PROXY OK 1");
	return {websocket, next, text, closedPromise};
}

test("room commands parse only well-formed ids and tokens", () => {
	const room = hex(16);
	const token = hex(16);
	assert.deepEqual(parseRoomCommand(`HOST ${room} ${token}`), {role: "host", room, token});
	assert.deepEqual(parseRoomCommand(`JOIN ${room}`), {role: "guest", room});
	for (const bad of [`HOST ${room}`, `JOIN ${room.slice(1)}`, `JOIN ${room.toUpperCase()}`,
		`HOST ${room} short`, `JOIN ${room} ${token}`])
		assert.throws(() => parseRoomCommand(bad));
});

test("rooms default to loopback proxies only", () => {
	assert.equal(defaultConfig({}).rooms, true);
	assert.equal(defaultConfig({LUANTI_PROXY_HOST: "0.0.0.0"}).rooms, false);
	assert.equal(defaultConfig({LUANTI_PROXY_HOST: "0.0.0.0", LUANTI_PROXY_ROOMS: "1"}).rooms, true);
	assert.equal(defaultConfig({LUANTI_PROXY_ROOMS: "0"}).rooms, false);
	assert.equal(defaultConfig({}).maxRoomGuests, 8);
});

test("two clients exchange datagrams through a room", async t => {
	const {url, logs, server} = await startProxy(t);
	const room = hex(16);
	const host = await connect(t, url);
	host.websocket.send(`HOST ${room} ${hex(16)}`);
	assert.equal(await host.text(), "ROOM OK host");
	assert.equal(await host.text(), "GUESTS 0");

	const guest = await connect(t, url);
	guest.websocket.send(`JOIN ${room}`);
	assert.equal(await guest.text(), "ROOM OK guest");
	assert.equal(await host.text(), "GUESTS 1");

	// The guest's engine sends to whatever address it was told to join.
	guest.websocket.send(encodeFrame("10.77.0.1", 30000, Buffer.from("hello host")));
	const inbound = await host.next();
	assert.equal(inbound.isBinary, true);
	const fromGuest = decodeFrame(inbound.data);
	assert.match(fromGuest.address, /^100\.64\.\d+\.\d+$/);
	assert.equal(fromGuest.payload.toString(), "hello host");

	// The hosting server answers the guest's virtual address; the guest sees
	// the reply come from the address it sent to.
	host.websocket.send(encodeFrame(fromGuest.address, fromGuest.port, Buffer.from("hello guest")));
	const reply = decodeFrame((await guest.next()).data);
	assert.deepEqual([reply.address, reply.port, reply.payload.toString()],
		["10.77.0.1", 30000, "hello guest"]);

	// A second guest gets a different address.
	const second = await connect(t, url);
	second.websocket.send(`JOIN ${room}`);
	assert.equal(await second.text(), "ROOM OK guest");
	assert.equal(await host.text(), "GUESTS 2");
	second.websocket.send(encodeFrame("10.77.0.1", 30000, Buffer.from("two")));
	const fromSecond = decodeFrame((await host.next()).data);
	assert.notEqual(fromSecond.address, fromGuest.address);

	second.websocket.close();
	assert.equal(await host.text(), "GUESTS 1");
	assert.equal(server.proxy.metrics.values.size > 0, true);
	// The room id is not logged, and room members never touch UDP.
	assert.ok(!JSON.stringify(logs).includes(room));
	assert.equal(server.proxy.metrics.render().includes("luanti_proxy_datagrams_forwarded_total 1"), false);
});

test("a guessed room id is refused", async t => {
	const {url} = await startProxy(t);
	const host = await connect(t, url);
	host.websocket.send(`HOST ${hex(16)} ${hex(16)}`);
	assert.equal(await host.text(), "ROOM OK host");
	const guesser = await connect(t, url);
	guesser.websocket.send(`JOIN ${hex(16)}`);
	const closed = await guesser.closedPromise;
	assert.equal(closed.code, 1008);
	assert.match(closed.reason, /^room_not_found/);
});

test("a hosted room cannot be taken over, and a full room refuses guests", async t => {
	const {url} = await startProxy(t, {maxRoomGuests: 1});
	const room = hex(16);
	const host = await connect(t, url);
	host.websocket.send(`HOST ${room} ${hex(16)}`);
	assert.equal(await host.text(), "ROOM OK host");
	const thief = await connect(t, url);
	thief.websocket.send(`HOST ${room} ${hex(16)}`);
	assert.match((await thief.closedPromise).reason, /^room_taken/);

	const guest = await connect(t, url);
	guest.websocket.send(`JOIN ${room}`);
	assert.equal(await guest.text(), "ROOM OK guest");
	const extra = await connect(t, url);
	extra.websocket.send(`JOIN ${room}`);
	assert.match((await extra.closedPromise).reason, /^room_full/);
});

test("the host leaving closes its guests", async t => {
	const {url, server} = await startProxy(t);
	const room = hex(16);
	const host = await connect(t, url);
	host.websocket.send(`HOST ${room} ${hex(16)}`);
	assert.equal(await host.text(), "ROOM OK host");
	const guest = await connect(t, url);
	guest.websocket.send(`JOIN ${room}`);
	assert.equal(await guest.text(), "ROOM OK guest");
	host.websocket.close();
	const closed = await guest.closedPromise;
	assert.equal(closed.code, 1001);
	assert.match(closed.reason, /^room_closed/);
	assert.equal(server.proxy.rooms.size, 0);
	// The id is free again: a later JOIN is the same refusal as a guess.
	const late = await connect(t, url);
	late.websocket.send(`JOIN ${room}`);
	assert.match((await late.closedPromise).reason, /^room_not_found/);
});

test("a proxy without rooms refuses HOST", async t => {
	const {url} = await startProxy(t, {rooms: false});
	const host = await connect(t, url);
	host.websocket.send(`HOST ${hex(16)} ${hex(16)}`);
	assert.match((await host.closedPromise).reason, /^rooms_disabled/);
});
