// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

import crypto from "node:crypto";
import dgram from "node:dgram";
import dns from "node:dns/promises";
import http from "node:http";
import net from "node:net";
import {pathToFileURL} from "node:url";
import {WebSocket, WebSocketServer} from "ws";
import {CONTENTDB_ORIGINS, CONTENTDB_URL, ContentRelay} from "./contentdb.mjs";
import {ConnectionTracker, RateLimiter} from "./limits.mjs";
import {Metrics} from "./metrics.mjs";
import {
	ServerRegistry, TargetPolicy, isPublicIPv4, originAllowed, parseAllowedOrigins,
	parseAllowedTargets, parsePortRanges,
} from "./policy.mjs";
import {
	closeReason, decodeFrame, encodeFrame, parseHandshake, parseResolve, parseRoomCommand,
} from "./protocol.mjs";

export {isPublicIPv4, parseAllowedTargets};

/** @typedef {import("./policy.mjs").Log} Log */
/** @typedef {import("./protocol.mjs").RoomCommand} RoomCommand */

/**
 * defaultConfig(), plus what a test or embedder may inject.
 * @typedef {ReturnType<typeof defaultConfig> & {log?: Log, limiter?: RateLimiter,
 *   registry?: ServerRegistry}} ProxyOptions
 */

/**
 * What a session shares with its server.
 * @typedef {object} SessionContext
 * @property {string} ip
 * @property {RateLimiter} limiter
 * @property {TargetPolicy} policy
 * @property {Metrics} metrics
 * @property {Log} log
 * @property {(session: UDPProxySession, tag: string) => void} [onClosed]
 * @property {Map<string, Room>} [rooms]
 */

/**
 * The WebSocket server, listening on a TCP port (so address() is never the
 * string a pipe would give), with its state exposed for tests and embedders.
 * @typedef {{address(): import("node:net").AddressInfo} & WebSocketServer & {proxy: {
 *   options: ProxyOptions, sessions: Set<UDPProxySession>, rooms: Map<string, Room>,
 *   metrics: Metrics, tracker: ConnectionTracker, limiter: RateLimiter,
 *   policy: TargetPolicy, registry: ServerRegistry | null}}} ProxyServer
 */

class ProxyError extends Error {
	/**
	 * @param {string} message
	 * @param {string} tag
	 */
	constructor(message, tag) {
		super(message);
		this.tag = tag;
	}
}

// Guests of a room get 100.64.0.0/10 (shared address space) addresses, so
// the hosting server can tell them apart, ban and kick them, and none of them
// can be mistaken for its own loopback client.
const GUEST_PORT = 30000;
// A guest that does not read stops getting datagrams rather than growing the
// proxy's memory: UDP may drop, and Luanti resends what is reliable.
const ROOM_SEND_BUFFER = 4 * 1048576;

/** @param {number} index */
function guestAddress(index) {
	return "100.64." + ((index >> 8) & 255) + "." + (index & 255);
}

// One hosting tab and its guests. The proxy splices datagrams between them
// without parsing Luanti's protocol.
export class Room {
	/**
	 * @param {string} id
	 * @param {string} token
	 * @param {UDPProxySession} host
	 * @param {number} maxGuests
	 */
	constructor(id, token, host, maxGuests) {
		this.id = id;
		this.token = token;
		this.host = host;
		this.maxGuests = maxGuests;
		/** @type {Map<string, UDPProxySession>} "address:port" -> guest */
		this.guests = new Map();
		this.nextGuest = 0;
	}

	/** @param {UDPProxySession} session */
	addGuest(session) {
		if (this.guests.size >= this.maxGuests)
			return null;
		/** @type {string} */
		let key;
		do {
			this.nextGuest = this.nextGuest % 65534 + 1;
			key = guestAddress(this.nextGuest) + ":" + GUEST_PORT;
		} while (this.guests.has(key));
		this.guests.set(key, session);
		this.announce();
		return {address: guestAddress(this.nextGuest), port: GUEST_PORT, key};
	}

	/** @param {string} key */
	removeGuest(key) {
		if (this.guests.delete(key))
			this.announce();
	}

