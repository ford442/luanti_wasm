// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

// The browser half of CIrrDeviceSDL: the WebGL context ladder, the page state
// the browser main thread publishes, canvas sizing, offscreen presentation,
// context restore and the page's text field. CIrrDeviceSDL.cpp stays close to
// upstream IrrlichtMt and calls in here (CIrrDeviceSDL.h, CIrrDeviceSDL_web.h).

#if defined(_IRR_COMPILE_WITH_SDL_DEVICE_) && defined(_IRR_EMSCRIPTEN_PLATFORM_)

#include "CIrrDeviceSDL.h"
#include "CIrrDeviceSDL_web.h"

#include "BrowserPageState.h"
#include "IEventReceiver.h"
#include "IGUIEnvironment.h"
#include "ISceneManager.h"
#include "IVideoDriver.h"
#include "Keycodes.h"
#include "irrString.h"
#include "os.h"

#include <emscripten.h>
#include <emscripten/html5.h>
#include <emscripten/html5_webgl.h>
#include <emscripten/threading.h>

#include <atomic>
#include <cstdio>
#include <mutex>
#include <string>
#include <utility>
#include <vector>

EM_BOOL CIrrDeviceSDL::MouseUpDownCallback(int eventType, const EmscriptenMouseEvent *event, void *userData)
{
	// We need this callback so far only because otherwise "emscripten_request_pointerlock" calls will
	// fail as their request are infinitely deferred.
	// Not exactly certain why, maybe SDL does catch those mouse-events otherwise and not pass them on.
	return EM_FALSE;
}

// The page's text field (launcher-input.js) stands in for a hardware keyboard
// on touch devices: the engine says when a text box wants input, and the page
// hands back what was typed. The page calls luanti_web_text_input() on the
// browser main thread, the engine drains the queue on its own thread in run().
namespace {
enum WebTextAction { WEB_TEXT_INSERT = 0, WEB_TEXT_ENTER = 1, WEB_TEXT_ESCAPE = 2 };
std::mutex g_webTextMutex;
std::vector<std::pair<int, std::string>> g_webTextQueue;
bool g_webTextFieldShown = false;
} // namespace

void showWebTextField(bool show, const core::rect<s32> &area)
{
	if (show == g_webTextFieldShown)
		return;
	g_webTextFieldShown = show;
	MAIN_THREAD_ASYNC_EM_ASM({
		var field = Module["luantiTextInput"];
		if (typeof field === "function")
			field($0 !== 0, {x: $1, y: $2, width: $3, height: $4});
	}, show ? 1 : 0, area.UpperLeftCorner.X, area.UpperLeftCorner.Y,
		area.getWidth(), area.getHeight());
}

extern "C" {
// The page writes UTF-8 here (through Module.HEAPU8) before it calls
// luanti_web_text_input(); both run on the browser main thread only.
static char g_webTextBuffer[4096];

EMSCRIPTEN_KEEPALIVE char *luanti_web_text_buffer()
{
	return g_webTextBuffer;
}

EMSCRIPTEN_KEEPALIVE int luanti_web_text_buffer_size()
{
	return sizeof(g_webTextBuffer);
}

// action: 0 inserts the `length` bytes in the buffer, 1 is Enter, 2 is Escape.
EMSCRIPTEN_KEEPALIVE void luanti_web_text_input(int action, int length)
{
	if (length < 0 || length > (int)sizeof(g_webTextBuffer))
		length = 0;
	std::lock_guard<std::mutex> lock(g_webTextMutex);
	g_webTextQueue.emplace_back(action, std::string(g_webTextBuffer, length));
}
}

void CIrrDeviceSDL::drainWebTextInput()
{
	std::vector<std::pair<int, std::string>> queue;
	{
		std::lock_guard<std::mutex> lock(g_webTextMutex);
		queue.swap(g_webTextQueue);
	}
	for (const auto &item : queue) {
		SEvent irrevent;
		if (item.first == WEB_TEXT_INSERT) {
			if (item.second.empty())
				continue;
			core::stringw text;
			core::utf8ToWString(text, item.second.c_str());
			irrevent.EventType = EET_STRING_INPUT_EVENT;
			irrevent.StringInput.Str = &text;
			postEventFromUser(irrevent);
			continue;
		}
		const EKEY_CODE key = item.first == WEB_TEXT_ENTER ? KEY_RETURN : KEY_ESCAPE;
		os::Printer::log("Web text field", item.first == WEB_TEXT_ENTER ?
			"enter" : "escape", ELL_INFORMATION);
		for (bool down : {true, false}) {
			irrevent = SEvent();
			irrevent.EventType = EET_KEY_INPUT_EVENT;
			irrevent.KeyInput.Key = key;
			irrevent.KeyInput.PressedDown = down;
			irrevent.KeyInput.Char = 0;
			irrevent.KeyInput.Shift = false;
			irrevent.KeyInput.Control = false;
			irrevent.KeyInput.SystemKeyCode = key == KEY_RETURN ?
				SDL_SCANCODE_RETURN : SDL_SCANCODE_ESCAPE;
			postEventFromUser(irrevent);
		}
	}
}

// Page state the browser main thread publishes into shared memory from its own
// event listeners (see installBrowserPageState). The frame loop used to ask
// for these with synchronous main-thread calls (canvas layout every frame,
// visibility every frame, pointer lock on every mouse move), each of which
// blocks the application worker until the main thread gets to it. Field order
// is read by the JS in installBrowserPageState.
struct BrowserPageState
{
	std::atomic<s32> published; // publish count; 0 = not installed yet
	std::atomic<s32> css_w;
	std::atomic<s32> css_h;
	std::atomic<s32> canvas_w;
	std::atomic<s32> canvas_h;
	std::atomic<s32> hidden;
	std::atomic<s32> pointer_locked;
	std::atomic<s32> audio{irr::BROWSER_AUDIO_UNKNOWN};
};
static_assert(sizeof(std::atomic<s32>) == 4, "page state is read as Int32Array");
alignas(4) static BrowserPageState g_pageState;

int irr::getBrowserAudioState()
{
	return g_pageState.audio.load(std::memory_order_relaxed);
}

static bool browserPageStateReady()
{
	return g_pageState.published.load(std::memory_order_acquire) > 0;
}

