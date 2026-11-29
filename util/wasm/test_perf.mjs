// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

// Run with node --test util/wasm/test_perf.mjs.
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("../../client/web/perf.js", import.meta.url), "utf8");

function harness(search = "") {
	const heap = new SharedArrayBuffer(4 * (5 + 8192 * 8));
	const u32 = new Uint32Array(heap);
	const f32 = new Float32Array(heap);
	u32.set([2, 8192, 8, 0], 1);
	let now = 0;
	let timer;
	let raf;
	let scale = 1;
	let steps = 0;
	let serverActive = true;
	const element = {hidden: true, textContent: ""};
	const document = {hidden: false, getElementById: () => element};
	const module = {
		HEAPU8: new Uint8Array(heap),
		_luanti_perf_ring: () => 4,
		_luanti_set_render_scale: value => { scale = value; },
		_luanti_get_render_scale: () => scale,
		_luanti_get_fps_limit: () => 60,
	};
	new Function("Module", "window", "document", "performance", "URLSearchParams",
		"requestAnimationFrame", "setInterval", source)(
		module, {location: {search}}, document, {now: () => now}, URLSearchParams,
		fn => { raf = fn; }, fn => { timer = fn; });

	function advance(frameMs, seconds, drawMs = 5) {
		for (let elapsed = 0; elapsed < seconds * 1000; elapsed += 250) {
			for (let n = 0; n < Math.round(250 / frameMs); n++) {
				const at = 5 + (u32[4] % 8192) * 8;
				f32[at] = frameMs;
				f32[at + 1] = drawMs;
				f32[at + 2] = 1;
				u32[at + 6] = serverActive ? ++steps : steps;
				u32[at + 7] = Number(serverActive);
				Atomics.add(u32, 4, 1);
			}
			for (let n = 0; n < 15; n++)
				raf(now + (n + 1) * (250 / 15));
			now += 250;
			timer();
		}
	}
	return {module, element, document, advance, getScale: () => scale,
		setServerActive: value => { serverActive = value; }};
}

test("scale pins bypass adaptation and overlay uses the same summary", () => {
	for (const pin of [1, 2, 4]) {
		const h = harness(`?scale=${pin}&perf=1`);
		h.advance(40, 4);
		assert.equal(h.getScale(), pin);
		const summary = h.module.luantiPerf.summary();
		assert.equal(h.element.hidden, false);
		assert.equal(h.element.textContent, `FPS ${summary.fps.toFixed(2)}  ·  Scale ${pin}` +
			`  ·  Server ${summary.serverStepHz.toFixed(2)} steps/s`);
		h.module.luantiPerfToggle();
		assert.equal(h.element.hidden, true);
	}
});

test("remote sessions do not report the preceding local server rate", () => {
	const h = harness("?perf=1");
	h.advance(16, 2);
	assert.notEqual(h.module.luantiPerf.summary().serverStepHz, null);
	h.setServerActive(false);
	h.advance(16, 1);
	assert.equal(h.module.luantiPerf.summary().serverStepHz, null);
	assert.match(h.element.textContent, /Server —$/);
});

test("time windows agree with cursor windows after the ring wraps", () => {
	const h = harness("?scale=1");
	h.advance(16, 140);
	const perf = h.module.luantiPerf;
	assert.deepEqual(perf.summary({seconds: 1}),
		perf.summary({since: perf.cursor() - 63}));
	assert.equal(perf.samples(0).frames.length, 8191);
});

test("sustained slow frames increase scale, cheap frames restore it", () => {
	const h = harness();
	h.advance(30, 5);
	assert.equal(h.getScale(), 4);
	h.advance(16, 8);
	assert.equal(h.getScale(), 1);
});

test("a short spike eventually recovers and a hidden page does not adapt", () => {
	const h = harness();
	h.advance(16, 2);
	h.advance(30, 0.5);
	h.advance(16, 8);
	assert.equal(h.getScale(), 1);
	h.document.hidden = true;
	h.advance(40, 5);
	assert.equal(h.getScale(), 1);
});