	announce() {
		this.host.sendText("GUESTS " + this.guests.size);
	}
}

export function defaultConfig(env = process.env) {
	/**
	 * @param {string} name
	 * @param {number} fallback
	 * @param {number} minimum
	 * @param {number} maximum
	 */
	const number = (name, fallback, minimum, maximum) => {
		const value = Number(env[name] || fallback);
		if (!Number.isInteger(value) || value < minimum || value > maximum)
			throw new Error(name + " is invalid");
		return value;
	};
	return {
		host: env.LUANTI_PROXY_HOST || "127.0.0.1",
		// Rooms default to on only for a loopback proxy: a public one serves
		// them behind TLS (wss://), which its operator turns on knowingly.
		rooms: env.LUANTI_PROXY_ROOMS === undefined || env.LUANTI_PROXY_ROOMS === "" ?
			isLoopbackHost(env.LUANTI_PROXY_HOST || "127.0.0.1") : env.LUANTI_PROXY_ROOMS === "1",
		maxRoomGuests: number("LUANTI_PROXY_MAX_ROOM_GUESTS", 8, 1, 64),
		port: number("LUANTI_PROXY_PORT", 8080, 0, 65535),
		allowPublic: env.LUANTI_PROXY_ALLOW_PUBLIC === "1",
		allowedTargets: parseAllowedTargets(env.LUANTI_PROXY_ALLOWED_TARGETS || "127.0.0.1:30000"),
		allowedPorts: parsePortRanges(env.LUANTI_PROXY_ALLOWED_PORTS || "30000-30010"),
		allowedOrigins: parseAllowedOrigins(env.LUANTI_PROXY_ALLOWED_ORIGINS || ""),
		serverListUrl: env.LUANTI_PROXY_SERVER_LIST_URL || "",
		serverListRefreshMs: number("LUANTI_PROXY_SERVER_LIST_REFRESH_SECONDS", 600, 10, 86400) * 1000,
		// The client acknowledges every reliable packet it receives, so joining a
		// server sends about as many datagrams per second as the server's media
		// and map download delivers: a small devtest join peaks near 600/s and a
		// media-heavy server needs several times that. Exceeding the budget closes
		// the session (it cannot resume: a new WebSocket is a new UDP port).
		maxPacketsPerSecond: number("LUANTI_PROXY_MAX_PACKETS_PER_SECOND", 2048, 1, 100000),
		maxBytesPerSecond: number("LUANTI_PROXY_MAX_BYTES_PER_SECOND", 1048576, 1024, 100000000),
		maxConnections: number("LUANTI_PROXY_MAX_CONNECTIONS", 256, 1, 100000),
		maxConnectionsPerIp: number("LUANTI_PROXY_MAX_CONNECTIONS_PER_IP", 8, 1, 10000),
		maxTargetsPerSession: number("LUANTI_PROXY_MAX_TARGETS_PER_SESSION", 64, 1, 4096),
		maxMappingsPerSession: number("LUANTI_PROXY_MAX_MAPPINGS_PER_SESSION", 256, 1, 65536),
		idleTimeoutMs: number("LUANTI_PROXY_IDLE_TIMEOUT_SECONDS", 120, 1, 86400) * 1000,
		handshakeTimeoutMs: number("LUANTI_PROXY_HANDSHAKE_TIMEOUT_SECONDS", 10, 1, 600) * 1000,
		// The ContentDB relay (contentdb.mjs) is off until its operator asks for it.
		contentdb: env.LUANTI_PROXY_CONTENTDB === "1",
		contentdbUrl: CONTENTDB_URL,
		contentdbOrigins: CONTENTDB_ORIGINS,
		contentdbMaxBytes: number("LUANTI_PROXY_CONTENTDB_MAX_BYTES", 134217728, 1024, 1073741824),
		contentdbRequestsPerMinute: number("LUANTI_PROXY_CONTENTDB_REQUESTS_PER_MINUTE", 60, 1, 10000),
		contentdbMaxDownloads: number("LUANTI_PROXY_CONTENTDB_MAX_DOWNLOADS", 16, 1, 1000),
		contentdbMaxDownloadsPerIp: number("LUANTI_PROXY_CONTENTDB_MAX_DOWNLOADS_PER_IP", 3, 1, 100),
		contentdbIdleMs: 30000,
		sweepIntervalMs: 5000,
		trustProxy: env.LUANTI_PROXY_TRUST_PROXY === "1",
		metricsToken: env.LUANTI_PROXY_METRICS_TOKEN || "",
	};
}

