// @ts-check
// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

// Emscripten --js-library: the JavaScript half of the engine's calls into the
// page. irr/include/LuantiWebJs.h declares the C side, and
// util/wasm/check_module_contract.mjs keeps the two lists equal. What a
// function reads from `Module` is declared in emscripten-module.d.ts.
//
// The engine runs on an application worker (PROXY_TO_PTHREAD), so `__proxy`
// says which thread runs each function, and getting it wrong deadlocks or
// reads the wrong `Module`:
//   "sync"   the browser main thread; the calling thread waits for it, so
//            pointers into the caller's memory stay valid and it can return a
//            value.
//   "async"  the browser main thread, without waiting and without a result.
//            Only for calls that pass numbers: the caller's memory may be
//            reused by the time they run.
//   (none)   the calling thread, which owns what the function touches (the
//            offscreen WebGL context of the application worker).
// Every pointer parameter is "p" in `__sig`, so that it arrives unsigned also
// above 2 GiB. The `__sig` letters and the parameter list must match the
// declaration.

mergeInto(LibraryManager.library, {

	// ---- page text field (launcher-input.js) -----------------------------

	luanti_js_text_field__proxy: "async",
	luanti_js_text_field__sig: "viiiii",
	/**
	 * @param {number} show
	 * @param {number} x
	 * @param {number} y
	 * @param {number} width
	 * @param {number} height
	 */
	luanti_js_text_field: function(show, x, y, width, height) {
		var field = Module["luantiTextInput"];
		if (typeof field === "function")
			field(show !== 0, {x: x, y: y, width: width, height: height});
	},

	// ---- page state and canvas -------------------------------------------

	luanti_js_install_page_state__proxy: "sync",
	luanti_js_install_page_state__sig: "vp",
	/**
	 * Publishes into BrowserPageState (CIrrDeviceSDL_web.cpp, which reads
	 * the fields in this order) from the page's own event listeners.
	 * @param {number} state Address of the struct.
	 */
	luanti_js_install_page_state: function(state) {
		var base = state >> 2;
		var c = Module["canvas"] || /** @type {HTMLCanvasElement | null} */ (document.getElementById("canvas"));
		var publish = function() {
			Atomics.store(HEAP32, base + 1, c ? (c.clientWidth | 0) : 0);
			Atomics.store(HEAP32, base + 2, c ? (c.clientHeight | 0) : 0);
			Atomics.store(HEAP32, base + 3, c ? (c.width | 0) : 0);
			Atomics.store(HEAP32, base + 4, c ? (c.height | 0) : 0);
			Atomics.store(HEAP32, base + 5, document.hidden ? 1 : 0);
			Atomics.store(HEAP32, base + 6,
				c && document.pointerLockElement === c ? 1 : 0);
			Atomics.add(HEAP32, base, 1);
		};
		window.addEventListener("resize", publish);
		document.addEventListener("visibilitychange", publish);
		document.addEventListener("pointerlockchange", publish);
		document.addEventListener("fullscreenchange", publish);
		if (c && typeof ResizeObserver !== "undefined")
			new ResizeObserver(publish).observe(c);
		// canvas.width/height assignments reflect to the attributes.
		if (c && typeof MutationObserver !== "undefined")
			new MutationObserver(publish).observe(c,
				{attributes: true, attributeFilter: ["width", "height"]});
		Module["luantiPublishPageState"] = publish;
		Module["luantiPublishAudioState"] = function(audioState) {
			Atomics.store(HEAP32, base + 7, audioState);
		};
		if (Module["luantiAudioState"])
			Module["luantiAudioState"]();
		publish();
	},

	luanti_js_republish_page_state__proxy: "sync",
	luanti_js_republish_page_state__sig: "v",
	luanti_js_republish_page_state: function() {
		var publish = Module["luantiPublishPageState"];
		if (publish)
			publish();
	},

	luanti_js_canvas_size__proxy: "sync",
	luanti_js_canvas_size__sig: "vpppp",
	/**
	 * CSS box and backing store of #canvas, all four from one moment.
	 * @param {number} cssWidth int *
	 * @param {number} cssHeight int *
	 * @param {number} canvasWidth int *
	 * @param {number} canvasHeight int *
	 */
	luanti_js_canvas_size: function(cssWidth, cssHeight, canvasWidth, canvasHeight) {
		var c = Module["canvas"] || /** @type {HTMLCanvasElement | null} */ (document.getElementById("canvas"));
		HEAP32[cssWidth >> 2] = c ? (c.clientWidth | 0) : 0;
		HEAP32[cssHeight >> 2] = c ? (c.clientHeight | 0) : 0;
		HEAP32[canvasWidth >> 2] = c ? (c.width | 0) : 0;
		HEAP32[canvasHeight >> 2] = c ? (c.height | 0) : 0;
	},

	luanti_js_window_size__proxy: "sync",
	luanti_js_window_size__sig: "vpp",
	/**
	 * @param {number} width int *
	 * @param {number} height int *
	 */
	luanti_js_window_size: function(width, height) {
		HEAP32[width >> 2] = (window.innerWidth | 0) || 1280;
		HEAP32[height >> 2] = (window.innerHeight | 0) || 720;
	},

	luanti_js_log_webgl_failure__proxy: "sync",
	luanti_js_log_webgl_failure__sig: "v",
	luanti_js_log_webgl_failure: function() {
		var c = Module["canvas"] || /** @type {HTMLCanvasElement | null} */ (document.getElementById("canvas"));
		var parent = c && c.parentElement;
		var info = {
			found: !!c,
			connected: !!(c && c.isConnected),
			hidden: !!(c && c.hidden),
			parentHidden: !!(parent && parent.hidden),
			closestHidden: !!(c && c.closest("[hidden]")),
			width: c ? c.width : 0,
			height: c ? c.height : 0,
			clientWidth: c ? c.clientWidth : 0,
			clientHeight: c ? c.clientHeight : 0,
			innerWidth: window.innerWidth | 0,
			innerHeight: window.innerHeight | 0
		};
		console.error("Luanti: WebGL context creation failed", info);
	},

	luanti_js_show_error__proxy: "sync",
	luanti_js_show_error__deps: ["$UTF8ToString"],
	luanti_js_show_error__sig: "vpp",
	/**
	 * @param {number} titlePointer
	 * @param {number} messagePointer
	 */
	luanti_js_show_error: function(titlePointer, messagePointer) {
		var title = UTF8ToString(titlePointer);
		var message = UTF8ToString(messagePointer);
		var text = title + "\n\n" + message;
		console.error(text);
		if (typeof alert === "function")
			alert(text);
	},

	// ---- WebGL context: options the page sets (Module.luantiWebGL) -------

	// Module.luantiWebGL.major: 1 or 2 forces that WebGL version; 0 or absent
	// tries WebGL2 and then WebGL1.
	luanti_js_webgl_forced_major__proxy: "sync",
	luanti_js_webgl_forced_major__sig: "i",
	luanti_js_webgl_forced_major: function() {
		var o = Module["luantiWebGL"];
		var m = Number(o && o["major"]) | 0;
		return (m === 1 || m === 2) ? m : 0;
	},

	luanti_js_webgl_desynchronized__proxy: "sync",
	luanti_js_webgl_desynchronized__sig: "i",
	luanti_js_webgl_desynchronized: function() {
		var o = Module["luantiWebGL"];
		return o && o["desynchronized"] ? 1 : 0;
	},

	luanti_js_webgl_render_mode__proxy: "sync",
	luanti_js_webgl_render_mode__sig: "ii",
	/**
	 * BrowserRenderMode (CIrrDeviceSDL_web.cpp).
	 * @param {number} fallback The build's default.
	 */
	luanti_js_webgl_render_mode: function(fallback) {
		var o = Module["luantiWebGL"];
		var r = o && o["render"];
		if (r === "proxy")
			return 0;
		if (r === "offscreen")
			return 1;
		if (r === "auto")
			return 2;
		return fallback;
	},

	luanti_js_webgl_swap_sleep_ms__proxy: "sync",
	luanti_js_webgl_swap_sleep_ms__sig: "i",
	luanti_js_webgl_swap_sleep_ms: function() {
		var o = Module["luantiWebGL"];
		var ms = Number(o && o["swapSleepMs"]) | 0;
		return ms > 0 && ms <= 100 ? ms : 0;
	},

	// ContextRestoreMode: 0 off, 1 restore (default), 2 every restore fails.
	luanti_js_webgl_restore_mode__proxy: "sync",
	luanti_js_webgl_restore_mode__sig: "i",
	luanti_js_webgl_restore_mode: function() {
		var o = Module["luantiWebGL"];
		var r = o && o["restore"];
		if (r === "off" || r === false)
			return 0;
		return r === "fail" ? 2 : 1;
	},

	luanti_js_webgl_check_draws__proxy: "sync",
	luanti_js_webgl_check_draws__sig: "i",
	luanti_js_webgl_check_draws: function() {
		var o = Module["luantiWebGL"];
		return o && o["checkDraws"] ? 1 : 0;
	},

	// The engine found a draw without its data. Runs on the thread that drew,
	// so the stack is the draw's (with function names in EmscriptenProfile).
	luanti_js_webgl_report_draw__sig: "vp",
	/** @param {number} message */
	luanti_js_webgl_report_draw: function(message) {
		console.error(UTF8ToString(message) + "\n" + new Error().stack);
	},

	// ---- WebGL context: proxied mode and both modes ----------------------

	luanti_js_webgl_publish_info__proxy: "sync",
	luanti_js_webgl_publish_info__deps: ["$GL", "$UTF8ToString"],
	luanti_js_webgl_publish_info__sig: "vippiipi",
	/**
	 * Stores the context's description on the page as Module[name].
	 * @param {number} handle
	 * @param {number} describedJson Read by the thread that owns the context, or 0.
	 * @param {number} render
	 * @param {number} attempt
	 * @param {number} explicitSwap
	 * @param {number} name
	 * @param {number} log
	 */
	luanti_js_webgl_publish_info: function(handle, describedJson, render, attempt, explicitSwap, name, log) {
		/** @type {LuantiWebGLDescription | null} */
		var described = null;
		var context = GL.contexts[handle];
		if (describedJson) {
			described = JSON.parse(UTF8ToString(describedJson));
		} else if (context && context.GLctx && Module["luantiDescribeWebGL"]) {
			described = Module["luantiDescribeWebGL"](context.GLctx);
		}
		var info = Object.assign(described || {"version": context ? context.version : 0}, {
			"render": /** @type {"offscreen" | "proxy"} */ (UTF8ToString(render)),
			"attempt": attempt,
			"explicitSwap": !!explicitSwap
		});
		Module[/** @type {"luantiWebGLInfo" | "luantiWebGLInfoNow"} */ (UTF8ToString(name))] = info;
		if (log)
			console.info("Luanti: WebGL context", JSON.stringify(info));
	},

	// Proxy mode, after webglcontextrestored: Emscripten's own state for the
	// context (on the main thread, which owns it) was created on the lost one.
	// Re-enable the extensions, recreate the FULL_ES2 temporary buffers and the
	// OFFSCREEN_FRAMEBUFFER target that emscripten_webgl_commit_frame() blits.
	luanti_js_webgl_restore_state__proxy: "sync",
	luanti_js_webgl_restore_state__deps: ["$GL"],
	luanti_js_webgl_restore_state__sig: "ii",
	/** @param {number} handle */
	luanti_js_webgl_restore_state: function(handle) {
		var context = GL.contexts[handle];
		var gl = context && context.GLctx;
		if (!context || !gl || gl.isContextLost())
			return 0;
		try {
			// Bindings and pixel-store state Emscripten mirrors; a restored
			// context starts from WebGL's defaults.
			GL.currArrayBuffer = 0;
			GL.currElementArrayBuffer = 0;
			gl.currentArrayBufferBinding = 0;
			gl.currentElementArrayBufferBinding = 0;
			gl.currentPixelPackBufferBinding = 0;
			gl.currentPixelUnpackBufferBinding = 0;
			if (context.clientBuffers) {
				for (var i = 0; i < context.clientBuffers.length; i++) {
					context.clientBuffers[i].enabled = false;
					context.clientBuffers[i].clientside = false;
				}
			}
			if (GL.unpackAlignment)
				gl.pixelStorei(0x0CF5, GL.unpackAlignment);
			context.initExtensionsDone = false;
			GL.initExtensions(context);
			if (typeof GL.generateTempBuffers === "function")
				GL.generateTempBuffers(false, context);
			if (context.attributes && context.attributes["renderViaOffscreenBackBuffer"] &&
					typeof GL.createOffscreenFramebuffer === "function")
				GL.createOffscreenFramebuffer(context);
		} catch (e) {
			console.error("Luanti: could not rebuild Emscripten WebGL state", e);
			return 0;
		}
		return 1;
	},

	// The launcher's overlay follows the restore: "Restoring graphics…" while
	// it runs, hidden after the next presented frame, or a reload button if it
	// fails.
	luanti_js_context_restore_state__proxy: "async",
	luanti_js_context_restore_state__sig: "vi",
	/** @param {number} state 0 restoring, 1 restored, 2 failed. */
	luanti_js_context_restore_state: function(state) {
		var launcher = Module["luantiLauncher"];
		/** @type {"notifyContextRestoring" | "notifyContextRestored" | "notifyContextRestoreFailed"} */
		var name = state === 0 ? "notifyContextRestoring" :
			state === 1 ? "notifyContextRestored" : "notifyContextRestoreFailed";
		var notify = launcher && launcher[name];
		if (typeof notify === "function")
			notify.call(launcher);
	},

	// Offscreen mode: the worker never runs its event loop, so the context-lost
	// event is never delivered; SwapWindow polls isContextLost() and tells the
	// page with this instead (the launcher shows the same overlay).
	luanti_js_context_lost__proxy: "async",
	luanti_js_context_lost__sig: "v",
	luanti_js_context_lost: function() {
		var launcher = Module["luantiLauncher"];
		if (launcher && typeof launcher["notifyContextLost"] === "function")
			launcher["notifyContextLost"]();
	},

	// Returns 1 once the launcher has dismissed its loading shell and wants no
	// more frames.
	luanti_js_frame_presented__proxy: "sync",
	luanti_js_frame_presented__sig: "i",
	luanti_js_frame_presented: function() {
		var launcher = Module["luantiLauncher"];
		if (!launcher || typeof launcher["notifyFramePresented"] !== "function")
			return 0;
		launcher["notifyFramePresented"]();
		var state = launcher["getState"]();
		return state["loadingDismissed"] && !state["frameHookWanted"] ? 1 : 0;
	},

	// ---- offscreen render mode: on the thread that owns the context ------

	// Creates a WebGL context on a new OffscreenCanvas owned by the calling
	// thread and registers it with Emscripten's GL library, which then
	// dispatches GL calls from this thread directly instead of proxying them.
	// Returns the context handle or 0.
	luanti_js_offscreen_create_context__deps: ["$GL"],
	luanti_js_offscreen_create_context__sig: "iiiiiiii",
	/**
	 * @param {number} major
	 * @param {number} width
	 * @param {number} height
	 * @param {number} alpha
	 * @param {number} depth
	 * @param {number} stencil
	 * @param {number} desynchronized
	 */
	luanti_js_offscreen_create_context: function(major, width, height, alpha, depth, stencil, desynchronized) {
		if (typeof OffscreenCanvas === "undefined" ||
				typeof OffscreenCanvas.prototype.transferToImageBitmap !== "function" ||
				typeof self.postMessage !== "function")
			return 0;
		/** @type {Record<string, string | number | boolean>} */
		var attrs = {
			"alpha": !!alpha,
			"depth": !!depth,
			"stencil": !!stencil,
			"antialias": false,
			"premultipliedAlpha": true,
			"preserveDrawingBuffer": false,
			"powerPreference": "high-performance",
			"failIfMajorPerformanceCaveat": false,
			"desynchronized": !!desynchronized
		};
		/** @type {LuantiGLContext["GLctx"] | null} */
		var ctx = null;
		try {
			var canvas = new OffscreenCanvas(Math.max(1, width), Math.max(1, height));
			ctx = /** @type {LuantiGLContext["GLctx"] | null} */ (
				canvas.getContext(major === 2 ? "webgl2" : "webgl", attrs));
		} catch (e) {
			console.warn("Luanti: OffscreenCanvas WebGL" + major + " failed", e);
		}
		if (!ctx)
			return 0;
		// The attributes Emscripten's GL library reads back from a context.
		attrs["majorVersion"] = major;
		attrs["minorVersion"] = 0;
		attrs["enableExtensionsByDefault"] = 1;
		attrs["explicitSwapControl"] = 0;
		attrs["renderViaOffscreenBackBuffer"] = 0;
		attrs["proxyContextToMainThread"] = 0;
		return GL.registerContext(ctx, attrs);
	},

	// Hands the finished frame to the page. 1: posted, 0: no context, -1: lost.
	luanti_js_offscreen_present__deps: ["$GL"],
	luanti_js_offscreen_present__sig: "ip",
	/** @param {number} ackCounter The counter present.js increments. */
	luanti_js_offscreen_present: function(ackCounter) {
		var ctx = GLctx;
		if (!ctx || !ctx.canvas)
			return 0;
		if (ctx.isContextLost())
			return -1;
		var bitmap = ctx.canvas.transferToImageBitmap();
		// No 'cmd' field: Emscripten's own handler for this worker ignores the
		// message, and the listener present.js adds to every worker takes it.
		// (Emscripten's "callHandler" command changed shape between releases.)
		/** @type {LuantiWorkerScope} */ (self).postMessage(
			{"luantiFrame": bitmap, "luantiAck": ackCounter}, [bitmap]);
		return 1;
	},

	// What the browser really granted for this thread's context, as ASCII JSON
	// (Module.luantiDescribeWebGL, client/web/webgl_info.js:
	// getContextAttributes() and the unmasked renderer). Written to buf; returns
	// its length, or 0 when it is unavailable or does not fit.
	luanti_js_offscreen_describe_context__deps: ["$GL"],
	luanti_js_offscreen_describe_context__sig: "iipi",
	/**
	 * @param {number} handle
	 * @param {number} buf
	 * @param {number} cap
	 */
	luanti_js_offscreen_describe_context: function(handle, buf, cap) {
		var context = GL.contexts[handle];
		var describe = Module["luantiDescribeWebGL"];
		if (!context || !context.GLctx || typeof describe !== "function")
			return 0;
		var json = JSON.stringify(describe(context.GLctx));
		if (json.length >= cap)
			return 0;
		for (var i = 0; i < json.length; i++) {
			var c = json.charCodeAt(i);
			// The renderer string may be anything; keep the JSON plain ASCII.
			HEAPU8[buf + i] = c >= 0x20 && c < 0x7f ? c : 0x3f;
		}
		HEAPU8[buf + json.length] = 0;
		return json.length;
	},

	// Resizing resets the drawing buffer, so only between frames.
	luanti_js_offscreen_resize__deps: ["$GL"],
	luanti_js_offscreen_resize__sig: "vii",
	/**
	 * @param {number} width
	 * @param {number} height
	 */
	luanti_js_offscreen_resize: function(width, height) {
		var canvas = GLctx && GLctx.canvas;
		if (!canvas)
			return;
		width = Math.max(1, width);
		height = Math.max(1, height);
		if (canvas.width !== width || canvas.height !== height) {
			canvas.width = width;
			canvas.height = height;
		}
	},

	// Emscripten proxies emscripten_webgl_destroy_context() to the main thread
	// unless it is built with OFFSCREENCANVAS_SUPPORT, and the main thread has
	// no such context; delete the worker-owned one here, on its own thread.
	luanti_js_offscreen_destroy_context__deps: ["$GL"],
	luanti_js_offscreen_destroy_context__sig: "vi",
	/** @param {number} handle */
	luanti_js_offscreen_destroy_context: function(handle) {
		if (!GL.contexts[handle])
			return;
		if (GL.currentContext === GL.contexts[handle])
			GL.makeContextCurrent(0);
		GL.deleteContext(handle);
	},

	luanti_js_offscreen_context_lost__deps: ["$GL"],
	luanti_js_offscreen_context_lost__sig: "i",
	luanti_js_offscreen_context_lost: function() {
		return !GLctx || GLctx.isContextLost() ? 1 : 0;
	},

	luanti_js_offscreen_lose_context__deps: ["$GL"],
	luanti_js_offscreen_lose_context__sig: "v",
	luanti_js_offscreen_lose_context: function() {
		var ext = GLctx && GLctx.getExtension("WEBGL_lose_context");
		if (ext)
			ext.loseContext();
	},

	// Offscreen mode, after a context loss: the lost context can never come
	// back (its webglcontextlost event would only be dispatched by this
	// worker's event loop, which never runs, so nothing can call
	// preventDefault() on it). Create a new context of the same WebGL version
	// on a new OffscreenCanvas and put it in the place of the lost one, under
	// the same handle, with the per-context state registerContext() sets up.
	// Every GL name the engine holds is then dead, exactly as after a restored
	// context in proxy mode, and restoreAfterContextLoss() rebuilds them.
	// 1: replaced, 0: not possible now (the browser may refuse new contexts for
	// a while after a GPU reset).
	luanti_js_offscreen_replace_context__deps: ["$GL"],
	luanti_js_offscreen_replace_context__sig: "iiii",
	/**
	 * @param {number} handle
	 * @param {number} width
	 * @param {number} height
	 */
	luanti_js_offscreen_replace_context: function(handle, width, height) {
		var context = GL.contexts[handle];
		var old = context && context.GLctx;
		if (!context || !old || !old.canvas)
			return 0;
		var a = context.attributes || {};
		/** @type {LuantiGLContext["GLctx"] | null} */
		var ctx;
		try {
			var canvas = new OffscreenCanvas(Math.max(1, width), Math.max(1, height));
			ctx = /** @type {LuantiGLContext["GLctx"] | null} */ (canvas.getContext(context.version === 2 ? "webgl2" : "webgl", {
				"alpha": !!a["alpha"],
				"depth": !!a["depth"],
				"stencil": !!a["stencil"],
				"antialias": false,
				"premultipliedAlpha": true,
				"preserveDrawingBuffer": false,
				"powerPreference": "high-performance",
				"failIfMajorPerformanceCaveat": false,
				"desynchronized": !!a["desynchronized"]
			}));
		} catch (e) {
			ctx = null;
		}
		if (!ctx || ctx.isContextLost())
			return 0;
		try {
			old.canvas.GLctxObject = undefined;
			ctx.canvas.GLctxObject = context;
			context.GLctx = ctx;
			context.initExtensionsDone = false;
			GL.initExtensions(context);
			if (context.clientBuffers) {
				for (var i = 0; i < context.clientBuffers.length; i++) {
					context.clientBuffers[i].enabled = false;
					context.clientBuffers[i].clientside = false;
				}
			}
			if (typeof GL.generateTempBuffers === "function")
				GL.generateTempBuffers(false, context);
			GL.currArrayBuffer = 0;
			GL.currElementArrayBuffer = 0;
			ctx.currentArrayBufferBinding = 0;
			ctx.currentElementArrayBufferBinding = 0;
			ctx.currentPixelPackBufferBinding = 0;
			ctx.currentPixelUnpackBufferBinding = 0;
			if (GL.unpackAlignment)
				ctx.pixelStorei(0x0CF5, GL.unpackAlignment);
			// Points this thread's GLctx at the new context.
			GL.makeContextCurrent(handle);
		} catch (e) {
			console.error("Luanti: could not replace the lost WebGL context", e);
			return 0;
		}
		return 1;
	},

	// ---- engine status, persistence, media (porting_emscripten.cpp) ------

	// Pool occupancy, read on the browser main thread (the pool belongs to its
	// glue). Emscripten 6.0.3 keeps idle workers in PThread.unusedWorkers and
	// the ones running a thread in PThread.pthreads; a thread that finds the
	// pool empty makes a new worker on demand, so idle + running above the size
	// the pool started with means -sPTHREAD_POOL_SIZE was too small.
	// Module.luantiThreadPool is {idle, running, total, atStart}, atStart being
	// the total when the engine's main() began (the configured pool size).
	luanti_js_publish_thread_pool__proxy: "sync",
	luanti_js_publish_thread_pool__deps: ["$PThread"],
	luanti_js_publish_thread_pool__sig: "vi",
	/** @param {number} first */
	luanti_js_publish_thread_pool: function(first) {
		var idle = PThread.unusedWorkers.length;
		var running = Object.keys(PThread.pthreads).length;
		var info = {idle: idle, running: running, total: idle + running, atStart: 0};
		var prev = Module["luantiThreadPool"];
		info.atStart = (first || !prev) ? info.total : prev.atStart;
		Module["luantiThreadPool"] = info;
		console.log("Luanti: thread pool " + info.total + " workers (" +
			info.running + " running, " + info.idle + " idle), " +
			info.atStart + " at start");
	},

	luanti_js_report_status__proxy: "sync",
	luanti_js_report_status__deps: ["$UTF8ToString"],
	luanti_js_report_status__sig: "vpip",
	/**
	 * @param {number} message
	 * @param {number} percent
	 * @param {number} phase 0 when there is none.
	 */
	luanti_js_report_status: function(message, percent, phase) {
		var launcher = Module["luantiLauncher"];
		if (launcher && typeof launcher["reportEngineStatus"] === "function") {
			launcher["reportEngineStatus"](
				UTF8ToString(message), percent, phase ? UTF8ToString(phase) : null);
		}
	},

	luanti_js_persistence_request__proxy: "sync",
	luanti_js_persistence_request__deps: ["$UTF8ToString"],
	luanti_js_persistence_request__sig: "vdpi",
	/**
	 * @param {number} generation
	 * @param {number} reason
	 * @param {number} urgent
	 */
	luanti_js_persistence_request: function(generation, reason, urgent) {
		var persistence = Module["luantiPersistence"];
		if (!persistence || !persistence["_requestGeneration"]) {
			console.error("Luanti persistence service is unavailable");
			var failed = Module["_luanti_persistence_sync_failed"];
			if (typeof failed === "function")
				failed(generation);
		} else {
			persistence["_requestGeneration"]({
				"generation": generation,
				"reason": UTF8ToString(reason),
				"urgent": !!urgent
			});
		}
	},

	luanti_js_video_overlay_show__proxy: "sync",
	luanti_js_video_overlay_show__deps: ["$UTF8ToString"],
	luanti_js_video_overlay_show__sig: "ippii",
	/**
	 * @param {number} clip
	 * @param {number} title
	 * @param {number} loop
	 * @param {number} muted
	 */
	luanti_js_video_overlay_show: function(clip, title, loop, muted) {
		var theater = Module["luantiTheater"];
		if (!theater || typeof theater["show"] !== "function")
			return 0;
		return theater["show"]({
			"clip": UTF8ToString(clip),
			"title": UTF8ToString(title),
			"loop": !!loop,
			"muted": !!muted
		}) ? 1 : 0;
	},

	luanti_js_video_overlay_hide__proxy: "sync",
	luanti_js_video_overlay_hide__sig: "v",
	luanti_js_video_overlay_hide: function() {
		var theater = Module["luantiTheater"];
		if (theater && typeof theater["hide"] === "function")
			theater["hide"]();
	},

	luanti_js_video_texture_start__proxy: "sync",
	luanti_js_video_texture_start__deps: ["$UTF8ToString"],
	luanti_js_video_texture_start__sig: "ipiiippi",
	/**
	 * @param {number} clip
	 * @param {number} width
	 * @param {number} height
	 * @param {number} fps
	 * @param {number} buffer0
	 * @param {number} buffer1
	 * @param {number} bufferSize
	 */
	luanti_js_video_texture_start: function(clip, width, height, fps, buffer0, buffer1, bufferSize) {
		var texturer = Module["luantiVideoTexture"];
		if (!texturer || typeof texturer["start"] !== "function")
			return 0;
		return texturer["start"]({
			"clip": UTF8ToString(clip),
			"width": width,
			"height": height,
			"fps": fps,
			"bufferPtr0": buffer0,
			"bufferPtr1": buffer1,
			"bufferSize": bufferSize
		}) ? 1 : 0;
	},

	luanti_js_video_texture_stop__proxy: "sync",
	luanti_js_video_texture_stop__sig: "v",
	luanti_js_video_texture_stop: function() {
		var texturer = Module["luantiVideoTexture"];
		if (texturer && typeof texturer["stop"] === "function")
			texturer["stop"]();
	},

	luanti_js_media_request__proxy: "sync",
	luanti_js_media_request__deps: ["$UTF8ToString"],
	luanti_js_media_request__sig: "ip",
	/** @param {number} id */
	luanti_js_media_request: function(id) {
		var media = Module["luantiRuntimeMedia"];
		if (!media || typeof media["requestCode"] !== "function")
			return 0;
		return media["requestCode"](UTF8ToString(id));
	},

	luanti_js_media_release__proxy: "sync",
	luanti_js_media_release__deps: ["$UTF8ToString"],
	luanti_js_media_release__sig: "ip",
	/** @param {number} id */
	luanti_js_media_release: function(id) {
		var media = Module["luantiRuntimeMedia"];
		if (!media || typeof media["releaseCode"] !== "function")
			return 0;
		return media["releaseCode"](UTF8ToString(id));
	},

	// bit 0: coarse pointer; remaining bits: maxTouchPoints (clamped).
	luanti_js_input_probe__proxy: "sync",
	luanti_js_input_probe__sig: "i",
	luanti_js_input_probe: function() {
		var input = Module["luantiInput"];
		if (!input)
			return 0;
		var points = Math.max(0, Math.min(255, input["maxTouchPoints"] | 0));
		return (points << 1) | (input["coarsePointer"] ? 1 : 0);
	},

	luanti_js_webgl_version__proxy: "sync",
	luanti_js_webgl_version__sig: "i",
	luanti_js_webgl_version: function() {
		var info = Module["luantiWebGLInfo"];
		var v = info ? info["version"] | 0 : 0;
		return v === 1 || v === 2 ? v : 0;
	},

	// ---- networking (socket.cpp, client/web/network.js) ------------------

	luanti_js_network_register_hostname__proxy: "sync",
	luanti_js_network_register_hostname__deps: ["$UTF8ToString"],
	luanti_js_network_register_hostname__sig: "vpp",
	/**
	 * @param {number} address
	 * @param {number} hostname
	 */
	luanti_js_network_register_hostname: function(address, hostname) {
		var network = Module["luantiNetwork"];
		if (network && network["_registerHostname"])
			network["_registerHostname"](UTF8ToString(address), UTF8ToString(hostname));
	},

	luanti_js_network_bind_socket__proxy: "sync",
	luanti_js_network_bind_socket__sig: "vii",
	/**
	 * @param {number} handle
	 * @param {number} port
	 */
	luanti_js_network_bind_socket: function(handle, port) {
		var network = Module["luantiNetwork"];
		if (network && network["_bindSocket"])
			network["_bindSocket"](handle, port);
	},

	luanti_js_network_send__proxy: "sync",
	luanti_js_network_send__deps: ["$UTF8ToString"],
	luanti_js_network_send__sig: "iipipi",
	/**
	 * @param {number} handle
	 * @param {number} data
	 * @param {number} size
	 * @param {number} address
	 * @param {number} port
	 */
	luanti_js_network_send: function(handle, data, size, address, port) {
		var network = Module["luantiNetwork"];
		return network && network["_send"] ?
			network["_send"](handle, data, size, UTF8ToString(address), port) : 0;
	},

	// ---- mod workshop (client/web/workshop/) ------------------------------

	// Both keep a short history as well, for a page that starts to listen
	// after the fact.
	luanti_js_lua_error__proxy: "sync",
	luanti_js_lua_error__deps: ["$UTF8ToString"],
	luanti_js_lua_error__sig: "vpp",
	/**
	 * @param {number} mod
	 * @param {number} message
	 */
	luanti_js_lua_error: function(mod, message) {
		var name = UTF8ToString(mod);
		var text = UTF8ToString(message);
		// The message starts at the raise and goes on with the traceback. The
		// line to show is the innermost one in the mod itself: a bad argument
		// is often raised further in, by the engine's builtin. Lua shortens
		// long paths from the front ("...me/web_user/.luanti/mods/x/init.lua").
		var pattern = /([^\n\t:"']*\.lua):(\d+):/g;
		/** @type {Array<{file: string, line: number}>} */
		var places = [];
		var match;
		while ((match = pattern.exec(text)))
			places.push({file: match[1].trim(), line: Number(match[2])});
		var place = places.find(function(entry) { return entry.file.includes("/" + name + "/"); }) ||
			places.find(function(entry) { return entry.file.includes("/mods/"); }) ||
			places[0] || {file: "", line: 0};
		var error = {mod: name, file: place.file, line: place.line, message: text};
		var log = Module["luantiLuaErrors"] || (Module["luantiLuaErrors"] = []);
		log.push(error);
		if (log.length > 20)
			log.shift();
		if (Module["luantiOnLuaError"])
			Module["luantiOnLuaError"](error);
	},

	luanti_js_chat_message__proxy: "sync",
	luanti_js_chat_message__deps: ["$UTF8ToString"],
	luanti_js_chat_message__sig: "vp",
	/** @param {number} text */
	luanti_js_chat_message: function(text) {
		var line = UTF8ToString(text);
		var log = Module["luantiChatLog"] || (Module["luantiChatLog"] = []);
		log.push(line);
		if (log.length > 200)
			log.shift();
		if (Module["luantiOnChatMessage"])
			Module["luantiOnChatMessage"](line);
	},

	// ---- other engine code -----------------------------------------------

	luanti_js_perf_toggle__proxy: "async",
	luanti_js_perf_toggle__sig: "v",
	luanti_js_perf_toggle: function() {
		if (Module["luantiPerfToggle"])
			Module["luantiPerfToggle"]();
	},

	luanti_js_photo__proxy: "sync",
	luanti_js_photo__deps: ["$UTF8ToString"],
	luanti_js_photo__sig: "vpip",
	/**
	 * @param {number} png
	 * @param {number} size
	 * @param {number} caption
	 */
	luanti_js_photo: function(png, size, caption) {
		var deliver = Module["luantiPhoto"];
		// A copy: the engine frees its buffer, and a File cannot be made
		// from shared memory.
		if (deliver)
			deliver(HEAPU8.slice(png, png + size), UTF8ToString(caption));
	},

	luanti_js_clip_caption__proxy: "sync",
	luanti_js_clip_caption__deps: ["$UTF8ToString"],
	luanti_js_clip_caption__sig: "vp",
	/** @param {number} caption */
	luanti_js_clip_caption: function(caption) {
		if (Module["luantiClipCaption"])
			Module["luantiClipCaption"](UTF8ToString(caption));
	},

	luanti_js_open_url__proxy: "sync",
	luanti_js_open_url__deps: ["$UTF8ToString"],
	luanti_js_open_url__sig: "ip",
	/** @param {number} url */
	luanti_js_open_url: function(url) {
		var opened = window.open(UTF8ToString(url), "_blank");
		if (opened)
			opened.opener = null;
		return opened ? 1 : 0;
	},

	luanti_js_storage_wants_opfs__proxy: "sync",
	luanti_js_storage_wants_opfs__sig: "i",
	luanti_js_storage_wants_opfs: function() {
		var storage = Module["luantiStorage"];
		return storage && typeof storage["backend"] === "function" &&
			storage["backend"]() === "opfs" ? 1 : 0;
	},
});
