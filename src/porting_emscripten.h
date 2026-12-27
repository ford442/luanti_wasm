// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2024-2026 The Luanti Contributors

#pragma once

#include <cstdint>
#include <string>

namespace porting {

enum class EmscriptenPersistenceReason : std::uint8_t {
	Periodic,
	Settings,
	Disconnect,
	Shutdown,
};

#ifdef __EMSCRIPTEN__

// PROXY_TO_PTHREAD must place the synchronous launcher/game stack on an
// application worker. Fail early if the browser build contract regresses.
void emscripten_validate_main_loop();
void emscripten_service_browser_frame();

// Frame clock (application worker; the page reads it through the exports in
// porting_emscripten.cpp). FpsControl::limit() reports every measured frame.
void emscripten_frame_clock_record(float dtime);
// Render scale is requested by the page and applied by the application worker.
int emscripten_requested_render_scale();
int emscripten_pipeline_render_scale();
void emscripten_set_pipeline_render_scale(int scale);
void emscripten_publish_render_scale(int scale);
void emscripten_publish_fps_limit(float fps);
void emscripten_server_step_record();

// A stall is a stretch of work that kept one engine thread from doing anything
// else. The page reads the worst one of each frame from Module.luantiPerf, so
// a long Lua callback or schematic place shows up next to the frame it
// delayed. Any thread may report; reports within one frame keep the worst.
enum class EmscriptenStallKind : std::uint8_t {
	None = 0,
	LuaCallbacks = 1,     // one batch of server Lua callbacks (runCallbacks)
	SchematicPlace = 2,   // core.place_schematic, or one slice of a sliced place
};
// A stall at or over this is logged (one warningstream line) as well.
constexpr std::uint32_t EMSCRIPTEN_SLOW_CALLBACK_US = 50'000;
void emscripten_note_stall(EmscriptenStallKind kind, std::uint32_t us);
// One whole Server::AsyncRunStep, including time spent waiting for the script
// lock that an emerge thread holds while it runs on_generated.
void emscripten_note_server_step(std::uint32_t us);
// True while the embedder asked for the frame loop to stand still
// (Module.luantiLauncher.setPaused). FpsControl::limit() then blocks.
bool emscripten_engine_paused();
// Send human-readable engine loading state to the browser launcher. Phase is a
// stable machine-readable value such as "engine", "loading", or "playing".
void emscripten_report_status(const std::string &message, int percent = -1,
		const char *phase = nullptr);
// The mod workshop in the page: a Lua error that stops a script (`message` with
// its traceback, `mod` as far as the engine knows it), and one line of the
// in-game chat without colour codes. Any thread; both wait for the page.
void emscripten_report_lua_error(const std::string &mod, const std::string &message);
void emscripten_report_chat_message(const std::string &line);

// Browser video overlay (theater Tier B). The page owns an HTML <video>; the
// engine only asks for a clip by name. `clip` is a bare file name, never a
// path or a URL: the launcher resolves it inside its own media/ directory, so
// a mod cannot point the overlay at a third-party origin. Returns false if the
// name is not acceptable.
bool emscripten_show_video_overlay(const std::string &clip,
		const std::string &title, bool loop, bool muted);
void emscripten_hide_video_overlay();

// Runtime media (client/web/runtime_media.js): files a mod asks for by id
// ("songs/around_happy_hard"), fetched by the page and written into the
// virtual filesystem at the directory named by asset-manifest.json -- never
// one the mod picks. The request is asynchronous: ask again until Ready.
enum class WebMediaState : std::uint8_t {
	Unavailable, // no page helper (an embedder replaced the shell, or not WASM)
	Ready,       // the files are in the virtual filesystem
	Loading,     // being downloaded
	Busy,        // another set is downloading; only one at a time
	Missing,     // this build does not ship it, or the server has no such file
	Failed,      // network or integrity failure (retried after a few seconds)
	Invalid,     // not a media id
};
WebMediaState emscripten_web_media_request(const std::string &id);
// Give the files back once the engine has taken the bytes. True if any were.
bool emscripten_web_media_release(const std::string &id);

// Theater Tier C spike (GH issue #29): the browser decodes a clip and hands
// back RGBA frames, which get uploaded onto a named engine texture instead of
// an HTML overlay. Deliberately capped to a single small quad while this is a
// feasibility spike, not a production path.
constexpr int VIDEO_TEXTURE_SPIKE_MAX_WIDTH = 320;
constexpr int VIDEO_TEXTURE_SPIKE_MAX_HEIGHT = 180;
constexpr int VIDEO_TEXTURE_SPIKE_MAX_FPS = 24;

// Starts decoding `clip` in the browser and republishing frames onto the
// engine texture named `texture_name` (any tile/node using that texture name
// picks it up, same as any other named texture). `width`/`height`/`fps` are
// clamped to the spike limits above. Returns false if the clip name is
// unusable or no browser-side decoder is present.
bool emscripten_start_video_texture(const std::string &clip,
		const std::string &texture_name, int width, int height, int fps);
void emscripten_stop_video_texture();

// Called once per client frame on the application worker -- the only thread
// allowed to touch ITextureSource. Returns true and fills the out params when
// a new decoded frame is waiting; `*out_pixels` points at BGRA8 data (see
// SColor.h's note on ECF_A8R8G8B8 memory order) valid until the next call.
bool emscripten_poll_video_texture_frame(std::string *out_texture_name,
		const std::uint8_t **out_pixels, int *out_width, int *out_height);

// Page input probe (Module.luantiInput, set by the launcher before callMain).
// Read once and cached. coarse_pointer mirrors matchMedia('(pointer: coarse)'),
// i.e. the primary input is a finger. Both are false/0 if the page gave no probe.
struct EmscriptenInputProbe {
	int max_touch_points = 0;
	bool coarse_pointer = false;
};
const EmscriptenInputProbe &emscripten_input_probe();

// WebGL version of the engine's context (Module.luantiWebGLInfo.version, set
// by CIrrDeviceSDL.cpp when it creates the context): 2, 1, or 0 before that
// or without one.
int emscripten_webgl_version();

// Save paths on any engine thread only record committed work. The application
// worker calls emscripten_service_persistence() while pumping frames and the
// service forwards eligible generations to the browser main thread.
void emscripten_mark_persistence_dirty(EmscriptenPersistenceReason reason,
		bool urgent = false);
void emscripten_service_persistence();

// Runtime state used by the graceful-shutdown driver. A failed sync remains
// pending because the JavaScript service retries it in the background.
bool emscripten_persistence_pending();
bool emscripten_persistence_error();
void emscripten_wait_for_persistence();

// Photo mode (client/web/capture.js). The page asks through the exports in
// porting_emscripten.cpp; the game loop reads the requests while drawing.
void emscripten_request_photo();
// True once per request: the next frame is the photo.
bool emscripten_take_photo_request();
// True while the page records a clip: frames are drawn without the HUD.
bool emscripten_is_recording();
// True once when a recording starts, to tell the page where it is.
bool emscripten_take_recording_start();
// Forget what was asked for before there was a game to show it in.
void emscripten_reset_capture();

// Frame statistics for Module.luantiPerf (client/web/perf.js). Called once per
// game loop iteration on the application worker; the frame time is the wall
// time since the previous call. The record goes into a ring in shared memory
// that the page reads directly, so this never waits on the browser main thread.
// draw_ms covers the whole scene draw including present, swap_ms the present
// (endScene/SwapWindow) alone.
void emscripten_record_frame(float draw_ms, float swap_ms,
		std::uint32_t drawcalls, std::uint32_t primitives,
		std::uint32_t mesh_queue, bool server_active);

#else

inline void emscripten_validate_main_loop()
{
}

inline void emscripten_service_browser_frame()
{
}

inline void emscripten_frame_clock_record(float)
{
}

inline bool emscripten_engine_paused()
{
	return false;
}

inline void emscripten_report_status(const std::string &, int = -1,
		const char * = nullptr)
{
}

inline bool emscripten_show_video_overlay(const std::string &,
		const std::string &, bool, bool)
{
	return false;
}

inline void emscripten_hide_video_overlay()
{
}

enum class WebMediaState : std::uint8_t { Unavailable, Ready, Loading, Busy,
	Missing, Failed, Invalid };

inline WebMediaState emscripten_web_media_request(const std::string &)
{
	return WebMediaState::Unavailable;
}

inline bool emscripten_web_media_release(const std::string &)
{
	return false;
}

constexpr int VIDEO_TEXTURE_SPIKE_MAX_WIDTH = 320;
constexpr int VIDEO_TEXTURE_SPIKE_MAX_HEIGHT = 180;
constexpr int VIDEO_TEXTURE_SPIKE_MAX_FPS = 24;

inline bool emscripten_start_video_texture(const std::string &,
		const std::string &, int, int, int)
{
	return false;
}

inline void emscripten_stop_video_texture()
{
}

inline bool emscripten_poll_video_texture_frame(std::string *,
		const std::uint8_t **, int *, int *)
{
	return false;
}

inline void emscripten_mark_persistence_dirty(
		EmscriptenPersistenceReason, bool = false)
{
}

inline void emscripten_service_persistence()
{
}

inline bool emscripten_persistence_pending()
{
	return false;
}

inline bool emscripten_persistence_error()
{
	return false;
}

inline void emscripten_wait_for_persistence()
{
}

inline void emscripten_record_frame(float, float, std::uint32_t, std::uint32_t,
		std::uint32_t, bool)
{
}

#endif

} // namespace porting