/** @param {string} host */
function isLoopbackHost(host) {
	return host === "localhost" || host === "::1" || /^127\./.test(host);
}

/** @type {Log} */
function defaultLog(level, event, fields) {
	console.log(JSON.stringify({ts: new Date().toISOString(), level, event, ...fields}));
}

// The peer address, or with LUANTI_PROXY_TRUST_PROXY=1 (a reverse proxy that
// overwrites X-Forwarded-For, such as the bundled Caddy) its last entry.
/**
 * @param {http.IncomingMessage} request
 * @param {boolean} trustProxy
 */
export function clientAddress(request, trustProxy) {
	let address = request.socket.remoteAddress || "unknown";
	if (trustProxy) {
		const forwarded = String(request.headers["x-forwarded-for"] || "")
			.split(",").map(part => part.trim()).filter(Boolean);
		if (forwarded.length && net.isIP(forwarded[forwarded.length - 1]))
			address = forwarded[forwarded.length - 1];
	}
	return address.replace(/^::ffff:/, "");
}

export class UDPProxySession {
	/**
	 * @param {WebSocket} websocket
	 * @param {ProxyOptions} options
	 * @param {SessionContext} context
	 */
	constructor(websocket, options, context) {
		this.websocket = websocket;
		this.options = options;
		this.ip = context.ip;
		this.limiter = context.limiter;
		this.policy = context.policy;
		this.metrics = context.metrics;
		this.log = context.log;
		this.onClosed = context.onClosed || (() => {});
		this.rooms = context.rooms || new Map();
		// Set by HOST or JOIN: the room, this end's role, and for a guest its
		// virtual address and the address its engine sends to (replies wear it).
		/** @type {Room | null} */
		this.room = null;
		/** @type {"host" | "guest" | null} */
		this.role = null;
		/** @type {{address: string, port: number, key: string} | null} */
		this.guest = null;
		/** @type {{address: string, port: number} | null} */
		this.replyAs = null;
		/** @type {"encapsulated" | "legacy" | null} */
		this.mode = null;
		/** @type {{address: string, port: number} | null} */
		this.legacyTarget = null;
		/** @type {Map<string, string>} virtual address -> resolved address */
		this.mappings = new Map();
		// Insertion-ordered and capped: the oldest target is forgotten first.
		/** @type {Map<string, boolean>} */
		this.permittedResponses = new Map();
		/** @type {string | null} */
		this.endReason = null;
		this.closed = false;
		this.createdAt = Date.now();
		this.lastActivity = this.createdAt;
		this.pendingMessages = Promise.resolve();
		/** @type {dgram.Socket | null} */
		this.udp = dgram.createSocket("udp4");
		this.udp.on("message", (message, remote) => this.onUDPMessage(message, remote));
		this.udp.on("error", error => this.close(1011, "UDP socket error: " + error.message, "udp_error"));
		this.udp.bind();
	}

	/**
	 * @param {Buffer} data
	 * @param {boolean} isBinary
	 */
	receive(data, isBinary) {
		// WebSocket events are ordered, but DNS resolution is asynchronous. Keep
		// RESOLVE and the following binary datagram in that same order.
		this.pendingMessages = this.pendingMessages.then(() =>
			this.onMessage(data, isBinary));
		return this.pendingMessages;
	}