// One synchronous hop, once per device: install listeners that republish on
// resize, layout and attribute changes of #canvas, visibility and pointer lock.
static void installBrowserPageState()
{
	if (browserPageStateReady())
		return;
	MAIN_THREAD_EM_ASM({
		var base = $0 >> 2;
		var c = Module['canvas'] || document.getElementById('canvas');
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
		window.addEventListener('resize', publish);
		document.addEventListener('visibilitychange', publish);
		document.addEventListener('pointerlockchange', publish);
		document.addEventListener('fullscreenchange', publish);
		if (c && typeof ResizeObserver !== 'undefined')
			new ResizeObserver(publish).observe(c);
		// canvas.width/height assignments reflect to the attributes.
		if (c && typeof MutationObserver !== 'undefined')
			new MutationObserver(publish).observe(c,
				{attributes: true, attributeFilter: ['width', 'height']});
		Module['luantiPublishPageState'] = publish;
		Module['luantiPublishAudioState'] = function(state) {
			Atomics.store(HEAP32, base + 7, state);
		};
		if (Module['luantiAudioState'])
			Module['luantiAudioState']();
		publish();
	}, &g_pageState);
}

// After the worker changed the canvas size itself: the observer that would
// republish runs only after the proxied resize call has already returned, so
// publish synchronously once instead of resizing twice. Resizes are rare.
static void republishBrowserPageState()
{
	if (!browserPageStateReady())
		return;
	MAIN_THREAD_EM_ASM({
		var publish = Module['luantiPublishPageState'];
		if (publish)
			publish();
	});
}

// CSS box and backing store of #canvas, so we never assign canvas.width unless
// it actually changed (that assignment resets the WebGL drawing buffer).
static bool queryCanvasLayoutSize(int *css_w, int *css_h, int *canvas_w, int *canvas_h)
{
	int cw = 0, ch = 0, bw = 0, bh = 0;
	if (browserPageStateReady()) {
		cw = g_pageState.css_w.load(std::memory_order_relaxed);
		ch = g_pageState.css_h.load(std::memory_order_relaxed);
		bw = g_pageState.canvas_w.load(std::memory_order_relaxed);
		bh = g_pageState.canvas_h.load(std::memory_order_relaxed);
	} else {
		// One main-thread hop so width/height cannot tear.
		MAIN_THREAD_EM_ASM({
			var c = Module['canvas'] || document.getElementById('canvas');
			HEAP32[$0 >> 2] = c ? (c.clientWidth | 0) : 0;
			HEAP32[$1 >> 2] = c ? (c.clientHeight | 0) : 0;
			HEAP32[$2 >> 2] = c ? (c.width | 0) : 0;
			HEAP32[$3 >> 2] = c ? (c.height | 0) : 0;
		}, &cw, &ch, &bw, &bh);
	}
	if (cw < 2 || ch < 2)
		return false;
	*css_w = cw;
	*css_h = ch;
	*canvas_w = bw;
	*canvas_h = bh;
	return true;
}

static bool browserPointerLocked()
{
	if (browserPageStateReady())
		return g_pageState.pointer_locked.load(std::memory_order_relaxed) != 0;
	EmscriptenPointerlockChangeEvent pointerlock{};
	return emscripten_get_pointerlock_status(&pointerlock) ==
			EMSCRIPTEN_RESULT_SUCCESS && pointerlock.isActive;
}

bool browserPageHidden()
{
	if (browserPageStateReady())
		return g_pageState.hidden.load(std::memory_order_relaxed) != 0;
	EmscriptenVisibilityChangeEvent visibility;
	return emscripten_get_visibility_status(&visibility) ==
			EMSCRIPTEN_RESULT_SUCCESS && visibility.hidden;
}

static void logBrowserWebGLFailure()
{
	static bool logged = false;
	if (logged)
		return;
	logged = true;
	MAIN_THREAD_EM_ASM({
		var c = Module['canvas'] || document.getElementById('canvas');
		var parent = c && c.parentElement;
		var info = ({
			found: !!c,
			connected: !!(c && c.isConnected),
			hidden: !!(c && c.hidden),
			parentHidden: !!(parent && parent.hidden),
			closestHidden: !!(c && c.closest('[hidden]')),
			width: c ? c.width : 0,
			height: c ? c.height : 0,
			clientWidth: c ? c.clientWidth : 0,
			clientHeight: c ? c.clientHeight : 0,
			innerWidth: window.innerWidth | 0,
			innerHeight: window.innerHeight | 0
		});
		console.error('Luanti: WebGL context creation failed', info);
	});
}

// Canvas was display:none in the launcher until Play. CSS size can still be
// 0x0 on the first worker hop; never hand a degenerate backing store to WebGL.
static void ensureBrowserCanvasSize(u32 *width, u32 *height)
{
	int css_w = 0, css_h = 0, canvas_w = 0, canvas_h = 0;
	if (queryCanvasLayoutSize(&css_w, &css_h, &canvas_w, &canvas_h)) {
		*width = static_cast<u32>(css_w);
		*height = static_cast<u32>(css_h);
		if (canvas_w != css_w || canvas_h != css_h) {
			emscripten_set_canvas_element_size("#canvas", css_w, css_h);
			republishBrowserPageState();
		}
		return;
	}
	int fallback_w = 0, fallback_h = 0;
	MAIN_THREAD_EM_ASM({
		HEAP32[$0 >> 2] = (window.innerWidth | 0) || 1280;
		HEAP32[$1 >> 2] = (window.innerHeight | 0) || 720;
	}, &fallback_w, &fallback_h);
	if (fallback_w < 2)
		fallback_w = 1280;
	if (fallback_h < 2)
		fallback_h = 720;
	*width = static_cast<u32>(fallback_w);
	*height = static_cast<u32>(fallback_h);
	emscripten_set_canvas_element_size("#canvas", fallback_w, fallback_h);
	republishBrowserPageState();
}

// Optional overrides from the page: Module.luantiWebGL = { major: 1|2 }.
// "major" forces a single WebGL version (used by tests and for bisecting
// driver problems); 0 or absent tries WebGL2 and then WebGL1.
static int browserWebGLForcedMajor()
{
	return MAIN_THREAD_EM_ASM_INT({
		var o = Module['luantiWebGL'];
		var m = o && o['major'] | 0;
		return (m === 1 || m === 2) ? m : 0;
	});
}

