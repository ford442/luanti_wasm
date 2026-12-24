// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

// Module.luantiPerf: frame statistics recorded by the engine.
// This file is included with --pre-js.
//
// The application worker appends one record per game frame to a ring in
// shared memory (src/porting_emscripten.cpp, PerfRing). This reads that ring
// directly, so neither recording nor reading costs a thread hop. Records are
// only written in-game (Game::drawScene), not in the main menu.
//
//   Module.luantiPerf.available()        -> true once the engine is linked in
//   Module.luantiPerf.cursor()           -> frames recorded so far
//   Module.luantiPerf.samples(since)     -> per-frame records from `since`
//   Module.luantiPerf.summary(opts)      -> percentiles over a window
//
// summary() takes {seconds: n} (the last n seconds of frames, default 5) or
// {since: cursor} (every frame after a cursor() taken earlier).

(function() {
	"use strict";
	if (typeof window === "undefined" || typeof Module === "undefined")
		return;

	var RING_VERSION = 3;
	// Words per frame record; the engine's PerfFrame has to be exactly this.
	var FRAME_WORDS = 11;
	// EmscriptenStallKind in src/porting_emscripten.h.
	var STALL_KINDS = ["none", "luaCallbacks", "schematicPlace"];
	// Header words: version, capacity, words per frame, written.
	var HEADER_WORDS = 4;

	// The exports exist as soon as the module is instantiated, but calling
	// one before the runtime is initialized aborts an ASSERTIONS build
	// (EmscriptenProfile, EmscriptenDebug). postRun runs right after
	// onRuntimeInitialized, with or without callMain.
	var runtimeReady = false;
	var postRun = Module["postRun"];
	if (!Array.isArray(postRun))
		postRun = postRun ? [postRun] : [];
	postRun.push(function() { runtimeReady = true; });
	Module["postRun"] = postRun;

	/**
	 * @typedef {Object} PerfRing
	 * @property {Uint32Array} u32
	 * @property {Float32Array} f32
	 * @property {number} frames Word index of the first record.
	 * @property {number} capacity
	 * @property {number} stride Words per record.
	 * @property {number} written Records written so far.
	 */

	/** @returns {PerfRing | null} */
	function ring() {
		var heap = Module["HEAPU8"];
		var locate = Module["_luanti_perf_ring"];
		if (!runtimeReady || !heap || typeof locate !== "function")
			return null;
		var base = locate() >>> 0;
		if (!base || base % 4)
			return null;
		var u32 = new Uint32Array(heap.buffer);
		var word = base >>> 2;
		if (u32[word] !== RING_VERSION || u32[word + 2] !== FRAME_WORDS)
			return null;
		return {
			u32: u32,
			f32: new Float32Array(heap.buffer),
			frames: word + HEADER_WORDS,
			capacity: u32[word + 1],
			stride: u32[word + 2],
			written: Atomics.load(u32, word + 3)
		};
	}

	/**
	 * @param {PerfRing} r
	 * @param {number} [since]
	 */
	function read(r, since) {
		var first = Math.max(Number(since) | 0, r.written - r.capacity + 1, 0);
		/** @type {Array<Record<string, number>>} */
		var out = [];
		for (var n = first; n < r.written; n++) {
			var at = r.frames + (n % r.capacity) * r.stride;
			out.push({
				"frameMs": r.f32[at],
				"drawMs": r.f32[at + 1],
				"swapMs": r.f32[at + 2],
				"drawcalls": r.u32[at + 3],
				"primitives": r.u32[at + 4],
				"meshQueue": r.u32[at + 5],
				"serverSteps": r.u32[at + 6],
				"serverActive": r.u32[at + 7],
				"stallMs": r.f32[at + 8],
				"stallKind": r.u32[at + 9],
				"serverStepMs": r.f32[at + 10]
			});
		}
		return {"first": first, "next": r.written, "frames": out};
	}

	/**
	 * @param {number[]} sorted
	 * @param {number} p
	 * @returns {number}
	 */
	function percentile(sorted, p) {
		if (!sorted.length)
			return 0;
		var rank = Math.ceil(p / 100 * sorted.length) - 1;
		return sorted[Math.min(sorted.length - 1, Math.max(0, rank))];
	}

	/** @param {number[]} values */
	function distribution(values) {
		var sorted = values.slice().sort(function(a, b) { return a - b; });
		var sum = 0;
		for (var i = 0; i < sorted.length; i++)
			sum += sorted[i];
		/** @param {number} v */
		function round(v) { return Math.round(v * 1000) / 1000; }
		return {
			"mean": round(sorted.length ? sum / sorted.length : 0),
			"p50": round(percentile(sorted, 50)),
			"p95": round(percentile(sorted, 95)),
			"p99": round(percentile(sorted, 99)),
			"max": round(sorted.length ? sorted[sorted.length - 1] : 0)
		};
	}

	/**
	 * The longest stall the engine reported in these frames: a server Lua
	 * callback batch or a schematic place, and the frame it fell in.
	 * @param {Array<Record<string, number>>} frames
	 */
	function worstStall(frames) {
		var worst = {"ms": 0, "kind": "none", "frame": -1};
		for (var i = 0; i < frames.length; i++) {
			if (frames[i]["stallMs"] > worst["ms"])
				worst = {"ms": frames[i]["stallMs"],
					"kind": STALL_KINDS[frames[i]["stallKind"]] || "unknown", "frame": i};
		}
		return worst;
	}

	/** @param {Array<Record<string, number>>} frames */
	function summarize(frames) {
		/** @param {string} name */
		function column(name) {
			return frames.map(function(f) { return f[name]; });
		}
		var total = 0;
		for (var i = 0; i < frames.length; i++)
			total += frames[i]["frameMs"];
		var mesh = column("meshQueue");
		var serverStart = frames.length;
		var serverTime = 0;
		while (serverStart > 0 && frames[serverStart - 1]["serverActive"]) {
			serverStart--;
			serverTime += frames[serverStart]["frameMs"];
		}
		if (serverStart < frames.length)
			serverTime -= frames[serverStart]["frameMs"];
		var serverSteps = serverStart < frames.length ?
			(frames[frames.length - 1]["serverSteps"] - frames[serverStart]["serverSteps"]) >>> 0 : 0;
		return {
			"frames": frames.length,
			"seconds": Math.round(total) / 1000,
			"fps": total > 0 ? Math.round(frames.length / total * 1e5) / 100 : 0,
			"frameMs": distribution(column("frameMs")),
			"drawMs": distribution(column("drawMs")),
			"swapMs": distribution(column("swapMs")),
			"busyDrawMs": distribution(frames.map(function(f) {
				return Math.max(0, f["drawMs"] - f["swapMs"]);
			})),
			"serverStepHz": serverTime > 0 ?
				Math.round(serverSteps / serverTime * 1e5) / 100 : null,
			"drawcalls": distribution(column("drawcalls")),
			"primitives": distribution(column("primitives")),
			"meshQueue": distribution(mesh),
			"meshQueueLast": mesh.length ? mesh[mesh.length - 1] : 0,
			"stallMs": distribution(column("stallMs")),
			"serverStepMs": distribution(column("serverStepMs")),
			"worstStall": worstStall(frames)
		};
	}

	Module["luantiPerf"] = {
		"available": function() {
			return ring() !== null;
		},
		"cursor": function() {
			var r = ring();
			return r ? r.written : 0;
		},
		"samples": function(since) {
			var r = ring();
			return r ? read(r, since) : {"first": 0, "next": 0, "frames": []};
		},
		"summary": function(opts) {
			var r = ring();
			if (!r)
				return summarize([]);
			opts = opts || {};
			if (typeof opts["since"] === "number")
				return summarize(read(r, opts["since"]).frames);
			var seconds = typeof opts["seconds"] === "number" ? opts["seconds"] : 5;
			var budget = seconds * 1000;
			var start = r.written;
			var first = Math.max(r.written - r.capacity + 1, 0);
			while (start > first && budget > 0) {
				start--;
				budget -= r.f32[r.frames + (start % r.capacity) * r.stride];
			}
			return summarize(read(r, start).frames);
		}
	};

	var params = new URLSearchParams(window.location.search);
	var scaleParam = params.get("scale");
	var pinned = scaleParam === "1" || scaleParam === "2" || scaleParam === "4" ?
		Number(scaleParam) : 0;
	var visible = params.get("perf") === "1";
	var lastFrame = 0;
	var displayInterval = 1000 / 60;
	var lastCursor = 0;
	var slowSince = 0;
	var cheapSince = 0;
	var lastChange = 0;
	var requested = pinned || 1;
	// A CPU rasterizer cannot keep up at full resolution, and the controller below
	// needs seconds of slow frames to notice. Once the engine's context exists and
	// says so (webgl_info.js), start at half resolution; the controller still moves
	// either way from there. A pinned ?scale= is never overridden.
	var softwareChecked = false;

	// Estimate the display interval independently of the engine, which may be
	// capped below the display refresh rate or be waiting on the GPU.
	/** @param {number} now */
	function displayTick(now) {
		var dt = now - lastFrame;
		if (!lastCursor && lastFrame && dt >= 4 && dt <= 50)
			displayInterval += (dt - displayInterval) * 0.1;
		lastFrame = now;
		requestAnimationFrame(displayTick);
	}
	requestAnimationFrame(displayTick);

	function overlay() {
		return document.getElementById("luanti-perf");
	}

	Module["luantiPerfToggle"] = function() {
		visible = !visible;
		var element = overlay();
		if (element)
			element.hidden = !visible;
	};

	function update() {
		var perf = Module["luantiPerf"];
		var setScale = Module["_luanti_set_render_scale"];
		var getScale = Module["_luanti_get_render_scale"];
		if (!perf || !runtimeReady || typeof setScale !== "function" || typeof getScale !== "function")
			return;
		var info = Module["luantiWebGLInfo"];
		if (!softwareChecked && info) {
			softwareChecked = true;
			if (info["softwareRenderer"] && !pinned && requested < 2)
				requested = 2;
		}
		setScale(requested);
		var scale = getScale();
		var element = overlay();
		if (element) {
			element.hidden = !visible;
			if (visible) {
				var summary = perf.summary();
				element.textContent = "FPS " + summary["fps"].toFixed(2) +
					"  ·  Scale " + scale +
					"  ·  Server " + (summary["serverStepHz"] === null ? "—" :
						summary["serverStepHz"].toFixed(2) + " steps/s");
			}
		}

		var cursor = perf.cursor();
		var now = performance.now();
		if (pinned || document.hidden || cursor === lastCursor || scale !== requested) {
			slowSince = cheapSince = 0;
			lastCursor = cursor;
			return;
		}
		lastCursor = cursor;
		var recent = perf.summary({"seconds": 1});
		if (recent["seconds"] < 1 || recent["frames"] < 3) {
			slowSince = cheapSince = 0;
			return;
		}
		var fpsLimit = typeof Module["_luanti_get_fps_limit"] === "function" ?
			Module["_luanti_get_fps_limit"]() : 60;
		var interval = Math.max(displayInterval, 1000 / Math.max(1, fpsLimit));
		if (recent["frameMs"]["p95"] > interval * 1.1) {
			cheapSince = 0;
			slowSince = slowSince || now;
			if (now - slowSince >= 1000 && scale < 4) {
				requested = scale * 2;
				lastChange = now;
				slowSince = 0;
			}
		} else if (recent["busyDrawMs"]["p95"] < interval * 0.7) {
			slowSince = 0;
			cheapSince = cheapSince || now;
			if (now - cheapSince >= 3000 && now - lastChange >= 3000 && scale > 1) {
				requested = scale / 2;
				lastChange = now;
				cheapSince = 0;
			}
		} else {
			slowSince = cheapSince = 0;
		}
	}
	setInterval(update, 250);
})();
