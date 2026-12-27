// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

// GET /contentdb/<author>/<name>/<release>: one ContentDB release as a zip.
//
// ContentDB's API can be read by any page, but its downloads redirect to a CDN
// that sends no CORS header, so a page cannot fetch them. This relay can. It is
// not an open HTTP proxy: a request names a release, never a URL; the relay
// builds the URL and follows redirects to ContentDB's own two hosts only.
// GET /contentdb/ says whether the relay is there (the launcher asks it).

import {ConnectionTracker, RateLimiter} from "./limits.mjs";
import {originAllowed} from "./policy.mjs";

/** @typedef {import("node:http").IncomingMessage} IncomingMessage */
/** @typedef {import("node:http").ServerResponse} ServerResponse */

/**
 * @typedef {object} RelayOptions
 * @property {boolean} contentdb
 * @property {string} contentdbUrl Not configurable from the environment: a test's stand-in.
 * @property {string[]} contentdbOrigins Where a download may be redirected to.
 * @property {number} contentdbMaxBytes
 * @property {number} contentdbRequestsPerMinute
 * @property {number} contentdbMaxDownloads
 * @property {number} contentdbMaxDownloadsPerIp
 * @property {number} contentdbIdleMs
 * @property {import("./policy.mjs").AllowedOrigins | null} allowedOrigins
 */

export const CONTENTDB_URL = "https://content.luanti.org";
export const CONTENTDB_ORIGINS = [CONTENTDB_URL, "https://cdn.content.luanti.org"];

const RELEASE = /^\/contentdb\/([A-Za-z0-9._-]{1,64})\/([a-z0-9_]{1,100})\/([1-9][0-9]{0,9})$/;
const MAX_REDIRECTS = 4;
// ContentDB reads a version out of a User-Agent that begins with "Luanti", and
// answers HTTP 500 when there is none.
const USER_AGENT = "ContentDB-web-relay/1.0";

class RelayError extends Error {
	/**
	 * @param {number} status
	 * @param {string} tag
	 * @param {string} message
	 */
	constructor(status, tag, message) {
		super(message);
		this.status = status;
		this.tag = tag;
	}
}

/**
 * The upstream path of a release, or null for anything else.
 * @param {string} path
 */
export function releasePath(path) {
	const match = RELEASE.exec(path);
	// "." and ".." would be path steps, not an author.
	if (!match || /^\.+$/.test(match[1]))
		return null;
	return `/packages/${match[1]}/${match[2]}/releases/${match[3]}/download/`;
}

export class ContentRelay {
	/**
	 * @param {{options: RelayOptions, metrics: import("./metrics.mjs").Metrics,
	 *   log: import("./policy.mjs").Log, fetchImpl?: typeof fetch}} context
	 */
	constructor({options, metrics, log, fetchImpl = fetch}) {
		this.options = options;
		this.metrics = metrics;
		this.log = log;
		this.fetchImpl = fetchImpl;
		// The limiter counts per unit of its clock: here, minutes.
		this.limiter = new RateLimiter({packetsPerSecond: options.contentdbRequestsPerMinute,
			bytesPerSecond: Infinity, now: () => Date.now() / 60});
		this.tracker = new ConnectionTracker({maxConnections: options.contentdbMaxDownloads,
			maxConnectionsPerIp: options.contentdbMaxDownloadsPerIp});
		metrics.gauge("luanti_proxy_contentdb_active", () => this.tracker.total);
	}

	/**
	 * @param {IncomingMessage} request
	 * @param {ServerResponse} response
	 * @param {string} path
	 * @param {string} ip
	 */
	async handle(request, response, path, ip) {
		const origin = request.headers.origin || null;
		let result = "ok";
		try {
			if (!originAllowed(this.options.allowedOrigins, origin))
				throw new RelayError(403, "origin", "This relay does not allow pages from " + (origin || "an unknown origin") + ".");
			if (request.method !== "GET")
				throw new RelayError(405, "method", "Only GET is supported.");
			if (path === "/contentdb/") {
				response.writeHead(200, {"Content-Type": "application/json", "Cache-Control": "no-store",
					"Access-Control-Allow-Origin": origin || "*", "Vary": "Origin"});
				response.end(JSON.stringify({relay: 1, maxBytes: this.options.contentdbMaxBytes}));
				return;
			}
			const upstreamPath = releasePath(path);
			if (!upstreamPath)
				throw new RelayError(400, "request", "Ask for /contentdb/<author>/<name>/<release>.");
			if (!this.limiter.consume(ip, 0))
				throw new RelayError(429, "rate_limited", "Too many downloads. Wait a minute, then try again.");
			const full = this.tracker.acquire(ip);
			if (full) {
				throw new RelayError(full === "global_limit" ? 503 : 429, full, full === "global_limit" ?
					"The relay is busy. Try again in a moment." : "Too many downloads at once from your address.");
			}
			try {
				await this.relay(response, upstreamPath, origin);
			} finally {
				this.tracker.release(ip);
			}
		} catch (error) {
			result = error instanceof RelayError ? error.tag : "upstream";
			if (response.headersSent) {
				// Cut the connection: ending the response would make a partial
				// file look like a whole one.
				response.destroy();
			} else if (!response.destroyed) {
				const status = error instanceof RelayError ? error.status : 502;
				const message = error instanceof RelayError ? error.message : "ContentDB could not be reached.";
				// Readable by every page, unlike the files: it only says why not.
				response.writeHead(status, {"Content-Type": "application/json", "Cache-Control": "no-store",
					"Access-Control-Allow-Origin": "*"});
				response.end(JSON.stringify({error: result, message}));
			}
			this.log("warn", "contentdb_refused", {ip, origin, path: path.slice(0, 200), reason: result,
				error: error.message});
		} finally {
			this.metrics.inc("luanti_proxy_contentdb_requests_total", {result});
		}
	}

