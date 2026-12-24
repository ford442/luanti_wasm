// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

// Two copies of client/web/network.js, a hosting page and a guest page, share
// one room on a real proxy: the path a "Play with a friend" link takes, with
// the engine replaced by direct calls to the bridge.

import assert from "node:assert/strict";
import test from "node:test";
import {createProxyServer} from "../server.mjs";
import {loadPage} from "./page-harness.mjs";

const SERVER_HANDLE = 7;

/**
 * @param {() => unknown} predicate
 * @param {string} what
 */
async function until(predicate, what) {
	for (let i = 0; i < 200; i++) {
		if (predicate())
			return;
		await new Promise(resolve => setTimeout(resolve, 10));
	}
	assert.fail("timed out waiting for " + what);
}

/** @param {number} value */
function ipv4(value) {
	return [value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255].join(".");
}

test("a hosting page and a guest page exchange datagrams through a room", async t => {
	const server = createProxyServer({host: "127.0.0.1", port: 0, rooms: true, log: () => {}});
	await new Promise(resolve => server.once("listening", resolve));
	t.after(() => server.close());
	const proxyUrl = `ws://127.0.0.1:${server.address().port}`;

	const host = loadPage({proxyUrl});
	const id = host.api.hostRoom();
	assert.match(id, /^[0-9a-f]{32}$/);
	assert.equal(host.api.getRoom().state, "waiting");
	assert.equal("token" in host.api.getRoom(), false);
	// The engine's server binds its port; the room opens without a datagram.
	host.api._bindSocket(SERVER_HANDLE, 30000);
	await until(() => host.api.getRoom().state === "open", "the room to open");

	const guest = loadPage({proxyUrl});
	assert.throws(() => guest.api.joinRoom("not-a-room"));
	guest.api.joinRoom(id);
	guest.send([1, 2, 3], {address: "10.77.0.1", port: 30000});
	await until(() => host.received.length === 1, "the guest datagram");
	const arrived = host.received[0];
	assert.equal(arrived.handle, SERVER_HANDLE);
	assert.deepEqual(arrived.payload, [1, 2, 3]);
	const guestAddress = ipv4(arrived.address);
	assert.match(guestAddress, /^100\.64\./);
	await until(() => host.api.getRoom().guests === 1, "the guest count");

	host.send([4, 5], {handle: SERVER_HANDLE, address: guestAddress, port: arrived.port});
	await until(() => guest.received.length === 1, "the host reply");
	assert.deepEqual(guest.received[0].payload, [4, 5]);
	assert.equal(ipv4(guest.received[0].address), "10.77.0.1");

	// The host leaving ends the room for the guest, who does not redial it.
	host.api.leaveRoom();
	await until(() => guest.api.getRoom().state === "closed", "the guest to see the room end");
	assert.equal(guest.api.getRoom().reason, "room_closed");
	assert.equal(guest.send([9], {address: "10.77.0.1", port: 30000}), false);
});

test("a guest page with a wrong room id is told so and stops", async t => {
	const server = createProxyServer({host: "127.0.0.1", port: 0, rooms: true, log: () => {}});
	await new Promise(resolve => server.once("listening", resolve));
	t.after(() => server.close());
	const guest = loadPage({proxyUrl: `ws://127.0.0.1:${server.address().port}`});
	guest.api.joinRoom("0123456789abcdef0123456789abcdef");
	guest.send([1], {address: "10.77.0.1", port: 30000});
	await until(() => guest.api.getRoom().state === "closed", "the refusal");
	assert.equal(guest.api.getRoom().reason, "room_not_found");
	assert.match(guest.api.getRoom().error, /not open/);
	assert.equal(guest.send([1], {address: "10.77.0.1", port: 30000}), false);
});