// Module.luantiWebGL.desynchronized (?desync=1): ask the browser for a
// low-latency, desynchronized canvas. Off by default: it is a hint the
// compositor may ignore, and whether it pays off here is measured per browser
// and render mode (doc/compiling/wasm.md); Module.luantiWebGLInfo.desynchronized
// reports whether it was granted.
static bool browserDesynchronized()
{
	return MAIN_THREAD_EM_ASM_INT({
		var o = Module['luantiWebGL'];
		return o && o['desynchronized'] ? 1 : 0;
	}) != 0;
}

// Which thread owns the WebGL context. Module.luantiWebGL.render (?render=):
//   "proxy"     - the browser main thread; every GL call is proxied to it and
//                 frames are presented with emscripten_webgl_commit_frame().
//   "offscreen" - this application worker, on an OffscreenCanvas of its own;
//                 GL calls are direct and frames are handed to the page as
//                 ImageBitmaps (client/web/present.js). No fallback.
//   "auto"      - offscreen if the browser can, otherwise proxy.
// Absent: the build default, WASM_RENDER_THREAD in CMake.
#ifndef LUANTI_WASM_RENDER_THREAD_DEFAULT
#define LUANTI_WASM_RENDER_THREAD_DEFAULT 2
#endif
enum BrowserRenderMode
{
	BROWSER_RENDER_PROXY = 0,
	BROWSER_RENDER_OFFSCREEN = 1,
	BROWSER_RENDER_AUTO = 2,
};

static int browserRenderMode()
{
	return MAIN_THREAD_EM_ASM_INT({
		var o = Module['luantiWebGL'];
		var r = o && o['render'];
		if (r === 'proxy')
			return 0;
		if (r === 'offscreen')
			return 1;
		if (r === 'auto')
			return 2;
		return $0;
	}, LUANTI_WASM_RENDER_THREAD_DEFAULT);
}

// Offscreen render mode. Why not transferControlToOffscreen() on #canvas: a
// transferred canvas only presents when its owning thread returns to the event
// loop, and Luanti's loop on this worker never does, so the game stayed blank.
// A worker-created OffscreenCanvas presents explicitly instead, through
// transferToImageBitmap(), and #canvas stays a normal DOM canvas for input,
// pointer lock, fullscreen and layout.
static bool g_offscreenRender = false; // application worker only
// Frames handed to the page and frames it has shown or dropped. The page
// increments the second (present.js), so it is read as an Int32Array there.
static s32 g_offscreenFramesSent = 0;
static std::atomic<s32> g_offscreenFramesAcked{0};
// One frame waiting for the display while the next is rendered. Running
// further ahead only renders frames the page then drops, and the extra GPU
// work starves the compositor (measured on SwiftShader: requestAnimationFrame
// fell from 13 Hz to 2 Hz with the worker unthrottled).
static constexpr s32 OFFSCREEN_MAX_FRAMES_IN_FLIGHT = 1;
// Safety net only: a hidden page acknowledges immediately (present.js).
static constexpr double OFFSCREEN_MAX_PRESENT_WAIT_MS = 1000.0;
// Set by luanti_debug_lose_webgl_context() from the page (tests).
static std::atomic<bool> g_debugLoseContext{false};
// Set by luanti_debug_query_webgl_attributes() from the page (tests).
static std::atomic<bool> g_debugQueryContext{false};
// After a loss, how often a new context is tried (offscreen mode). The first
// try waits a little too: a page that is itself being torn down (or a GPU
// process that is restarting) would only refuse it.
static constexpr double OFFSCREEN_REPLACE_INTERVAL_MS = 500.0;
static double g_offscreenNextReplaceAttempt = 0.0;

// Creates a WebGL context on a new OffscreenCanvas owned by the calling thread
// and registers it with Emscripten's GL library, which then dispatches GL
// calls from this thread directly instead of proxying them. Returns the
// context handle or 0.
EM_JS(int, luanti_offscreen_create_context, (int major, int width, int height,
		int alpha, int depth, int stencil, int desynchronized), {
	if (typeof OffscreenCanvas === 'undefined' ||
			typeof OffscreenCanvas.prototype.transferToImageBitmap !== 'function' ||
			typeof self.postMessage !== 'function')
		return 0;
	var attrs = {
		'alpha': !!alpha,
		'depth': !!depth,
		'stencil': !!stencil,
		'antialias': false,
		'premultipliedAlpha': true,
		'preserveDrawingBuffer': false,
		'powerPreference': 'high-performance',
		'failIfMajorPerformanceCaveat': false,
		'desynchronized': !!desynchronized
	};
	var ctx = null;
	try {
		var canvas = new OffscreenCanvas(Math.max(1, width), Math.max(1, height));
		ctx = canvas.getContext(major == 2 ? 'webgl2' : 'webgl', attrs);
	} catch (e) {
		console.warn('Luanti: OffscreenCanvas WebGL' + major + ' failed', e);
	}
	if (!ctx)
		return 0;
	// The attributes Emscripten's GL library reads back from a context.
	attrs['majorVersion'] = major;
	attrs['minorVersion'] = 0;
	attrs['enableExtensionsByDefault'] = 1;
	attrs['explicitSwapControl'] = 0;
	attrs['renderViaOffscreenBackBuffer'] = 0;
	attrs['proxyContextToMainThread'] = 0;
	return GL.registerContext(ctx, attrs);
});

// Hands the finished frame to the page. 1: posted, 0: no context, -1: lost.
EM_JS(int, luanti_offscreen_present, (void *ack_counter), {
	var ctx = GLctx;
	if (!ctx || !ctx.canvas)
		return 0;
	if (ctx.isContextLost())
		return -1;
	var bitmap = ctx.canvas.transferToImageBitmap();
	// No 'cmd' field: Emscripten's own handler for this worker ignores the
	// message, and the listener present.js adds to every worker takes it.
	// (Emscripten's "callHandler" command changed shape between releases.)
	self.postMessage({'luantiFrame': bitmap, 'luantiAck': ack_counter}, [bitmap]);
	return 1;
});

// What the browser really granted for this thread's context, as ASCII JSON
// (Module.luantiDescribeWebGL, client/web/webgl_info.js: getContextAttributes()
// and the unmasked renderer). Written to buf; returns its length, or 0 when it
// is unavailable or does not fit.
EM_JS(int, luanti_offscreen_describe_context, (int handle, char *buf, int cap), {
	var context = GL.contexts[handle];
	var describe = Module['luantiDescribeWebGL'];
	if (!context || !context.GLctx || typeof describe !== 'function')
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
});

