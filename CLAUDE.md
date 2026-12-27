# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

**luanti_wasm** is a downstream fork of [Luanti](https://github.com/luanti-org/luanti) (formerly Minetest), a C++17 voxel game engine, being ported to WebAssembly via Emscripten to run in web browsers. The primary goal is a playable singleplayer experience (main menu → create/load world → place/break blocks) that persists across page reloads.

WASM-specific code lives in `#ifdef __EMSCRIPTEN__` blocks. Native builds (Linux/Windows/macOS) must remain unchanged.

## Build Commands

### Native Build (Linux)
```bash
cmake -B build -DCMAKE_BUILD_TYPE=Debug -DRUN_IN_PLACE=TRUE -DBUILD_SERVER=TRUE
cmake --build build --parallel $(($(nproc) + 1))
```

### WASM Build (Emscripten)
```bash
# Activate Emscripten first (CI pins 6.0.3; the preset reads $EMSDK for its toolchain)
source /path/to/emsdk/emsdk_env.sh

util/wasm/build_libzip.sh            # once per SDK/EM_CACHE: libzip is required, no Emscripten port
cmake --preset Emscripten            # binaryDir is build-wasm; Release, client-only
cmake --build build-wasm --parallel $(($(nproc) + 1))
# or: npm run build
# Output: build-wasm/bin/luanti.{html,js,wasm}, asset-manifest.json, assets/*.data + launcher/PWA companions
```
Full guide: `doc/compiling/wasm.md`.

### Serve WASM Output (COOP/COEP required for pthreads/SharedArrayBuffer)
```bash
python3 util/wasm/serve.py   # serves build-wasm/bin; --directory/--bind/--port
```
Open `http://127.0.0.1:8000/luanti.html`. Don't use a plain static server.

### Tests
```bash
# C++ unit tests (native only)
./bin/luanti --run-unittests

# Lua tests
busted builtin
luacheck builtin
luacheck --config=games/devtest/.luacheckrc games/devtest

# Integration tests
./util/test_multiplayer.sh
xvfb-run ./util/test_singleplayer.sh

# WASM browser tests (Playwright 1.59.0 + Chrome; run after a WASM build)
python3 util/wasm/test_client_browser.py --browser "$(command -v google-chrome)"
python3 util/wasm/test_first_playable.py --browser "$(command -v google-chrome)"
python3 util/wasm/test_expedition_browser.py --browser "$(command -v google-chrome)"       # showcase objectives: discover, complete, reload, journal intact
python3 util/wasm/test_photo_browser.py --browser "$(command -v google-chrome)"           # photo mode: PNG without the HUD in both render modes, a clip, sharing by touch
python3 util/wasm/test_proxy_join.py --browser "$(command -v google-chrome)"             # join a native luantiserver through the proxy: join, refused origin/target, dead proxy, proxy lost mid-join (needs bin/luantiserver, npm ci --prefix util/wasm/proxy)
python3 util/wasm/test_join_launcher.py --browser "$(command -v google-chrome)"          # the same launcher contracts with a stand-in engine: seconds, no WASM build
python3 util/wasm/test_proxy_join.py --scenario public --report public.json              # the DEPLOYED page + proxy + a consenting server (LUANTI_PUBLIC_*; CI: wasm-public-proxy.yml, manual)
npm run check --prefix util/wasm/proxy -- wss://proxy.example.org/ --origin https://demo.example.org   # outside-in check of a deployed proxy
python3 util/wasm/test_exceptions_browser.py --browser "$(command -v google-chrome)"    # C++ exceptions and longjmp on every engine thread; --scenario caught|load|async|mapgen
python3 util/wasm/check_exception_model.py build-wasm   # one exception model everywhere; native: no call in a catch handler gets dropped
python3 util/wasm/test_demo_tools.py          # packaging/deploy tooling, size report, startup compare
npm run test:web                              # every util/wasm/test_*.mjs (no build needed; js.yml runs it)
node --test util/wasm/test_worlds.mjs util/wasm/test_zip.mjs  # world library; its zip codec against other tools' archives
node --test util/wasm/test_workshop.mjs       # mod workshop: mod store, import rules, Lua error parsing
node --test util/wasm/test_content.mjs        # ContentDB installs: dependencies, hostile zips, quota, per-world mods
python3 util/wasm/test_content_browser.py --browser "$(command -v google-chrome)"         # fake ContentDB + real relay: install, play, reload, offline, remove; --scenario install|refusals|norelay
python3 util/wasm/test_workshop_browser.py --browser "$(command -v google-chrome)"        # mod workshop: write, Run, place, reload; --scenario node|error|shared|cold
node --test util/wasm/test_startup.mjs        # SIMD + memory-ceiling probe logic
python3 util/wasm/test_webgl_context.py --render proxy                                   # context loss/restore, WebGL1, resize, pointer lock; also --render offscreen
python3 util/wasm/test_proxy_calls.py                                                    # do synchronous proxied calls wait? needs the SDK, no engine build; --without-fix probes a new SDK
python3 util/wasm/test_wasm_exceptions.py                                                # do both WASM_EXCEPTIONS models work? needs the SDK, no engine build; --without-fix probes a new SDK
python3 util/wasm/test_memory_probe_browser.py --browser "$(command -v google-chrome)"  # 2 GiB refused -> still starts
python3 util/wasm/test_packages_browser.py --browser "$(command -v google-chrome)"        # streamed packages + offline
python3 util/wasm/test_opfs_world_browser.py --browser "$(command -v google-chrome)"      # world SQLite on OPFS: IDBFS migration, reload, two-tab refusal, export/import
python3 util/wasm/test_service_worker_browser.py --browser "$(command -v google-chrome)" # stale-binary regression
npm ci && npm run proxy:install               # once: lint/typecheck tooling + proxy deps (typecheck also reinstalls the proxy deps itself)
npm run lint && npm run typecheck             # ESLint + tsc (checkJs, noImplicitAny; strictNullChecks on client/web) + C++/JavaScript boundary check
npm test                                      # WebSocket proxy (node --test)
```

### C++ Lint
```bash
# Configures build/, generates GenerateVersion + GenerateBuiltinFilesCpp, runs run-clang-tidy.py
CLANG_TIDY=clang-tidy-15 ./util/ci/clang-tidy.sh
```

## Architecture

### Engine Overview
Even in singleplayer, Luanti runs an internal server. The client and server communicate over a UDP-based protocol. Under Emscripten, `src/network/socket.cpp` implements `UDPSocket` in-process (loopback for the internal server) and tunnels remote traffic through a WebSocket proxy (`websocket_proxy.h` ↔ `client/web/network.js` ↔ `util/wasm/proxy/`).

```
src/
  server.cpp/h          – Server class (main server logic)
  client/               – Client-only (rendering, HUD, sound, input)
  server/               – Server-only (SAOs, bans, client interface, mod loading)
  network/              – Networking protocol; socket.cpp has the WASM WebSocket-proxy UDPSocket
  mapgen/               – Map generation algorithms
  script/cpp_api/       – C++ ↔ Lua bridge (s_*.cpp)
  script/lua_api/       – Lua-callable modules (l_*.cpp)
  database/             – SQLite3/PostgreSQL/LevelDB/Redis backends
  threading/            – pthreads wrappers; setName/bindToProcessor no-op'd for WASM
  util/                 – String, serialization, and other utilities
  porting.cpp/h         – Platform paths & abstractions; WASM returns virtual FS paths
  porting_emscripten.cpp/h  – IDBFS mount + syncfs (WASM-only)
  main.cpp              – Entry point; calls emscripten_init_filesystem() under WASM
  client/clientlauncher.cpp  – Blocking launcher loop (runs off the UI thread via PROXY_TO_PTHREAD)
  client/game.cpp       – Inner game loop
irr/                    – IrrlichtMt rendering engine (embedded CMake subproject)
builtin/                – Lua code loaded by the engine at runtime
lib/                    – Bundled third-party libraries (Lua 5.1, sha256, etc.)
games/luanti_web/       – Default game for the web demo (showcase pack + theater)
games/{flower_island,rollercoaster,log_ride,spire_tunnel}/ – Showcase games, each its own streamed WASM asset package
games/devtest/          – Development test game
client/web/             – Browser shell, launcher/PWA, network.js, persistence.js, theater/videotexture.js
util/wasm/              – serve.py, build_libzip.sh, package_demo.py, proxy/, Playwright tests
client/shaders/         – GLSL shaders (must be valid GLES2/WebGL)
```

### Key WASM Files
| File | Purpose |
|------|---------|
| `CMakePresets.json` | "Emscripten" preset (toolchain + flags) |
| `src/CMakeLists.txt` | `EMSCRIPTEN` branches (~lines 335, 548, 811); link flags and the `luanti_packages` target |
| `cmake/Modules/WasmWebFiles.cmake` | The one list of the page's files (launcher scripts, copied assets); the build writes `web-files.json` from it and `build_packages.py`/`package_demo.py`/`deploy_1ink.py` read that |
| `cmake/Modules/WasmProxyWaitFix.cmake` | Backport of an Emscripten fix (6.0.0-6.0.10 let synchronous proxied calls return early, which corrupted memory in `?render=proxy`); delete it once the pinned SDK is 6.0.11 or later |
| `cmake/Modules/WasmExceptions.cmake` | The only place the exception model's flags are written (`-DWASM_EXCEPTIONS=js\|native`), with the workaround for a 6.0.3 miscompile of native catch blocks; `util/wasm/check_exception_model.py` checks a build did not mix models |
| `util/wasm/gl_console.py` | The check every browser test that draws a world ends with: no draw without its data in the console |
| `util/wasm/packages.json`, `build_packages.py` | Source of truth for the streamed asset packages (core, one per game, songs) → `assets/<name>.<hash>.data` + `asset-manifest.json` |
| `client/web/packages.js`, `service-worker.js` | Package loader (a `--pre-js`) and the versioned, narrow service worker |
| `src/porting_emscripten.cpp/h` | IDBFS mount, persistence dirty-mark/service (`emscripten_mark_persistence_dirty()`) |
| `src/database/sqlite_vfs_opfs.cpp`, `client/web/library_opfs_vfs.js`, `storage.js` | World SQLite on OPFS: a VFS served by one I/O pthread, plus the main-thread side (migration from IDBFS, backups, crash journal) |
| `irr/src/CIrrDeviceSDL_web.cpp/h` | Browser half of the SDL device: WebGL context ladder, page state, canvas sizing, offscreen present, context restore, the page's text field |
| `src/porting.cpp` | Sets `path_share="/"`, `path_user="/home/web_user/.luanti"` under WASM |
| `src/network/socket.cpp` | Emscripten `UDPSocket` (loopback + WebSocket proxy) under `#ifdef __EMSCRIPTEN__` |
| `src/threading/thread.cpp` | No-op `setName()` / `bindToProcessor()` for Emscripten |
| `irr/include/LuantiWebJs.h`, `client/web/library_luanti.js` | Every call from C++ into the page: `extern "C"` `luanti_js_*` declarations and their `--js-library` bodies, which choose the thread (`__proxy`) |
| `client/web/zip.js` | The world library's zip codec (a `--pre-js` before `worlds.js`, no `Module`) |
| `client/web/shell.html`, `launcher*.js`, `network.js`, `persistence.js` | Page shell, launcher (one script per concern, load order in `doc/compiling/wasm-embedding.md`), proxy transport (also the pre-join `probe` and `getTimings` TCP-hop statistics), IDBFS glue |
| `client/web/launcher-config.js`, `util/wasm/write_launcher_config.py` | Hosted proxy regions. The repo file stays empty; a deployment builds with `-DLUANTI_WEB_LAUNCHER_CONFIG=<file>` (never rewrite it after the build: the service worker verifies it) |
| `client/web/emscripten-module.d.ts`, `launcher-shell.d.ts` | The `Module` contract with C++ (declare every new `Module.luanti*` here), and the launcher-internal shared state |
| `client/web/startup.js`, `build-info.js.in` | First `--pre-js`: SIMD check and shared-memory ceiling probe (hands the engine its `WebAssembly.Memory`); CMake generates the build-info half |
| `client/web/workshop/`, `launcher-workshop.js`, `util/wasm/workshop/` | Mod workshop (ES modules, downloaded only when opened) and the build of its vendored CodeMirror bundle; never edit `codemirror.js` by hand |
| `client/web/content/`, `launcher-content.js`, `util/wasm/proxy/contentdb.mjs` | "Get more games": ContentDB panel and library (downloaded only when opened); the launcher's game list, the IndexedDB store of zips and unpacking at start; the download relay |
| `client/web/theater.js` / `videotexture.js` | Showcase theater: `<video>` overlay (Tier B) / video-to-texture spike (Tier C) |
| `.github/workflows/wasm.yml` | WASM CI: build, browser smoke, first-playable gate, Cloudflare Pages deploy |
| `util/wasm/package_demo.py` | Packages a versioned, cache-safe deploy directory |
| `util/content/generate_luanti_web_textures.py` | Regenerates every `games/luanti_web` texture |

### WASM Port Status (see `wasm_porting.md` — authoritative)
- Compile, FS init, IDBFS persistence, world SQLite on OPFS, streamed asset packages (no monolithic `luanti.data`): done
- Main loop: `-sPROXY_TO_PTHREAD=1` + `-sOFFSCREEN_FRAMEBUFFER=1` (not ASYNCIFY / `emscripten_set_main_loop`)
- Networking: WebSocket proxy (`util/wasm/proxy/`, Node `ws`), not WebRTC
- Sound (Ogg/Vorbis ports, `ENABLE_SOUND=TRUE` in preset) and input/launcher: implemented
- Outstanding: deployed TLS (WSS) proxy + public-server multiplayer, cross-browser persistence acceptance

## Code Style

### C++ Conventions
- Every `.cpp`/`.h` starts with:
  ```cpp
  // Luanti
  // SPDX-License-Identifier: LGPL-2.1-or-later
  // Copyright (C) <year> <author>
  ```
- Indentation: **tabs** (width 4). No spaces in C++, CMake, Lua, or GLSL.
- Use `#pragma once` (never `#ifndef` guards).
- Use `DISABLE_CLASS_COPY(ClassName)` / `ALLOW_CLASS_MOVE(ClassName)` macros.
- Logging: `infostream`, `verbosestream`, `warningstream`, `errorstream` — never `std::cout`/`std::cerr`.
- Client-only headers: `#if !IS_CLIENT_BUILD` / `#error` guard. Server-only: `IS_SERVER_BUILD`.

### WASM Change Discipline
- Guard every WASM-specific change with `#ifdef __EMSCRIPTEN__` (C++) or `if(EMSCRIPTEN)` (CMake).
- Keep native builds working — changes to shared code must not break Linux/Windows/macOS.
- Exceptions are native Wasm (`WASM_EXCEPTIONS=native`). Inside a `catch` handler clang (Emscripten 6.0.3) turns the call that initializes a namespace-scope `thread_local` into `unreachable`, so reach one with a constructor through a function (see `ThreadLogStream` in `src/log.h`). A function that calls `setjmp` must hold no object with a destructor: it would run twice. `util/wasm/check_exception_model.py` finds both.
- No new `EM_ASM`/`EM_JS`: declare a `luanti_js_*` function in `irr/include/LuantiWebJs.h` and implement it in `client/web/library_luanti.js`. `__proxy: "sync"` waits for the browser main thread, `"async"` does not (pass no pointers), none runs on the calling thread.
- After a write under `path_user` (world save, settings, player data), call `porting::emscripten_mark_persistence_dirty(reason)`; pass `urgent = true` to skip the 10 s batching interval. It only records the write. The application worker's `emscripten_service_persistence()`, run while it pumps frames, then syncs IDBFS; before exit, also call `emscripten_wait_for_persistence()` (see `main.cpp`).

### Commit Messages
- Pull requests target `main`. Git tooling may report `master` as the main branch, but it only mirrors upstream.
- Present tense, capital first letter, ≤70 chars on first line, no trailing period.
- One logical change per branch (not `master`).

## Known Issues / Blockers

- Recent commit history is dominated by WebGL-specific bugfixes (worker context creation, black wedges when looking down, leftover-vertex-buffer triangle artifacts, a WebGL shutdown crash). The GLES2/WebGL path through IrrlichtMt's Emscripten support is still the most fragile part of the port.
- `src/threading/thread.cpp:123` — `FIXME: what if this fails, or if already locked by same thread?` in the lock-acquisition path.
- `util/wasm/deploy_1ink.py` uploads `build-wasm/bin` to test.1ink.us via storage.noahcohn.com (token via `DEPLOY_TOKEN`); CI deploys separately to Cloudflare Pages.
- Build output (`build-*/`) and `node_modules/` are git-ignored and must never be committed; the deployable client is produced by CI (`util/wasm/package_demo.py`).
- `main` is the WASM client and the base for pull requests. `master` mirrors `luanti-org/luanti` `master` and is never a PR base. Upstream syncs merge `upstream/master` into a branch off `main` (`wasm_porting.md`, "Upstream base"). Keep WASM changes guarded so merges stay clean.

## Do Not Modify Manually
- `minetest.conf.example` and `settings_translation_file.cpp` — regenerated pre-release.
- `po/*.po` / `luanti.pot` — update with `util/updatepo.sh`.
- `VERSION_MAJOR/MINOR/PATCH` in `CMakeLists.txt` — use `util/bump_version.sh`.

## Reference Docs
- `wasm_porting.md` — authoritative WASM phase plan, blocker analysis, build flag reference
- `doc/compiling/wasm.md` / `doc/compiling/wasm-embedding.md` — WASM build, smoke tests, deploy, embedding
- `docs/wasm-issues/` — roadmap issues (persistence, proxy, main loop, launcher, CI, showcase, theater)
- `grok.md` — WASM context and current priorities
- `AGENTS.md` — full Luanti contributor rules, directory structure, test strategy
- `doc/lua_api.md` — server Lua API reference
- `doc/protocol.md` — network protocol specification
- `minetest.conf.example` — all configuration options