	/**
	 * @param {Buffer} data
	 * @param {boolean} isBinary
	 */
	async onMessage(data, isBinary) {
		if (this.closed)
			return;
		try {
			if (!this.mode) {
				if (isBinary)
					throw new ProxyError("binary data before handshake", "protocol");
				const handshake = parseHandshake(data.toString());
				this.mode = handshake.mode;
				if (handshake.mode === "legacy")
					this.legacyTarget = this.authorize(handshake.address, handshake.port);
				this.sendText(handshake.mode === "encapsulated" ? "PROXY OK 1" : "PROXY OK");
				return;
			}

			if (!isBinary) {
				const text = data.toString();
				if (text.startsWith("RESOLVE ")) {
					if (this.room)
						throw new ProxyError("RESOLVE is unavailable in a room", "protocol");
					if (this.mode !== "encapsulated")
						throw new ProxyError("RESOLVE is unavailable in legacy mode", "protocol");
					const request = parseResolve(text);
					if (!this.mappings.has(request.virtualAddress) &&
							this.mappings.size >= this.options.maxMappingsPerSession)
						throw new ProxyError("too many RESOLVE mappings", "protocol");
					this.consumeRate(0);
					const answer = await dns.lookup(request.hostname, {family: 4});
					this.mappings.set(request.virtualAddress, answer.address);
					return;
				}
				if (text.startsWith("HOST ") || text.startsWith("JOIN ")) {
					this.enterRoom(parseRoomCommand(text));
					return;
				}
				const ping = /^PING (\d+) (\d+(?:\.\d+)?)$/.exec(text);
				if (ping) {
					// A room member's keepalive: a host with no guests yet is
					// not idle, it is waiting for them.
					if (this.room)
						this.lastActivity = Date.now();
					this.sendText("PONG " + ping[1] + " " + ping[2]);
					return;
				}
				throw new ProxyError("unsupported control message", "protocol");
			}

			if (this.mode === "legacy") {
				await this.forward(this.legacyTarget.address, this.legacyTarget.port, data);
				return;
			}
			const frame = decodeFrame(data);
			if (this.room) {
				this.relay(frame);
				return;
			}
			const mapped = this.mappings.get(frame.address) || frame.address;
			const target = this.authorize(mapped, frame.port);
			await this.forward(target.address, target.port, frame.payload);
		} catch (error) {
			this.close(1008, error.message, error.tag || "protocol");
		}
	}

	/** @param {RoomCommand} command */
	enterRoom(command) {
		if (this.mode !== "encapsulated")
			throw new ProxyError("rooms need protocol version 1", "protocol");
		if (this.room || this.permittedResponses.size || this.mappings.size)
			throw new ProxyError("this connection is already in use", "protocol");
		if (!this.options.rooms)
			throw new ProxyError("this proxy does not offer rooms", "rooms_disabled");
		let room = this.rooms.get(command.room);
		if (command.role === "host") {
			if (room)
				throw new ProxyError("that room is already hosted", "room_taken");
			room = new Room(command.room, command.token, this, this.options.maxRoomGuests);
			this.rooms.set(room.id, room);
			this.room = room;
			this.role = "host";
		} else {
			// The same answer for a wrong id and an ended room: neither tells a
			// guesser anything.
			if (!room || room.host.closed)
				throw new ProxyError("no such room", "room_not_found");
			const guest = room.addGuest(this);
			if (!guest)
				throw new ProxyError("the room is full", "room_full");
			this.room = room;
			this.role = "guest";
			this.guest = guest;
		}
		// A room member never sends UDP: its datagrams stay inside the proxy.
		this.closeUdp();
		this.lastActivity = Date.now();
		this.sendText("ROOM OK " + this.role);
		if (this.role === "host")
			room.announce();
		this.log("info", "room_" + (this.role === "host" ? "opened" : "joined"), {
			ip: this.ip, guests: room.guests.size});
	}

	/** @param {ReturnType<typeof decodeFrame>} frame */
	relay(frame) {
		this.lastActivity = Date.now();
		if (this.role === "guest") {
			this.consumeRate(frame.payload.length);
			this.replyAs = {address: frame.address, port: frame.port};
			this.room.host.deliver(encodeFrame(this.guest.address, this.guest.port, frame.payload));
			return;
		}
		// The hosting server answers a guest by its virtual address. A guest
		// that already left is a stale datagram, dropped as UDP would.
		const guest = this.room.guests.get(frame.address + ":" + frame.port);
		if (!guest || !guest.replyAs)
			return;
		guest.lastActivity = this.lastActivity;
		guest.deliver(encodeFrame(guest.replyAs.address, guest.replyAs.port, frame.payload));
	}