	/**
	 * @param {ServerResponse} response
	 * @param {string} path
	 * @param {string | null} origin
	 */
	async relay(response, path, origin) {
		const {contentdbMaxBytes: maxBytes, contentdbIdleMs: idleMs} = this.options;
		const abort = new AbortController();
		const stop = () => abort.abort();
		response.on("close", stop);
		// Restarted by every piece passed on, so it ends a stuck ContentDB and a
		// page that stopped reading alike.
		const idle = setTimeout(() => {
			stop();
			if (response.headersSent)
				response.destroy();
		}, idleMs);
		try {
			const upstream = await this.open(path, abort.signal);
			const tooLarge = () => new RelayError(413, "too_large",
				`This package is larger than the relay's limit of ${Math.floor(maxBytes / 1048576)} MB.`);
			const declared = Number(upstream.headers.get("content-length")) || 0;
			if (declared > maxBytes) {
				stop();
				throw tooLarge();
			}
			/** @type {Record<string, string | number>} */
			const headers = {"Content-Type": "application/zip", "Cache-Control": "no-store",
				"Content-Disposition": "attachment", "X-Content-Type-Options": "nosniff",
				"Access-Control-Allow-Origin": origin || "*", "Vary": "Origin"};
			if (declared)
				headers["Content-Length"] = declared;
			response.writeHead(200, headers);
			let sent = 0;
			for await (const chunk of upstream.body) {
				sent += chunk.length;
				if (sent > maxBytes)
					throw tooLarge();
				idle.refresh();
				if (!response.write(chunk))
					await drained(response);
				this.metrics.inc("luanti_proxy_contentdb_bytes_total", null, chunk.length);
			}
			response.end();
		} finally {
			clearTimeout(idle);
			response.off("close", stop);
			stop();
		}
	}

	/**
	 * Follows ContentDB's redirects one at a time, checking each.
	 * @param {string} path
	 * @param {AbortSignal} signal
	 */
	async open(path, signal) {
		let url = new URL(path, this.options.contentdbUrl);
		for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
			const answer = await this.fetchImpl(url.href, {redirect: "manual", signal,
				headers: {"Accept-Encoding": "identity", "User-Agent": USER_AGENT}});
			if (answer.status === 200 && answer.body) {
				// What is counted and declared has to be the bytes passed on.
				if ((answer.headers.get("content-encoding") || "identity") !== "identity")
					throw new RelayError(502, "upstream", "ContentDB sent an encoded file.");
				return answer;
			}
			const location = answer.headers.get("location");
			await answer.body?.cancel();
			if (answer.status === 404)
				throw new RelayError(404, "not_found", "ContentDB has no such release.");
			if (answer.status < 300 || answer.status > 399 || !location)
				throw new RelayError(502, "upstream", "ContentDB answered with HTTP " + answer.status + ".");
			url = new URL(location, url);
			if (!this.options.contentdbOrigins.includes(url.origin) || url.username || url.password)
				throw new RelayError(502, "redirect", "ContentDB redirected to a host this relay does not use.");
		}
		throw new RelayError(502, "redirect", "ContentDB redirected too often.");
	}
}

/** @param {ServerResponse} response @returns {Promise<void>} */
function drained(response) {
	return new Promise((resolve, reject) => {
		const done = () => {
			response.off("drain", done);
			response.off("close", done);
			if (response.destroyed)
				reject(new Error("the page closed the download"));
			else
				resolve();
		};
		if (response.destroyed) {
			done();
			return;
		}
		response.on("drain", done);
		response.on("close", done);
	});
}