// Resizing resets the drawing buffer, so only between frames.
EM_JS(void, luanti_offscreen_resize, (int width, int height), {
	var canvas = GLctx && GLctx.canvas;
	if (!canvas)
		return;
	width = Math.max(1, width);
	height = Math.max(1, height);
	if (canvas.width !== width || canvas.height !== height) {
		canvas.width = width;
		canvas.height = height;
	}
});

// Emscripten proxies emscripten_webgl_destroy_context() to the main thread
// unless it is built with OFFSCREENCANVAS_SUPPORT, and the main thread has no
// such context; delete the worker-owned one here, on its own thread.
EM_JS(void, luanti_offscreen_destroy_context, (int handle), {
	if (!GL.contexts[handle])
		return;
	if (GL.currentContext === GL.contexts[handle])
		GL.makeContextCurrent(0);
	GL.deleteContext(handle);
});

static void destroyBrowserWebGLContext(EMSCRIPTEN_WEBGL_CONTEXT_HANDLE handle)
{
	emscripten_webgl_make_context_current(0);
	if (g_offscreenRender)
		luanti_offscreen_destroy_context(static_cast<int>(handle));
	else
		emscripten_webgl_destroy_context(handle);
}

EM_JS(int, luanti_offscreen_context_lost, (), {
	return !GLctx || GLctx.isContextLost() ? 1 : 0;
});

EM_JS(void, luanti_offscreen_lose_context, (), {
	var ext = GLctx && GLctx.getExtension('WEBGL_lose_context');
	if (ext)
		ext.loseContext();
});

// Offscreen mode, after a context loss: the lost context can never come back
// (its webglcontextlost event would only be dispatched by this worker's event
// loop, which never runs, so nothing can call preventDefault() on it). Create
// a new context of the same WebGL version on a new OffscreenCanvas and put it
// in the place of the lost one, under the same handle, with the per-context
// state registerContext() sets up. Every GL name the engine holds is then
// dead, exactly as after a restored context in proxy mode, and
// restoreAfterContextLoss() rebuilds them. 1: replaced, 0: not possible now
// (the browser may refuse new contexts for a while after a GPU reset).
EM_JS(int, luanti_offscreen_replace_context, (int handle, int width, int height), {
	var context = GL.contexts[handle];
	var old = context && context.GLctx;
	if (!old || !old.canvas)
		return 0;
	var a = context.attributes || {};
	var ctx = null;
	try {
		var canvas = new OffscreenCanvas(Math.max(1, width), Math.max(1, height));
		ctx = canvas.getContext(context.version == 2 ? 'webgl2' : 'webgl', {
			'alpha': !!a['alpha'],
			'depth': !!a['depth'],
			'stencil': !!a['stencil'],
			'antialias': false,
			'premultipliedAlpha': true,
			'preserveDrawingBuffer': false,
			'powerPreference': 'high-performance',
			'failIfMajorPerformanceCaveat': false,
			'desynchronized': !!a['desynchronized']
		});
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
		if (typeof GL.generateTempBuffers === 'function')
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
		console.error('Luanti: could not replace the lost WebGL context', e);
		return 0;
	}
	return 1;
});

// Module.luantiWebGL.swapSleepMs: milliseconds to sleep after presenting a
// frame (0 or absent: none, only drain this thread's proxied calls).
static int browserSwapSleepMs()
{
	return MAIN_THREAD_EM_ASM_INT({
		var o = Module['luantiWebGL'];
		var ms = o && o['swapSleepMs'] | 0;
		return ms > 0 && ms <= 100 ? ms : 0;
	});
}

// Stores the context's description on the page as Module[name]. Every
// attribute in it is read back from the context now (gl.getContextAttributes(),
// see client/web/webgl_info.js), so it says what the browser granted, not what
// was asked for; only render, attempt and explicitSwap are the engine's own.
static void publishBrowserWebGLInfo(EMSCRIPTEN_WEBGL_CONTEXT_HANDLE ctx,
		const char *name, int attempt, bool explicit_swap, bool log)
{
	const char *render = g_offscreenRender ? "offscreen" : "proxy";
	// An offscreen context belongs to this thread, so ask it here and hand the
	// answer over. A proxied one belongs to the main thread, which asks itself.
	char described[1024];
	described[0] = '\0';
	if (g_offscreenRender)
		luanti_offscreen_describe_context(static_cast<int>(ctx), described,
			sizeof(described));
	const char *described_json = described[0] ? described : nullptr;
	MAIN_THREAD_EM_ASM({
		var info = null;
		var context = GL.contexts[$0];
		if ($1) {
			info = JSON.parse(UTF8ToString($1));
		} else if (context && context.GLctx && Module['luantiDescribeWebGL']) {
			info = Module['luantiDescribeWebGL'](context.GLctx);
		}
		info = info || {'version': context ? context.version : 0};
		info['render'] = UTF8ToString($2);
		info['attempt'] = $3;
		info['explicitSwap'] = !!$4;
		Module[UTF8ToString($5)] = info;
		if ($6)
			console.info('Luanti: WebGL context', JSON.stringify(info));
	}, static_cast<int>(ctx), described_json, render, attempt,
		explicit_swap ? 1 : 0, name, log ? 1 : 0);
}

// The context just created: Module.luantiWebGLInfo.
static void reportBrowserWebGLContext(EMSCRIPTEN_WEBGL_CONTEXT_HANDLE ctx,
		int attempt, bool explicit_swap)
{
	char msg[100];
	snprintf(msg, sizeof(msg), "WebGL context created (%s, attempt %d, "
		"explicitSwap=%d); see Module.luantiWebGLInfo",
		g_offscreenRender ? "offscreen" : "proxy", attempt, explicit_swap ? 1 : 0);
	os::Printer::log(msg, ELL_INFORMATION);
	publishBrowserWebGLInfo(ctx, "luantiWebGLInfo", attempt, explicit_swap, true);
}