	/** @param {Buffer} frame */
	deliver(frame) {
		const websocket = this.websocket;
		if (!websocket || websocket.readyState !== WebSocket.OPEN ||
				websocket.bufferedAmount > ROOM_SEND_BUFFER)
			return;
		this.metrics.inc("luanti_proxy_room_datagrams_total");
		this.metrics.inc("luanti_proxy_room_bytes_total", null, frame.length - 12);
		websocket.send(frame, {binary: true});
	}

	leaveRoom() {
		const room = this.room;
		if (!room)
			return;
		this.room = null;
		if (this.role === "guest") {
			room.removeGuest(this.guest.key);
			return;
		}
		if (this.rooms.get(room.id) === room)
			this.rooms.delete(room.id);
		for (const guest of [...room.guests.values()])
			guest.close(1001, "the host left", "room_closed");
		room.guests.clear();
	}

	closeUdp() {
		if (this.udp) {
			try {
				this.udp.close();
			} catch (_) {
			}
			this.udp = null;
		}
	}

	/**
	 * @param {string} address
	 * @param {number} port
	 */
	authorize(address, port) {
		const denied = this.policy.check(address, port);
		if (denied) {
			this.metrics.inc("luanti_proxy_targets_denied_total");
			throw new ProxyError(denied, "target_denied");
		}
		return {address, port};
	}

	/**
	 * @param {string} address
	 * @param {number} port
	 * @param {Buffer} payload
	 */
	async forward(address, port, payload) {
		const bytes = Buffer.from(payload);
		this.consumeRate(bytes.length);
		const key = address + ":" + port;
		this.permittedResponses.delete(key);
		this.permittedResponses.set(key, true);
		if (this.permittedResponses.size > this.options.maxTargetsPerSession)
			this.permittedResponses.delete(this.permittedResponses.keys().next().value);
		this.lastActivity = Date.now();
		await /** @type {Promise<void>} */ (new Promise((resolve, reject) => {
			if (!this.udp)
				return resolve();
			this.udp.send(bytes, port, address, error => error ? reject(error) : resolve());
		}));
		this.metrics.inc("luanti_proxy_datagrams_forwarded_total");
		this.metrics.inc("luanti_proxy_bytes_forwarded_total", null, bytes.length);
	}

	/**
	 * @param {Buffer} message
	 * @param {dgram.RemoteInfo} remote
	 */
	onUDPMessage(message, remote) {
		if (!this.permittedResponses.has(remote.address + ":" + remote.port))
			return;
		if (!this.websocket || this.websocket.readyState !== WebSocket.OPEN)
			return;
		this.lastActivity = Date.now();
		this.metrics.inc("luanti_proxy_datagrams_received_total");
		this.metrics.inc("luanti_proxy_bytes_received_total", null, message.length);
		if (this.mode === "legacy")
			this.websocket.send(message, {binary: true});
		else
			this.websocket.send(encodeFrame(remote.address, remote.port, message), {binary: true});
	}

	// One bucket per source address, shared by all of its connections.
	/** @param {number} bytes */
	consumeRate(bytes) {
		if (!this.limiter.consume(this.ip, bytes)) {
			this.metrics.inc("luanti_proxy_rate_limited_total");
			throw new ProxyError("UDP rate limit exceeded", "rate_limited");
		}
	}

	/** @param {string} text */
	sendText(text) {
		if (this.websocket && this.websocket.readyState === WebSocket.OPEN)
			this.websocket.send(text, {binary: false});
	}

	close(code = 1000, reason = "", tag = "closed") {
		if (this.closed)
			return;
		this.closed = true;
		this.endReason = tag;
		this.closeUdp();
		this.leaveRoom();
		if (this.websocket && this.websocket.readyState < WebSocket.CLOSING)
			this.websocket.close(code, closeReason(tag, String(reason)));
		this.websocket = null;
		this.onClosed(this, tag);
	}
}

