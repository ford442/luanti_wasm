// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

// Reads back what the browser really granted for a WebGL context.
// This file is included with --pre-js, so it runs on the browser main thread
// and in the engine's worker (offscreen render mode creates the context
// there); irr/src/CIrrDeviceSDL_web.cpp calls Module.luantiDescribeWebGL() from
// whichever thread owns the context and publishes the result as
// Module.luantiWebGLInfo. Nothing here is a request: the values come from
// gl.getContextAttributes() and WEBGL_debug_renderer_info, never from what the
// engine asked for, because a browser may refuse any of it.
//
// On the main thread it also probes once, on a throwaway canvas, which
// renderer the browser hands out, so the launcher can pick lighter defaults
// before the engine (and so the real context) exists.

(function() {
	"use strict";
	if (typeof Module === "undefined")
		return;

	// Renderer names (WEBGL_debug_renderer_info, which Chrome wraps in ANGLE(...))
	// of CPU rasterizers: SwiftShader (Chrome's fallback and headless CI),
	// llvmpipe/softpipe/lavapipe (Mesa), WARP and Basic Render Driver (Windows).
	var SOFTWARE_RENDERER = /swiftshader|llvmpipe|softpipe|lavapipe|software|basic render|warp\b|mesa offscreen/i;

	/**
	 * @param {WebGLRenderingContext | WebGL2RenderingContext} gl
	 * @returns {Record<string, any>}
	 */
	function describe(gl) {
		var attributes = gl.getContextAttributes() || {};
		var renderer = "";
		var vendor = "";
		try {
			var debug = gl.getExtension("WEBGL_debug_renderer_info");
			// Without the extension (Firefox with fingerprinting protection) the
			// plain strings are all there is, and they are masked.
			renderer = String(gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || "");
			vendor = String(gl.getParameter(debug ? debug.UNMASKED_VENDOR_WEBGL : gl.VENDOR) || "");
		} catch (e) {
			// A lost context answers null; the attributes above still stand.
		}
		return {
			"version": typeof WebGL2RenderingContext !== "undefined" &&
				gl instanceof WebGL2RenderingContext ? 2 : 1,
			"alpha": !!attributes["alpha"],
			"depth": !!attributes["depth"],
			"stencil": !!attributes["stencil"],
			"antialias": !!attributes["antialias"],
			"premultipliedAlpha": !!attributes["premultipliedAlpha"],
			"preserveDrawingBuffer": !!attributes["preserveDrawingBuffer"],
			"failIfMajorPerformanceCaveat": !!attributes["failIfMajorPerformanceCaveat"],
			"desynchronized": !!attributes["desynchronized"],
			// "default" | "low-power" | "high-performance", or "" where the browser
			// does not report one.
			"powerPreference": String(attributes["powerPreference"] || ""),
			"renderer": renderer,
			"vendor": vendor,
			"softwareRenderer": SOFTWARE_RENDERER.test(renderer)
		};
	}

	/** @type {any} */ (Module)["luantiDescribeWebGL"] = describe;

	if (typeof document === "undefined" || typeof window === "undefined")
		return;

	// Main thread: what would the engine's context be? Asked the way the
	// engine asks (WebGL2 first, a high-performance GPU, no refusal of a slow
	// one), then released at once so the browser's context budget is not spent.
	/** @returns {Record<string, any> | null} */
	function probe() {
		var canvas = document.createElement("canvas");
		var options = {"powerPreference": "high-performance", "failIfMajorPerformanceCaveat": false};
		/** @type {WebGLRenderingContext | null} */
		var gl;
		try {
			gl = /** @type {WebGLRenderingContext | null} */ (
				canvas.getContext("webgl2", options) || canvas.getContext("webgl", options));
		} catch (e) {
			return null;
		}
		if (!gl)
			return null;
		var info = describe(gl);
		var lose = gl.getExtension("WEBGL_lose_context");
		if (lose)
			lose.loseContext();
		return info;
	}

	/** @type {any} */ (Module)["luantiWebGLProbe"] = probe();
	window.dispatchEvent(new CustomEvent("luanti:webgl-probed"));
})();