static EMSCRIPTEN_WEBGL_CONTEXT_HANDLE createBrowserWebGLContext(
		const SIrrlichtCreationParameters &params, u32 width, u32 height)
{
	const bool desynchronized = browserDesynchronized();
	auto try_create = [&](int major_version, bool explicit_swap) {
		EmscriptenWebGLContextAttributes attributes;
		emscripten_webgl_init_context_attributes(&attributes);
		attributes.alpha = params.WithAlphaChannel;
		attributes.depth = params.ZBufferBits > 0;
		attributes.stencil = params.Stencilbuffer;
		// The offscreen back buffer is what the game renders to, so canvas
		// MSAA only costs memory; anti-aliasing is handled by the engine.
		attributes.antialias = false;
		attributes.majorVersion = major_version;
		attributes.minorVersion = 0;
		attributes.enableExtensionsByDefault = true;
		attributes.explicitSwapControl = explicit_swap;
		attributes.proxyContextToMainThread = EMSCRIPTEN_WEBGL_CONTEXT_PROXY_ALWAYS;
		attributes.renderViaOffscreenBackBuffer = true;
		attributes.failIfMajorPerformanceCaveat = false;
		// Dual-GPU laptops otherwise default to the integrated GPU.
		attributes.powerPreference = EM_WEBGL_POWER_PREFERENCE_HIGH_PERFORMANCE;
		attributes.preserveDrawingBuffer = false;
		attributes.desynchronized = desynchronized;
		return emscripten_webgl_create_context("#canvas", &attributes);
	};

	// Newest first: offscreen WebGL2 and WebGL1 on this worker (unless the
	// render mode is "proxy"), then the proxied ladder. Some drivers or
	// blocklists reject WebGL2 or refuse explicit swap control; WebGL1 (with
	// the ES2 shaders) is the last resort.
	const int forced = browserWebGLForcedMajor();
	const int mode = browserRenderMode();
	int n = 0;
	if (mode != BROWSER_RENDER_PROXY) {
		for (int major : {2, 1}) {
			n++;
			if (forced && major != forced)
				continue;
			const EMSCRIPTEN_WEBGL_CONTEXT_HANDLE ctx = luanti_offscreen_create_context(
				major, width, height,
				params.WithAlphaChannel, params.ZBufferBits > 0, params.Stencilbuffer,
				desynchronized);
			if (ctx) {
				g_offscreenRender = true;
				g_offscreenFramesSent = 0;
				g_offscreenFramesAcked = 0;
				reportBrowserWebGLContext(ctx, n, false);
				return ctx;
			}
			char msg[80];
			snprintf(msg, sizeof(msg), "Offscreen WebGL%d context creation failed", major);
			os::Printer::log(msg, ELL_WARNING);
		}
		if (mode == BROWSER_RENDER_OFFSCREEN) {
			os::Printer::log("Render mode \"offscreen\" was requested; not falling "
				"back to the proxied context", ELL_ERROR);
			return 0;
		}
	}
	g_offscreenRender = false;
	struct Attempt { int major; bool explicit_swap; };
	static const Attempt attempts[] = {
		{2, true}, {2, false}, {1, true}, {1, false},
	};
	for (const Attempt &a : attempts) {
		n++;
		if (forced && a.major != forced)
			continue;
		EMSCRIPTEN_WEBGL_CONTEXT_HANDLE ctx = try_create(a.major, a.explicit_swap);
		if (ctx) {
			reportBrowserWebGLContext(ctx, n, a.explicit_swap);
			return ctx;
		}
		char msg[80];
		snprintf(msg, sizeof(msg), "WebGL%d context creation failed (explicitSwap=%d)",
			a.major, a.explicit_swap ? 1 : 0);
		os::Printer::log(msg, ELL_WARNING);
	}
	return 0;
}

// Set from the webglcontextlost event (delivered to the thread that
// registered it). While set, nothing is presented. In proxy mode the
// restored event sets g_webglContextRestored, and SwapWindow() rebuilds the
// GL resources (restoreAfterContextLoss()); the flag is cleared only when that
// succeeds. File-level state because Emscripten cannot reliably unregister
// these handlers; there is one device per page.
static std::atomic<bool> g_webglContextLost{false};
static std::atomic<bool> g_webglContextRestored{false};
// After a successful restore: tell the page once the next frame is presented.
static bool g_notifyRestoredOnCommit = false;
// A restore failed or is not possible in this mode; wait for the next loss.
static bool g_restoreGivenUp = false;

// Module.luantiWebGL.restore (?glrestore=): "off" keeps the reload-only
// behaviour, "fail" makes every restore fail (tests). Default: restore.
enum class ContextRestoreMode { Off, On, Fail };
static ContextRestoreMode browserContextRestoreMode()
{
	const int mode = MAIN_THREAD_EM_ASM_INT({
		var o = Module['luantiWebGL'];
		var r = o && o['restore'];
		if (r === 'off' || r === false)
			return 0;
		return r === 'fail' ? 2 : 1;
	});
	return mode == 0 ? ContextRestoreMode::Off :
		mode == 2 ? ContextRestoreMode::Fail : ContextRestoreMode::On;
}

static EM_BOOL webglContextEventCallback(int eventType, const void *, void *)
{
	if (eventType == EMSCRIPTEN_EVENT_WEBGLCONTEXTLOST) {
		g_webglContextLost = true;
		g_webglContextRestored = false;
		g_restoreGivenUp = false;
		os::Printer::log("WebGL context lost; rendering paused", ELL_ERROR);
		// Returning true calls preventDefault(), which is what allows the
		// browser to later restore the context at all.
		return EM_TRUE;
	}
	if (eventType == EMSCRIPTEN_EVENT_WEBGLCONTEXTRESTORED) {
		// Textures, buffers, shaders and FBOs are gone; SwapWindow() rebuilds
		// them on this thread before anything is presented again.
		os::Printer::log("WebGL context restored", ELL_INFORMATION);
		if (g_webglContextLost)
			g_webglContextRestored = true;
		return EM_TRUE;
	}
	return EM_FALSE;
}

