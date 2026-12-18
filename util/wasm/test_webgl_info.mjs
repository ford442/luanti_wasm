// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

// Unit tests for client/web/webgl_info.js against fake WebGL contexts: the
// description is read back from the context, never from what was requested.
//   node --test util/wasm/test_webgl_info.mjs
// The round trip against the real engine is in util/wasm/test_client_browser.py.

import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const source = await readFile(new URL("../../client/web/webgl_info.js", import.meta.url), "utf8");

/** Runs webgl_info.js as a pre-js would and returns its Module. */
function load() {
	class FakeWebGL2 {}
	/** @type {Record<string, any>} */
	const module = {};
	vm.runInNewContext(source, {Module: module, WebGL2RenderingContext: FakeWebGL2});
	return {module, FakeWebGL2};
}

function fakeContext(Kind, {attributes, renderer = "ANGLE (NVIDIA, GeForce)", vendor = "Google Inc.", debugInfo = true}) {
	const gl = new Kind();
	gl.RENDERER = 1;
	gl.VENDOR = 2;
	gl.getContextAttributes = () => attributes;
	gl.getExtension = (name) => name === "WEBGL_debug_renderer_info" && debugInfo ?
		{UNMASKED_RENDERER_WEBGL: 10, UNMASKED_VENDOR_WEBGL: 11} : null;
	gl.getParameter = (pname) => ({10: renderer, 11: vendor, 1: "masked renderer", 2: "masked vendor"})[pname];
	return gl;
}

test("reports the attributes the browser granted, not the requested ones", () => {
	const {module, FakeWebGL2} = load();
	const gl = fakeContext(FakeWebGL2, {attributes: {
		alpha: false, depth: true, stencil: false, antialias: false, premultipliedAlpha: true,
		preserveDrawingBuffer: false, powerPreference: "default",
		failIfMajorPerformanceCaveat: false, desynchronized: false}});
	const info = module.luantiDescribeWebGL(gl);
	// The engine asks for high-performance; a browser that does not grant it
	// says "default" and so must the report.
	assert.equal(info.powerPreference, "default");
	assert.equal(info.desynchronized, false);
	assert.equal(info.version, 2);
	assert.deepEqual([info.alpha, info.depth, info.stencil, info.antialias], [false, true, false, false]);
	assert.equal(info.renderer, "ANGLE (NVIDIA, GeForce)");
	assert.equal(info.softwareRenderer, false);
});

test("a WebGL1 context is version 1 and a browser without the attribute says so", () => {
	const {module} = load();
	const gl = fakeContext(class {}, {attributes: {alpha: true, depth: true, stencil: true, antialias: true}});
	const info = module.luantiDescribeWebGL(gl);
	assert.equal(info.version, 1);
	assert.equal(info.powerPreference, "");
	assert.equal(info.desynchronized, false);
	assert.equal(info.antialias, true);
});

test("a CPU rasterizer is a software renderer", () => {
	const {module, FakeWebGL2} = load();
	for (const renderer of [
		"ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)",
		"llvmpipe (LLVM 15.0.7, 256 bits)", "Microsoft Basic Render Driver",
		"ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0)",
		"Mesa/X.org softpipe", "ANGLE (Google, Vulkan 1.3 (SwiftShader), lavapipe)"]) {
		const gl = fakeContext(FakeWebGL2, {attributes: {}, renderer});
		assert.equal(module.luantiDescribeWebGL(gl).softwareRenderer, true, renderer);
	}
	for (const renderer of ["ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)",
		"ANGLE (AMD, AMD Radeon RX 6800 Direct3D11 vs_5_0 ps_5_0, D3D11)", "Adreno (TM) 730",
		"Mali-G78", "ANGLE (Intel, Mesa Intel(R) UHD Graphics 620 (KBL GT2), OpenGL 4.6)"]) {
		const gl = fakeContext(FakeWebGL2, {attributes: {}, renderer});
		assert.equal(module.luantiDescribeWebGL(gl).softwareRenderer, false, renderer);
	}
});

test("without the debug extension the masked strings are used", () => {
	const {module, FakeWebGL2} = load();
	const gl = fakeContext(FakeWebGL2, {attributes: {}, debugInfo: false});
	const info = module.luantiDescribeWebGL(gl);
	assert.equal(info.renderer, "masked renderer");
	assert.equal(info.vendor, "masked vendor");
});

test("a lost context still describes its attributes", () => {
	const {module, FakeWebGL2} = load();
	const gl = fakeContext(FakeWebGL2, {attributes: {depth: true}});
	gl.getParameter = () => { throw new Error("lost"); };
	const info = module.luantiDescribeWebGL(gl);
	assert.equal(info.depth, true);
	assert.equal(info.renderer, "");
	assert.equal(info.softwareRenderer, false);
});

/** webgl_info.js on a page whose canvas hands out `gl` (or nothing). */
function loadOnPage(canvasContext) {
	class FakeWebGL2 {}
	/** @type {Record<string, any>} */
	const module = {};
	const events = [];
	const asked = [];
	const window = {dispatchEvent: (event) => events.push(event.type)};
	const document = {createElement: () => ({getContext: (kind, options) => {
		asked.push({kind, options});
		return canvasContext(FakeWebGL2, kind);
	}})};
	class CustomEvent { constructor(type) { this.type = type; } }
	vm.runInNewContext(source, {Module: module, window, document, CustomEvent,
		WebGL2RenderingContext: FakeWebGL2});
	return {module, events, asked};
}

test("the page probe asks like the engine, reports, and releases the context", () => {
	let lost = 0;
	const {module, events, asked} = loadOnPage((Kind, kind) => {
		if (kind !== "webgl2")
			return null;
		const gl = fakeContext(Kind, {attributes: {powerPreference: "default"},
			renderer: "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device), SwiftShader driver)"});
		const getExtension = gl.getExtension;
		gl.getExtension = (name) => name === "WEBGL_lose_context" ?
			{loseContext: () => { lost++; }} : getExtension(name);
		return gl;
	});
	assert.equal(module.luantiWebGLProbe.softwareRenderer, true);
	assert.equal(module.luantiWebGLProbe.version, 2);
	assert.deepEqual(events, ["luanti:webgl-probed"]);
	assert.equal(asked[0].options.failIfMajorPerformanceCaveat, false);
	assert.equal(lost, 1, "the throwaway context is released at once");
});

test("the page probe falls back to WebGL1 and survives a browser without WebGL", () => {
	const webgl1 = loadOnPage((Kind, kind) => kind === "webgl" ?
		fakeContext(class {}, {attributes: {}}) : null);
	assert.equal(webgl1.module.luantiWebGLProbe.version, 1);
	const none = loadOnPage(() => null);
	assert.equal(none.module.luantiWebGLProbe, null);
	assert.deepEqual(none.events, ["luanti:webgl-probed"]);
	const throws = loadOnPage(() => { throw new Error("blocked"); });
	assert.equal(throws.module.luantiWebGLProbe, null);
});
