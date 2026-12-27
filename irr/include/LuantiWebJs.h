// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

// The engine's calls into the page. Each function is JavaScript in
// client/web/library_luanti.js (linked with --js-library), which also says
// which thread runs it. `npm run typecheck` fails when a declaration here and
// the library disagree (util/wasm/check_module_contract.mjs).

#pragma once

#ifdef __EMSCRIPTEN__

#include <cstdint>

extern "C" {

// ---- irr/src/CIrrDeviceSDL_web.cpp: page state and canvas -----------------

void luanti_js_text_field(int show, int x, int y, int width, int height);
void luanti_js_install_page_state(void *state);
void luanti_js_republish_page_state();
void luanti_js_canvas_size(int *css_w, int *css_h, int *canvas_w, int *canvas_h);
void luanti_js_window_size(int *width, int *height);
void luanti_js_log_webgl_failure();
void luanti_js_show_error(const char *title, const char *message);

// ---- irr/src/CIrrDeviceSDL_web.cpp: WebGL context -------------------------

int luanti_js_webgl_forced_major();
int luanti_js_webgl_desynchronized();
int luanti_js_webgl_render_mode(int fallback);
int luanti_js_webgl_swap_sleep_ms();
int luanti_js_webgl_restore_mode();
int luanti_js_webgl_check_draws();
void luanti_js_webgl_publish_info(int handle, const char *described_json,
		const char *render, int attempt, int explicit_swap,
		const char *name, int log);
int luanti_js_webgl_restore_state(int handle);
void luanti_js_context_restore_state(int state);
void luanti_js_context_lost();
int luanti_js_frame_presented();

// Offscreen render mode: these run on the thread that owns the context.
int luanti_js_offscreen_create_context(int major, int width, int height,
		int alpha, int depth, int stencil, int desynchronized);
int luanti_js_offscreen_present(void *ack_counter);
int luanti_js_offscreen_describe_context(int handle, char *buf, int cap);
void luanti_js_offscreen_resize(int width, int height);
void luanti_js_offscreen_destroy_context(int handle);
int luanti_js_offscreen_context_lost();
void luanti_js_offscreen_lose_context();
int luanti_js_offscreen_replace_context(int handle, int width, int height);

// ---- irr/src/OpenGL/Driver.cpp ---------------------------------------------

void luanti_js_webgl_report_draw(const char *message);

// ---- src/porting_emscripten.cpp -------------------------------------------

void luanti_js_publish_thread_pool(int first);
void luanti_js_report_status(const char *message, int percent, const char *phase);
void luanti_js_persistence_request(double generation, const char *reason,
		int urgent);
int luanti_js_video_overlay_show(const char *clip, const char *title, int loop,
		int muted);
void luanti_js_video_overlay_hide();
int luanti_js_video_texture_start(const char *clip, int width, int height,
		int fps, std::uint8_t *buffer0, std::uint8_t *buffer1, int buffer_size);
void luanti_js_video_texture_stop();
int luanti_js_media_request(const char *id);
int luanti_js_media_release(const char *id);
int luanti_js_input_probe();
int luanti_js_webgl_version();
void luanti_js_lua_error(const char *mod, const char *message);
void luanti_js_chat_message(const char *text);

// ---- other engine code ----------------------------------------------------

// src/network/socket.cpp
void luanti_js_network_register_hostname(const char *address, const char *hostname);
void luanti_js_network_bind_socket(int handle, int port);
int luanti_js_network_send(int handle, const void *data, int size,
		const char *address, int port);
// src/client/game.cpp
void luanti_js_perf_toggle();
void luanti_js_photo(const void *png, int size, const char *caption);
void luanti_js_clip_caption(const char *caption);
// src/porting.cpp
int luanti_js_open_url(const char *url);
// src/database/sqlite_vfs_opfs.cpp
int luanti_js_storage_wants_opfs();

} // extern "C"

#endif // __EMSCRIPTEN__