// Proxy mode, after webglcontextrestored: Emscripten's own state for the
// context (on the main thread, which owns it) was created on the lost one.
// Re-enable the extensions, recreate the FULL_ES2 temporary buffers and the
// OFFSCREEN_FRAMEBUFFER target that emscripten_webgl_commit_frame() blits.
static bool restoreEmscriptenContextState(EMSCRIPTEN_WEBGL_CONTEXT_HANDLE handle)
{
	return MAIN_THREAD_EM_ASM_INT({
		var context = GL.contexts[$0];
		var gl = context && context.GLctx;
		if (!gl || gl.isContextLost())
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
			if (typeof GL.generateTempBuffers === 'function')
				GL.generateTempBuffers(false, context);
			if (context.attributes && context.attributes.renderViaOffscreenBackBuffer &&
					typeof GL.createOffscreenFramebuffer === 'function')
				GL.createOffscreenFramebuffer(context);
		} catch (e) {
			console.error('Luanti: could not rebuild Emscripten WebGL state', e);
			return 0;
		}
		return 1;
	}, handle) != 0;
}

// The launcher's overlay follows the restore: "Restoring graphics…" while it
// runs, hidden after the next presented frame, or a reload button if it fails.
static void notifyPageContextRestore(int state)
{
	MAIN_THREAD_ASYNC_EM_ASM({
		var launcher = Module['luantiLauncher'];
		var name = $0 == 0 ? 'notifyContextRestoring' :
			$0 == 1 ? 'notifyContextRestored' : 'notifyContextRestoreFailed';
		if (launcher && typeof launcher[name] === 'function')
			launcher[name]();
	}, state);
}

// Offscreen mode: the worker never runs its event loop, so the context-lost
// event is never delivered; SwapWindow polls isContextLost() and tells the page
// with this instead (the launcher shows the same overlay as for the DOM event).
static void notifyPageContextLost()
{
	MAIN_THREAD_ASYNC_EM_ASM({
		var launcher = Module['luantiLauncher'];
		if (launcher && typeof launcher['notifyContextLost'] === 'function')
			launcher['notifyContextLost']();
	});
}

extern "C" {
// For tests: lose the engine's WebGL context from the page in either render
// mode (in offscreen mode the page cannot reach the context itself). Takes
// effect at the next presented frame.
EMSCRIPTEN_KEEPALIVE void luanti_debug_lose_webgl_context()
{
	g_debugLoseContext = true;
}

// For tests: read the context's attributes again, on the thread that owns it,
// into Module.luantiWebGLInfoNow (the same description as luantiWebGLInfo).
// Takes effect at the next presented frame. Lets a test compare what the
// engine published at creation with what the browser reports now, in both
// render modes (in offscreen mode the page cannot reach the context itself).
EMSCRIPTEN_KEEPALIVE void luanti_debug_query_webgl_attributes()
{
	g_debugQueryContext = true;
}
}

void CIrrDeviceSDL::destroyBrowserGraphics()
{
	// Drop GL-backed Irrlicht objects before destroying the WebGL context.
	// ~CIrrDeviceStub() runs afterward and would call glDeleteTextures on a
	// context that is already gone (GLctx undefined in Emscripten glue).
	if (GUIEnvironment) {
		GUIEnvironment->drop();
		GUIEnvironment = nullptr;
	}
	if (SceneManager) {
		SceneManager->drop();
		SceneManager = nullptr;
	}
	if (VideoDriver) {
		VideoDriver->drop();
		VideoDriver = nullptr;
	}
	if (ContextManager) {
		ContextManager->drop();
		ContextManager = nullptr;
	}

	if (Context) {
		destroyBrowserWebGLContext(
			reinterpret_cast<EMSCRIPTEN_WEBGL_CONTEXT_HANDLE>(Context));
		Context = nullptr;
	}
}

bool CIrrDeviceSDL::createBrowserWindowWithContext(u32 SDL_Flags)
{
	installBrowserPageState();
	updateSizeAndScale();
	ensureBrowserCanvasSize(&Width, &Height);

	// No SDL_GL_SetAttribute() here: the window is created without
	// SDL_WINDOW_OPENGL, so SDL never creates a context and would ignore
	// them. The context is made by createBrowserWebGLContext() below, which
	// requests alpha/depth/stencil from CreationParams itself. Anti-aliasing
	// is deliberately off on the canvas (the engine renders to an offscreen
	// target), so CreationParams.AntiAlias has no effect on the web.

	Window = SDL_CreateWindow("", SDL_WINDOWPOS_UNDEFINED,
		SDL_WINDOWPOS_UNDEFINED, Width, Height, SDL_Flags);
	if (!Window) {
		os::Printer::log("Could not create browser window", SDL_GetError(), ELL_WARNING);
		return false;
	}

	ensureBrowserCanvasSize(&Width, &Height);

	const EMSCRIPTEN_WEBGL_CONTEXT_HANDLE webgl_context =
		createBrowserWebGLContext(CreationParams, Width, Height);
	if (!webgl_context) {
		os::Printer::log("Could not create browser WebGL context", ELL_WARNING);
		logBrowserWebGLFailure();
		SDL_DestroyWindow(Window);
		Window = nullptr;
		return false;
	}
	Context = reinterpret_cast<SDL_GLContext>(webgl_context);
	if (emscripten_webgl_make_context_current(webgl_context) != EMSCRIPTEN_RESULT_SUCCESS) {
		os::Printer::log("Could not activate browser WebGL context", ELL_WARNING);
		destroyBrowserWebGLContext(webgl_context);
		Context = nullptr;
		SDL_DestroyWindow(Window);
		Window = nullptr;
		return false;
	}

	// No logAttributes() here: SDL_GL_GetAttribute resolves GL entry points
	// dynamically. Under PROXY_TO_PTHREAD + OFFSCREEN_FRAMEBUFFER those indirect
	// calls do not carry Emscripten's worker-side GL proxy context, so that
	// diagnostic query fails even though the context itself was created and made
	// current successfully. Rendering uses the normal linked GL entry points and
	// remains proxied.

	// SDL_CreateWindow probes CSS by temporarily setting the canvas to 1x1.
	// Re-apply the layout size now that the WebGL context (and offscreen FBO)
	// exist so viewport, backing store, and mouse space stay aligned.
	updateSizeAndScale();

	g_webglContextLost = false;
	g_webglContextRestored = false;
	static bool contextEventsRegistered = false;
	if (!contextEventsRegistered) {
		contextEventsRegistered = true;
		emscripten_set_webglcontextlost_callback("#canvas", nullptr, true,
			webglContextEventCallback);
		emscripten_set_webglcontextrestored_callback("#canvas", nullptr, true,
			webglContextEventCallback);
	}

	// "#canvas" is for the opengl context
	emscripten_set_mousedown_callback("#canvas", (void *)this, true, MouseUpDownCallback);
	emscripten_set_mouseup_callback("#canvas", (void *)this, true, MouseUpDownCallback);

	return true;
}

