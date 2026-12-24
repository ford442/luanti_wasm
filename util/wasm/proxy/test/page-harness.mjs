// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

// Loads client/web/network.js the way the page does, with a clock the test
// moves and a WebSocket that is either the real `ws` client (with an Origin
// header, so a refused upgrade looks like it does in a browser) or a scripted
// stand-in. Shared by the probe and telemetry tests.

/// <reference path="../../../../client/web/emscripten-module.d.ts" />

import {readFile} from "node:fs/promises";
import vm from "node:vm";
import {WebSocket as NodeWebSocket} from "ws";

const source = await readFile(new URL("../../../../client/web/network.js", import.meta.url), "utf8");

// A WebSocket the test drives by hand: nothing is dialled.
export class ScriptedWebSocket {
	/** @type {ScriptedWebSocket[]} */
	static instances = [];

	/** @param {string} url */
	constructor(url) {
		this.url = url;
		/** @type {Array<string | ArrayBuffer>} */
		this.sent = [];
		// Assigned by network.js, called by the test.
		/** @type {() => void} */
		this.onopen = null;
		/** @type {(event: {data: unknown}) => void} */
		this.onmessage = null;
		/** @type {(event: {code: number, reason: string}) => void} */
		this.onclose = null;
		ScriptedWebSocket.instances.push(this);
	}

	/** @param {string | ArrayBuffer} value */
	send(value) {
		this.sent.push(value);
	}

	close() {
		this.closed = true;
	}
}

/**
 * @param {object} options
 * @param {string} [options.proxyUrl] the configured proxy (Module.luantiProxyUrl)
 * @param {string} [options.pageOrigin] sent as the Origin of every real WebSocket
 * @param {string} [options.protocol] the page's scheme, "http:" or "https:"
 * @param {boolean} [options.scripted] use ScriptedWebSocket instead of dialling
 */
export function loadPage({proxyUrl = "", pageOrigin = "http://page.test", protocol = "http:",
		scripted = false} = {}) {
	ScriptedWebSocket.instances = [];
	const heap = new Uint8Array(4096);
	const clock = {now: 0};
	/** @type {LuantiNetworkState[]} */
	const statuses = [];
	/** @type {Array<{handle: number, payload: number[], address: number, port: number}>} */
	const received = [];
	/** @type {Set<number>} */
	const created = new Set();
	/** @type {LuantiNetworkRoom[]} */
	const rooms = [];
	class PageWebSocket extends NodeWebSocket {
		/** @param {string} url */
		constructor(url) {
			super(url, {origin: pageOrigin});
			// A browser reports failures as events; `ws` would throw instead.
			/** @type {any} */ (this).on("error", () => {});
		}
	}
	/** A page with nothing focused and no elements.
	 * @type {{activeElement: Element | null, getElementById: (id: string) => Element | null,
	 *   readyState: string}} */
	const document = {activeElement: null, getElementById: () => null, readyState: "complete"};
	/** @type {Pick<Storage, "getItem" | "removeItem" | "setItem">} nothing stored */
	const localStorage = {getItem: () => null, removeItem: () => {}, setItem: () => {}};
	const context = {
		ArrayBuffer, DataView, Map, URL, URLSearchParams, Uint8Array, console,
		CustomEvent: class {
			/**
			 * @param {string} type
			 * @param {{detail: unknown}} options
			 */
			constructor(type, options) {
				this.type = type;
				this.detail = options.detail;
			}
		},
		HEAPU8: heap,
		Module: {
			"luantiProxyUrl": proxyUrl,
			"luantiLauncher": {
				"reportProxyStatus": (/** @type {LuantiNetworkState} */ detail) => statuses.push(detail)},
			/**
			 * @param {number} handle
			 * @param {number} pointer
			 * @param {number} length
			 * @param {number} address
			 * @param {number} port
			 */
			"_luanti_websocket_proxy_receive": (handle, pointer, length, address, port) =>
				received.push({handle, payload: [...heap.subarray(pointer, pointer + length)],
					address: address >>> 0, port}),
			/** @type {LuantiNetwork} set by network.js */
			"luantiNetwork": undefined,
		},
		WebSocket: scripted ? ScriptedWebSocket : PageWebSocket,
		document,
		location: {href: pageOrigin + "/", origin: pageOrigin, protocol, search: ""},
		localStorage,
		performance: {now: () => clock.now},
		// The retry delays are measured with Date.now(); the test moves them too.
		Date: {now: () => clock.now},
		setInterval: () => 1,
		setTimeout, clearTimeout,
		crypto: globalThis.crypto,
		window: {
			/** @param {{type: string, detail: LuantiNetworkRoom}} event */
			dispatchEvent: event => event.type === "luanti:room" && rooms.push(event.detail),
			setTimeout},
		_malloc: () => 1024,
		_free: () => {},
	};
	vm.runInNewContext(source, context, {filename: "network.js"});
	const api = context.Module["luantiNetwork"];
	return {
		api, heap, clock, statuses, received, rooms,
		/**
		 * Queue one datagram from the engine, as socket.cpp does.
		 * @param {number[]} bytes
		 */
		send(bytes, {handle = 1, address = "127.0.0.1", port = 30000} = {}) {
			if (!created.has(handle)) {
				created.add(handle);
				api["_createSocket"](handle, 20000 + handle);
			}
			heap.set(bytes, 16);
			return api["_send"](handle, 16, bytes.length, address, port);
		},
		/**
		 * The link as a server would find it: handshake done.
		 * @param {ScriptedWebSocket} socket
		 */
		ready(socket) {
			socket.onopen();
			socket.onmessage({data: "PROXY OK 1"});
		},
		/**
		 * One datagram from the proxy.
		 * @param {ScriptedWebSocket} socket
		 */
		deliver(socket, payload = [1, 2, 3], address = "127.0.0.1", port = 30000) {
			socket.onmessage({data: api["_test"]["encapsulate"](address, port, new Uint8Array(payload))});
		},
	};
}

// A Luanti datagram the way the engine writes it: protocol id, peer id,
// channel, packet type, then (for an ORIGINAL packet) the big-endian command.
/** @param {number} command */
export function luantiDatagram(command, {type = 1, padding = 24} = {}) {
	return [0x4f, 0x45, 0x74, 0x03, 0, 2, 0, type, command >> 8, command & 255,
		...new Array(padding).fill(0)];
}

export const TOSERVER_PLAYERPOS = 0x23;
export const TOSERVER_INIT = 0x02;
