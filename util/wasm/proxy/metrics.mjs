// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

/** @type {Record<string, [type: "counter" | "gauge", help: string]>} */
const HELP = {
	luanti_proxy_connections_total: ["counter", "WebSocket connections accepted."],
	luanti_proxy_connections_rejected_total: ["counter", "WebSocket connections refused, by reason."],
	luanti_proxy_sessions_closed_total: ["counter", "Sessions ended, by reason."],
	luanti_proxy_datagrams_forwarded_total: ["counter", "Datagrams sent from browsers to UDP targets."],
	luanti_proxy_bytes_forwarded_total: ["counter", "Bytes sent from browsers to UDP targets."],
	luanti_proxy_datagrams_received_total: ["counter", "Datagrams relayed from UDP targets to browsers."],
	luanti_proxy_bytes_received_total: ["counter", "Bytes relayed from UDP targets to browsers."],
	luanti_proxy_rate_limited_total: ["counter", "Datagrams refused by the per-address rate limit."],
	luanti_proxy_targets_denied_total: ["counter", "Datagrams or handshakes refused by the target policy."],
	luanti_proxy_connections_active: ["gauge", "Currently open WebSocket connections."],
	luanti_proxy_room_datagrams_total: ["counter", "Datagrams spliced between room hosts and guests."],
	luanti_proxy_room_bytes_total: ["counter", "Bytes spliced between room hosts and guests."],
	luanti_proxy_rooms_active: ["gauge", "Rooms with a connected host."],
	luanti_proxy_contentdb_requests_total: ["counter", "Requests to the ContentDB relay, by result."],
	luanti_proxy_contentdb_bytes_total: ["counter", "Bytes of packages relayed from ContentDB."],
	luanti_proxy_contentdb_active: ["gauge", "ContentDB downloads in progress."],
	luanti_proxy_registry_targets: ["gauge", "Endpoints currently allowed by the server-list registry."],
};

/** @param {unknown} value */
function escapeLabel(value) {
	return String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
}

export class Metrics {
	constructor() {
		/** @type {Map<string, number>} "name|labels" -> count */
		this.values = new Map();
		/** @type {Map<string, () => number>} */
		this.gauges = new Map();
	}

	/**
	 * @param {string} name
	 * @param {Record<string, unknown> | null} [labels]
	 * @param {number} [amount]
	 */
	inc(name, labels = null, amount = 1) {
		const key = name + (labels ? "|" + Object.entries(labels).map(
			([k, v]) => `${k}="${escapeLabel(v)}"`).join(",") : "");
		this.values.set(key, (this.values.get(key) || 0) + amount);
	}

	// Gauges are read when rendered.
	/**
	 * @param {string} name
	 * @param {() => number} read
	 */
	gauge(name, read) {
		this.gauges.set(name, read);
	}

	render() {
		/** @type {string[]} */
		const lines = [];
		/** @type {Set<string>} */
		const seen = new Set();
		/**
		 * @param {string} name
		 * @param {string | undefined} labelText
		 * @param {number} value
		 */
		const emit = (name, labelText, value) => {
			if (!seen.has(name)) {
				seen.add(name);
				const [type, help] = HELP[name] || ["untyped", name];
				lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`);
			}
			lines.push(`${name}${labelText ? "{" + labelText + "}" : ""} ${value}`);
		};
		// Counters that were never touched still appear, so rate() has a series.
		for (const [name, [type]] of Object.entries(HELP)) {
			if (type === "counter" && ![...this.values.keys()].some(k => k.split("|")[0] === name))
				emit(name, "", 0);
		}
		for (const [key, value] of this.values) {
			const [name, labelText] = key.split("|");
			emit(name, labelText, value);
		}
		for (const [name, read] of this.gauges)
			emit(name, "", read());
		return lines.join("\n") + "\n";
	}
}