//! Once per frame, before the events: typed text, context restore, canvas size.
void CIrrDeviceSDL::beginBrowserFrame()
{
	drainWebTextInput();

	// Rebuild before this frame draws anything with the dead GL objects.
	// The restored event reaches this thread only while SwapWindow() idles,
	// i.e. after a frame has already been drawn on the revived context, so
	// also ask the context itself (one proxied query per frame, only while
	// lost).
	if (g_webglContextLost && !g_offscreenRender && !g_restoreGivenUp) {
		const auto webgl = reinterpret_cast<EMSCRIPTEN_WEBGL_CONTEXT_HANDLE>(Context);
		if (g_webglContextRestored.exchange(false) ||
				(webgl && !emscripten_is_webgl_context_lost(webgl)))
			restoreAfterContextLoss();
	}
	// Offscreen mode: nothing restores the lost context, so try a new one
	// (luanti_offscreen_replace_context()) every so often until the browser
	// grants it. SwapWindow() idles 50 ms per frame meanwhile.
	if (g_webglContextLost && g_offscreenRender && !g_restoreGivenUp &&
			emscripten_get_now() >= g_offscreenNextReplaceAttempt) {
		g_offscreenNextReplaceAttempt = emscripten_get_now() + OFFSCREEN_REPLACE_INTERVAL_MS;
		restoreAfterContextLoss();
	}

	// Align CSS size with the engine. updateSizeAndScale must not assign
	// canvas.width unless the backing store actually changed — that reset
	// clears the offscreen FBO and flickers 2D quads (HUD text).
	const u32 old_w = Width;
	const u32 old_h = Height;
	updateSizeAndScale();
	resizeBrowserSurface();
	if (VideoDriver && (old_w != Width || old_h != Height))
		VideoDriver->OnResize(core::dimension2d<u32>(Width, Height));
}

//! Offscreen mode renders to a canvas of its own, which follows the window.
void CIrrDeviceSDL::resizeBrowserSurface()
{
	if (g_offscreenRender)
		luanti_offscreen_resize(Width, Height);
}

void CIrrDeviceSDL::moveBrowserMouse(const SDL_MouseMotionEvent &motion)
{
	// Pointer-lock movementX/Y is already in CSS pixels, matching
	// Width/Height. Do not rescale by SDL window size: CreateWindow
	// often keeps a 1024×600 window while the canvas CSS box is the
	// full viewport, which multiplied yaw/pitch by ~2×.
	MouseXRel = motion.xrel;
	MouseYRel = motion.yrel;
	const bool pointer_locked = browserPointerLocked();
	if (pointer_locked || SDL_GetRelativeMouseMode()) {
		MouseX += MouseXRel;
		MouseY += MouseYRel;
	} else {
		MouseX = motion.x;
		MouseY = motion.y;
	}
}

//! A button went down: lock or unlock the pointer if the cursor asks for it.
//! True when the click did that and must not reach the game.
bool CIrrDeviceSDL::toggleBrowserPointerLock()
{
	// Handle mouselocking in emscripten.
	// When the canvas is clicked, lock the mouse-pointer if it should be invisible.
	// For security reasons this is delayed until the mouse-up event.
	// We do not pass on this event as we don't want the activation click to trigger in-game actions.
	EmscriptenPointerlockChangeEvent pointerlockStatus; // let's hope that test is not expensive ...
	if (emscripten_get_pointerlock_status(&pointerlockStatus) == EMSCRIPTEN_RESULT_SUCCESS) {
		if (CursorControl->isVisible() && pointerlockStatus.isActive) {
			emscripten_exit_pointerlock();
			return true;
		} else if (!CursorControl->isVisible() && !pointerlockStatus.isActive) {
			emscripten_request_pointerlock("#canvas", true);
			return true;
		}
	}
	return false;
}

//! CSS pixels of #canvas. False when the page has no layout yet.
bool CIrrDeviceSDL::updateBrowserSizeAndScale()
{
	int css_w = 0, css_h = 0, canvas_w = 0, canvas_h = 0;
	if (queryCanvasLayoutSize(&css_w, &css_h, &canvas_w, &canvas_h)) {
		ScaleX = 1.f;
		ScaleY = 1.f;
		// Subpixel CSS layout can report clientWidth off by 1px. Treating
		// that as a resize assigns canvas.width and clears the FBO.
		auto close = [](int a, int b) {
			return a == b || a == b - 1 || a == b + 1;
		};
		const bool engine_matches = close(css_w, (int)Width) && close(css_h, (int)Height);
		const bool backing_matches = close(canvas_w, css_w) && close(canvas_h, css_h);
		if (engine_matches && backing_matches)
			return true;
		Width = static_cast<u32>(css_w);
		Height = static_cast<u32>(css_h);
		if (backing_matches)
			return true;
		// One resize path only. SDL_SetWindowSize also assigns canvas.width,
		// so calling both would clear the drawing buffer twice.
		if (Window) {
			int window_w = 0, window_h = 0;
			SDL_GetWindowSize(Window, &window_w, &window_h);
			if (window_w != css_w || window_h != css_h)
				SDL_SetWindowSize(Window, css_w, css_h);
			else
				emscripten_set_canvas_element_size("#canvas", css_w, css_h);
		} else {
			emscripten_set_canvas_element_size("#canvas", css_w, css_h);
		}
		republishBrowserPageState();
		return true;
	}
	return false;
}