/**
 * @param {Partial<ProxyOptions>} [userOptions]
 * @returns {ProxyServer}
 */
export function createProxyServer(userOptions = {}) {
	/** @type {ProxyOptions} */
	const options = {...defaultConfig(), ...userOptions};
	if (!isLoopbackHost(options.host) && !options.allowedOrigins)
		throw new Error("LUANTI_PROXY_ALLOWED_ORIGINS must be set (use * to allow every origin) " +
			"when listening on a non-loopback address");

	const log = options.log || defaultLog;
	const metrics = new Metrics();
	const tracker = new ConnectionTracker(options);
	const limiter = options.limiter || new RateLimiter({
		packetsPerSecond: options.maxPacketsPerSecond, bytesPerSecond: options.maxBytesPerSecond});
	const registry = options.registry || (options.serverListUrl ? new ServerRegistry({
		url: options.serverListUrl, refreshMs: options.serverListRefreshMs, log}) : null);
	const policy = new TargetPolicy({
		allowedTargets: options.allowedTargets, allowPublic: options.allowPublic,
		allowedPorts: options.allowedPorts, registry});
	/** @type {Set<UDPProxySession>} */
	const sessions = new Set();
	/** @type {Map<string, Room>} */
	const rooms = new Map();

	metrics.gauge("luanti_proxy_connections_active", () => tracker.total);
	metrics.gauge("luanti_proxy_rooms_active", () => rooms.size);
	if (registry)
		metrics.gauge("luanti_proxy_registry_targets", () => registry.size);

	const content = options.contentdb ? new ContentRelay({options, metrics, log}) : null;

	const httpServer = http.createServer((request, response) => {
		const path = (request.url || "").split("?")[0];
		/**
		 * @param {number} status
		 * @param {string} type
		 * @param {string} body
		 */
		const reply = (status, type, body) => {
			response.writeHead(status, {"Content-Type": type, "Cache-Control": "no-store"});
			response.end(body);
		};
		if (request.method === "GET" && path === "/healthz") {
			reply(200, "application/json", JSON.stringify({
				status: "ok", connections: tracker.total,
				registry: registry ? {loaded: registry.loaded, targets: registry.size} : undefined}));
		} else if (request.method === "GET" && path === "/metrics") {
			if (!metricsAuthorized(request, options))
				reply(options.metricsToken ? 401 : 404, "text/plain", "not available\n");
			else
				reply(200, "text/plain; version=0.0.4", metrics.render());
		} else if (content && path.startsWith("/contentdb/")) {
			content.handle(request, response, path, clientAddress(request, options.trustProxy));
		} else {
			reply(404, "text/plain", "Luanti WebSocket UDP proxy\n");
		}
	});

	// Refusals complete the upgrade and then close with a tagged reason. Failing
	// the upgrade with an HTTP 403/429/503 would be invisible to a page: the
	// browser reports only close code 1006 and hides the status and body, so the
	// player could not be told whether the proxy is down, full or refusing them.
	// The refused socket gets no session, no UDP socket and no message handler.
	const server = Object.assign(new WebSocketServer({
		server: httpServer, maxPayload: 65519, perMessageDeflate: false,
	}), {proxy: {options, sessions, rooms, metrics, tracker, limiter, policy, registry}});

	/**
	 * @param {WebSocket} websocket
	 * @param {string} ip
	 * @param {string | null} origin
	 * @param {string} tag
	 * @param {number} code
	 * @param {string} message
	 */
	const refuse = (websocket, ip, origin, tag, code, message) => {
		metrics.inc("luanti_proxy_connections_rejected_total", {reason: tag});
		log("warn", "connection_rejected", {reason: tag, ip, origin});
		websocket.on("error", () => {});
		websocket.close(code, closeReason(tag, message));
		// A client that never answers the close frame must not hold the socket.
		setTimeout(() => websocket.terminate(), 2000).unref();
	};

	server.on("connection", (websocket, request) => {
		const ip = clientAddress(request, options.trustProxy);
		const origin = request.headers.origin || null;
		if (!originAllowed(options.allowedOrigins, origin))
			return refuse(websocket, ip, origin, "origin", 1008, "Origin not allowed");
		const full = tracker.acquire(ip);
		if (full) {
			return refuse(websocket, ip, origin, full, 1013, full === "global_limit" ?
				"Proxy is full" : "Too many connections from your address");
		}
		metrics.inc("luanti_proxy_connections_total");
		const session = new UDPProxySession(websocket, options, {
			ip, limiter, policy, metrics, log, rooms,
			onClosed: (closed, tag) => {
				tracker.release(ip);
				sessions.delete(closed);
				metrics.inc("luanti_proxy_sessions_closed_total", {reason: tag});
				log("info", "session_closed", {ip, reason: tag, mode: closed.mode, role: closed.role || undefined,
					seconds: Math.round((Date.now() - closed.createdAt) / 1000)});
			},
		});
		sessions.add(session);
		log("info", "session_opened", {ip, origin});
		// The default binaryType, "nodebuffer", delivers every message as a Buffer.
		websocket.on("message", (/** @type {Buffer} */ data, isBinary) => session.receive(data, isBinary));
		websocket.on("error", () => session.close(1011, "", "socket_error"));
		websocket.on("close", () => session.close(1000, "", "client_closed"));
	});

	const sweeper = setInterval(() => {
		const now = Date.now();
		for (const session of sessions) {
			if (!session.mode && now - session.createdAt > options.handshakeTimeoutMs)
				session.close(1008, "handshake timeout", "handshake_timeout");
			else if (now - session.lastActivity > options.idleTimeoutMs)
				session.close(1001, "idle timeout", "idle");
		}
	}, options.sweepIntervalMs);
	sweeper.unref();

	if (registry)
		registry.start();

	const closeServer = server.close.bind(server);
	server.close = /** @param {(error?: Error) => void} [callback] */ callback => {
		clearInterval(sweeper);
		if (registry)
			registry.stop();
		for (const session of [...sessions])
			session.close(1001, "server shutting down", "shutdown");
		closeServer(() => {});
		httpServer.close(callback);
		httpServer.closeAllConnections();
		return server;
	};
	httpServer.listen(options.port, options.host);
	return /** @type {ProxyServer} */ (server);
}