void CIrrDeviceSDL::swapBrowserWindow()
{
	// Context was created with emscripten_webgl_create_context +
	// explicitSwapControl. SDL_GL_SwapWindow does not present that path;
	// emscripten_webgl_commit_frame must blit the default framebuffer.
	if (g_webglContextLost) {
		// Nothing can be presented (and GL calls are no-ops). Idle instead of
		// spinning; the launcher overlay tells the player what happened.
		emscripten_thread_sleep(50);
		return;
	}
	const auto webgl = reinterpret_cast<EMSCRIPTEN_WEBGL_CONTEXT_HANDLE>(Context);
	if (webgl)
		emscripten_webgl_make_context_current(webgl);

	// Render pipeline steps may leave an intermediate FBO bound. Both commit
	// and transferToImageBitmap present the default framebuffer.
	if (VideoDriver)
		VideoDriver->setRenderTargetEx(nullptr, video::ECBF_NONE);

	if (g_debugQueryContext.exchange(false))
		publishBrowserWebGLInfo(webgl, "luantiWebGLInfoNow", 0, false, false);
	if (g_offscreenRender) {
		if (g_debugLoseContext.exchange(false))
			luanti_offscreen_lose_context();
		// Paced by the display; bounded so that a page that stops
		// acknowledging cannot stall the engine.
		const double wait_start = emscripten_get_now();
		while (g_offscreenFramesSent - g_offscreenFramesAcked.load(std::memory_order_acquire) >=
					OFFSCREEN_MAX_FRAMES_IN_FLIGHT &&
				emscripten_get_now() - wait_start < OFFSCREEN_MAX_PRESENT_WAIT_MS)
			emscripten_thread_sleep(0.25);
		const int presented = luanti_offscreen_present(&g_offscreenFramesAcked);
		if (presented > 0) {
			g_offscreenFramesSent++;
			if (g_notifyRestoredOnCommit) {
				g_notifyRestoredOnCommit = false;
				notifyPageContextRestore(1);
			}
		} else if (presented < 0) {
			g_webglContextLost = true;
			g_restoreGivenUp = false;
			g_offscreenNextReplaceAttempt = emscripten_get_now() + OFFSCREEN_REPLACE_INTERVAL_MS;
			os::Printer::log("WebGL context lost; rendering paused", ELL_ERROR);
			notifyPageContextLost();
		}
		// Deliver DOM input and resize callbacks queued for this thread.
		// present.js dismisses the loading shell, so no hop for that either.
		emscripten_current_thread_process_queued_calls();
		return;
	}

	const EMSCRIPTEN_RESULT rc = emscripten_webgl_commit_frame();
	if (rc != EMSCRIPTEN_RESULT_SUCCESS) {
		static bool logged = false;
		if (!logged) {
			logged = true;
			os::Printer::log("emscripten_webgl_commit_frame failed", ELL_ERROR);
		}
	} else if (g_notifyRestoredOnCommit) {
		g_notifyRestoredOnCommit = false;
		notifyPageContextRestore(1);
	}

	// commit_frame is synchronous, so the frame has already been composited
	// when it returns. What the worker still owes is its own proxied-call
	// queue: DOM input and resize callbacks registered for this thread are
	// delivered through it. Drain it without the fixed 1 ms sleep this used to
	// be (Module.luantiWebGL.swapSleepMs / ?swapsleep=N restores a sleep for
	// comparison).
	static const int swap_sleep_ms = browserSwapSleepMs();
	if (swap_sleep_ms > 0)
		emscripten_thread_sleep(swap_sleep_ms);
	else
		emscripten_current_thread_process_queued_calls();

	// Only the launcher decides when to hide the loading shell (after the
	// first gameplay frame). Do not force opacity here — that hid load
	// progress and fought prepareCompositor.
	// This hop is synchronous, so stop making it once the launcher reports
	// the shell dismissed and needs no more frames (it keeps asking until it
	// has captured the world thumbnail); it never comes back for the life of
	// the page.
	static bool loading_shell_dismissed = false;
	if (!loading_shell_dismissed) {
		loading_shell_dismissed = MAIN_THREAD_EM_ASM_INT({
			var launcher = Module["luantiLauncher"];
			if (!launcher || typeof launcher["notifyFramePresented"] !== "function")
				return 0;
			launcher["notifyFramePresented"]();
			var state = launcher["getState"]();
			return state["loadingDismissed"] && !state["frameHookWanted"] ? 1 : 0;
		});
	}
}

void CIrrDeviceSDL::restoreAfterContextLoss()
{
	const ContextRestoreMode mode = browserContextRestoreMode();
	if (mode == ContextRestoreMode::Off) {
		os::Printer::log("WebGL context restore is off (?glrestore=off); "
			"reload required", ELL_WARNING);
		g_restoreGivenUp = true;
		notifyPageContextRestore(2);
		return;
	}
	const auto webgl = reinterpret_cast<EMSCRIPTEN_WEBGL_CONTEXT_HANDLE>(Context);
	// Offscreen: a new context in place of the lost one, else try again later.
	// Proxy: the restored context, whose Emscripten state is rebuilt below.
	if (g_offscreenRender && !(webgl &&
			luanti_offscreen_replace_context(static_cast<int>(webgl), Width, Height)))
		return;

	notifyPageContextRestore(0);
	const double start = emscripten_get_now();
	bool ok = webgl && VideoDriver &&
		(g_offscreenRender || restoreEmscriptenContextState(webgl)) &&
		emscripten_webgl_make_context_current(webgl) == EMSCRIPTEN_RESULT_SUCCESS &&
		VideoDriver->recreateAfterContextLoss();
	if (mode == ContextRestoreMode::Fail) {
		os::Printer::log("WebGL restore failure forced by ?glrestore=fail", ELL_WARNING);
		ok = false;
	}
	// Lost again while rebuilding: wait for the next restored event (proxy)
	// or the next replacement (offscreen).
	if (ok && (g_offscreenRender ? luanti_offscreen_context_lost() :
			emscripten_is_webgl_context_lost(webgl))) {
		os::Printer::log("WebGL context lost again during restore", ELL_WARNING);
		return;
	}

	char msg[96];
	snprintf(msg, sizeof(msg), "WebGL context restore %s after %.0f ms",
		ok ? "succeeded" : "failed", emscripten_get_now() - start);
	os::Printer::log(msg, ok ? ELL_INFORMATION : ELL_ERROR);
	if (!ok) {
		g_restoreGivenUp = true;
		notifyPageContextRestore(2);
		return;
	}
	g_webglContextLost = false;
	g_notifyRestoredOnCommit = true;
}

void showBrowserErrorMessageBox(const char *title, const char *message)
{
	// PROXY_TO_PTHREAD runs the engine off the browser UI thread. SDL's
	// Emscripten message box ends up calling alert(), which is missing in
	// workers and aborts the process after the real error is logged.
	MAIN_THREAD_EM_ASM({
		const title = UTF8ToString($0);
		const message = UTF8ToString($1);
		const text = title + "\n\n" + message;
		console.error(text);
		if (typeof alert === "function")
			alert(text);
	}, title, message);
}

#endif