/**
 * @param {http.IncomingMessage} request
 * @param {ProxyOptions} options
 */
function metricsAuthorized(request, options) {
	const header = String(request.headers.authorization || "");
	if (options.metricsToken) {
		const expected = Buffer.from("Bearer " + options.metricsToken);
		const given = Buffer.from(header);
		return given.length === expected.length && crypto.timingSafeEqual(given, expected);
	}
	// Without a token, only a direct local request (not via a reverse proxy).
	return isLoopbackHost((request.socket.remoteAddress || "").replace(/^::ffff:/, "")) &&
		!request.headers["x-forwarded-for"];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const server = createProxyServer();
	const {options} = server.proxy;
	server.on("listening", () => {
		const address = server.address();
		defaultLog("info", "listening", {
			// A string only for a server on a pipe, which this one never is.
			...(typeof address === "string" ? {address} : {address: address.address, port: address.port}),
			publicTargets: options.allowPublic,
			allowedPorts: options.allowPublic && !options.serverListUrl ? options.allowedPorts : undefined,
			serverList: options.serverListUrl || undefined,
			origins: !options.allowedOrigins ? "loopback only" :
				options.allowedOrigins.any ? "any" : "restricted",
			maxConnections: options.maxConnections,
			maxConnectionsPerIp: options.maxConnectionsPerIp,
			contentdb: options.contentdb,
			rooms: options.rooms ? {maxGuests: options.maxRoomGuests} : false,
		});
	});
	for (const signal of ["SIGINT", "SIGTERM"]) {
		process.once(signal, () => {
			defaultLog("info", "shutdown", {signal});
			server.close(() => process.exit(0));
		});
	}
}
