# Luanti Emscripten / WebAssembly Porting Guide

This document describes the current state, blockers, and step-by-step plan for building Luanti (formerly Minetest) with Emscripten to run in web browsers via WebAssembly (WASM).

---

## Table of Contents

1. [Current State](#current-state)
2. [High-Level Architecture](#high-level-architecture)
3. [Blockers & Challenges](#blockers--challenges)
4. [Step-by-Step Implementation Plan](#step-by-step-implementation-plan)
5. [Build Instructions (Target)](#build-instructions-target)
6. [Files Requiring Changes](#files-requiring-changes)
7. [Dependency Notes](#dependency-notes)
8. [Networking Deep Dive](#networking-deep-dive)
9. [File System Strategy](#file-system-strategy)
10. [Rendering & Shaders](#rendering--shaders)
11. [Testing Strategy](#testing-strategy)
12. [Appendix: Useful Emscripten Flags](#appendix-useful-emscripten-flags)

---

## Current State

### What Already Works

This section is a summary; the numbered sections below are the detail, and
`src/CMakeLists.txt` (the `if(EMSCRIPTEN)` branch) and `CMakePresets.json` are
the authority on flags.

- **Build:** `cmake --preset Emscripten` (Release, client only, `build-wasm`)
  with the pinned Emscripten 6.0.3 emits `luanti.{html,js,wasm}`. Two more
  presets share its configuration: `EmscriptenDebug` (`build-wasm-debug`) and
  `EmscriptenProfile` (RelWithDebInfo, `build-wasm-profile`). See "Appendix:
  Flag Matrix".
- **Exceptions:** C++ `throw`/`catch` (every Lua `pcall` and error) and C
  `setjmp` are native WebAssembly ones by default ("Exception model").
- **Main loop:** `-sPROXY_TO_PTHREAD=1` with `-sOFFSCREEN_FRAMEBUFFER=1`; the
  synchronous launcher, menu and game run on an application worker. No
  Asyncify and no `emscripten_set_main_loop`.
- **Rendering:** WebGL2 then WebGL1 through a context ladder, in two render
  modes (`offscreen` by default through `auto`, `proxy` as the fallback),
  with context-loss handling and an in-place restore in both modes ("Render
  thread", "Context restore"). Post-processing and mipmaps are on by default
  on WebGL2 ("Post-processing").
- **Memory:** 256 MiB initial and 2 GiB + 64 KiB maximum. A browser that
  refuses that ceiling gets 1 GiB or 512 MiB from the same binary
  ("Heap ceiling probe").
- **Assets:** streamed, content-addressed packages (`core`, one per game) from
  `util/wasm/packages.json`; no `--preload-file` and no monolithic
  `luanti.data`. Songs are runtime media ("File System Strategy").
- **Persistence:** IDBFS mounted at `/home/web_user/.luanti`, synced after
  `emscripten_mark_persistence_dirty()` records a write. World databases are in OPFS through a SQLite
  VFS ("Read-Write User Data"). A world library handles create, rename,
  duplicate, delete, `.luantiworld` export and import, and share links.
- **Networking:** in-process loopback for the internal server; remote servers
  through the WebSocket proxy in `util/wasm/proxy/` (not WebRTC).
- **Sound and input:** OpenAL with Ogg/Vorbis (`ENABLE_SOUND=TRUE` in the
  preset); keyboard, mouse look and pointer lock, text input, touch defaults.
- **Launcher:** a browser shell in `client/web/`, one script per concern, with
  the `Module` contract with C++ declared in `emscripten-module.d.ts`
  (`doc/compiling/wasm-embedding.md`).
- **CI:** `.github/workflows/wasm.yml` builds with the pinned SDK, runs each
  Chrome test (the first-playable gate among them) as its own job on that
  build, and deploys the default branch to Cloudflare Pages.
- **Inherited:** IrrlichtMt already had partial Emscripten support
  (`irr/src/CMakeLists.txt` sets `_IRR_EMSCRIPTEN_PLATFORM_`;
  `CIrrDeviceSDL.cpp` has the pointer-lock and event handling; GLES2 is the
  default; the SDL2 device backend is used).

### Remaining Work

- The proxy is hardened for public exposure (connection caps, shared rate limit, Origin and port/server-list allowlists, health and metrics, Docker + Caddy recipe), has an outside-in deployment check (`npm run check`), and the launcher probes it before starting the engine. The public acceptance test and its manual workflow exist. A deployed TLS proxy, the acceptance run against a consenting public server, and the first join-to-first-position / head-of-line measurement (`util/wasm/proxy/README.md`) are still outstanding.
- Full world persistence acceptance across Chrome/Edge/Firefox is outstanding (the world library test runs in Firefox as a non-gating CI step).
- Touch-only play and gamepad delivery are checked on Chrome device emulation (`util/wasm/test_touch_input.py`); hit targets and the soft keyboard covering the text field still need a real phone.
- Some CI steps are non-gating: the frame-time benchmark, the allocator trial and the world library in Firefox. Some older numbers under "Appendix: Flag Matrix" (heap probe, allocator) were measured locally on Emscripten 3.1.61, not on the pinned 6.0.3.
- Performance follow-ups are listed under "Not yet done".

### Upstream base

`main` is the WASM client. The fork's `master` mirrors
`luanti-org/luanti` `master` and is never a pull request base. Upstream syncs
are merges (not rebases) of `upstream/master` into a branch off `main`.

- **Current merge-base:** `3c632c0b6` ("Set mapblock meshgen margin to 1",
  2026-11-25). `git merge-base main upstream/master` prints it until the next
  sync. `git rev-list --count upstream/master..main` counts only the fork's
  own commits.
- **Previous merge-base:** `0e1414682` ("Fix high resolution hotbar
  scrolling", 2026-10-14). The 2026-11 sync brought in 142 upstream commits.
- **Conflicts in the 2026-11 sync**, for the next one:
  - `src/client/client.cpp`: upstream calls `updateStaticLighting()` before
    it takes mesh results. The Emscripten app-thread meshing
    (`wasm_mesh_app_thread_items`) runs after that call, so its meshes use the
    new light curve.
  - `src/network/clientpackethandler.cpp`: upstream ACKs a block when it
    arrives, not when it is meshed. `addUpdateMeshTaskWithEdge()` lost its
    `ack_to_server` argument. Passing the old `true` now sets `urgent`
    instead.
  - `src/client/game.cpp`: upstream sets the light curve in
    `Client::updateStaticLighting()` (#16697). The old `set_light_curve()`
    call before the game loop is gone, because it would overwrite a curve the
    server sent.
  - `src/client/mesh_generator_thread.cpp` (no textual conflict):
    `QueuedMeshUpdate::ack_list` became `epoch`, so the fork's
    `processOneUnlocked()` copies `epoch` the same way
    `MeshUpdateWorkerThread::doUpdate()` does.

---

## High-Level Architecture

Luanti is a C++17 client-server engine. Even singleplayer runs an internal server and communicates over a UDP-based network protocol. Key subsystems relevant to WASM:

```
┌─────────────────────────────────────────┐
│  Browser (WASM + WebGL)                 │
│  ┌─────────────────────────────────────┐│
│  │  Luanti Client (C++17 → WASM)       ││
│  │  ┌─────────┐ ┌─────────┐ ┌────────┐ ││
│  │  │Rendering│ │  Game   │ │  GUI   │ ││
│  │  │(Irrlicht│ │  Loop   │ │        │ ││
│  │  │  + GLES2│ │         │ │        │ ││
│  │  └────┬────┘ └────┬────┘ └───┬────┘ ││
│  │       │           │          │      ││
│  │  ┌────┴───────────┴──────────┴────┐ ││
│  │  │  Internal Server (same binary)  │ ││
│  │  │  - Lua scripting                │ ││
│  │  │  - Mapgen (SQLite3)             │ ││
│  │  └─────────────────────────────────┘ ││
│  └─────────────────────────────────────┘│
└─────────────────────────────────────────┘
```

For a first WASM port, the simplest approach is to keep the internal server model but replace or bridge the UDP socket layer.

---

## Blockers & Challenges

### 1. Networking — THE BIGGEST BLOCKER

Luanti uses **raw UDP sockets** for all client-server communication (including singleplayer). Browsers **cannot do UDP**.

**Used in:**
- `src/network/socket.cpp` — `socket()`, `bind()`, `sendto()`, `recvfrom()`, `poll()`
- `src/network/address.cpp` — `getaddrinfo()`, `inet_ntop()`, `inet_pton()`
- `src/network/connection.cpp` — Reliable-UDP implementation, packet fragmentation, congestion control

**Options:**

| Approach | Pros | Cons |
|----------|------|------|
| **WebRTC DataChannels** | UDP-like, low latency, supported in all modern browsers | Complex signaling required; Luanti protocol would need STUN/TURN or a signaling server |
| **WebSockets** | Simple, widely supported | TCP-only; changes game feel (head-of-line blocking); requires proxy server or protocol rewrite |
| **WebTransport** | Modern UDP-like API | Still emerging; not universally supported; requires HTTP/3 server |
| **In-process loopback** | No browser transport overhead for singleplayer | Does not reach remote servers |

**Implemented MVP:** Keep singleplayer UDP in an in-process queue and route only
remote IPv4 destinations through a versioned WebSocket-to-UDP proxy. This leaves
Luanti's reliable-UDP layer unchanged and works in current browsers. It adds one
TCP/WebSocket hop, so head-of-line blocking and proxy placement still affect
latency. See `docs/wasm-issues/02-websocket-proxy-networking.md`.

### 2. Main Game Loop

Luanti uses blocking `while` loops:

```cpp
// src/client/clientlauncher.cpp
while (m_rendering_engine->run() && !*kill) { ... }

// src/client/game.cpp
while (m_rendering_engine->run()) { ... }
```

Browsers require yielding control to the event loop. A blocking loop freezes the page.

**Options:**
- **`-sASYNCIFY`**: Emscripten can automatically transform the binary to yield at `emscripten_sleep()` calls. Easy but has significant runtime overhead and binary size cost.
- **`emscripten_set_main_loop()`**: Refactor the game loop into a callback function. This is the cleanest approach but requires restructuring `ClientLauncher::run()` and `Game::run()`.
- **`-sPROXY_TO_PTHREAD`**: Run the main application on a web worker thread. Allows blocking code but requires `SHARED_MEMORY` and has compatibility constraints.

**Implemented MVP:** Use `PROXY_TO_PTHREAD` with an offscreen framebuffer so the full
synchronous launcher/menu/game lifecycle runs on an application worker. Keep a
complete `emscripten_set_main_loop()` state-machine conversion as a measured
follow-up if worker-side canvas stalls remain.

### 3. Threading

Luanti uses `std::thread` via `src/threading/thread.cpp` and `std::mutex`, `std::condition_variable`, etc.

Emscripten supports pthreads, but:
- Requires `-pthread` at compile AND link time
- Requires `-sSHARED_MEMORY=1`
- Requires the hosting page to send `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` headers
- Some pthread APIs are missing or limited (`pthread_setaffinity_np`, `pthread_setname_np` on some platforms)

**Files to modify:**
- `src/threading/thread.cpp` — `setName()`, `bindToProcessor()` need `__EMSCRIPTEN__` fallbacks

### 4. File System

Luanti expects a POSIX/Windows file system with directories like:
- `builtin/` (engine Lua)
- `games/` (games like devtest)
- `mods/`
- `textures/`
- `worlds/` (save data)
- `minetest.conf`
- `debug.txt`

Emscripten provides virtual file systems:
- **MEMFS**: In-memory, lost on refresh
- **IDBFS**: Persists to IndexedDB, but must be explicitly synced
- **WORKERFS**: Read-only access to files dropped by user
- **NODEFS**: Only for Node.js

**Strategy:**
1. At build time, use `--preload-file` or `--embed-file` to bundle read-only assets (`builtin/`, `games/devtest/`, `textures/`, `fonts/`)
2. At runtime, mount an `IDBFS` on `/home/web_user/.luanti/` for `worlds/`, `minetest.conf`, and `debug.txt`
3. Hydrate with `FS.syncfs(true)` from the `Module.preRun` bootstrap before `main()`
4. Submit committed saves to the serialized `FS.syncfs(false)` service
5. Keep world SQLite databases in OPFS through a VFS whose I/O never touches the browser main thread ("Read-Write User Data")

**Files to modify:**
- `src/filesys.cpp` — Path logic, directory listing
- `src/porting.cpp` — `path_share`, `path_user`, `path_cache` determination
- `src/main.cpp` — Initial FS setup

### 5. Build System

The CMake build assumes native targets. Key issues:

- `src/CMakeLists.txt` line 283: `find_package(Threads REQUIRED)` — works with Emscripten pthreads but needs flag propagation
- `src/CMakeLists.txt` lines 287-352: Platform library linking (`ws2_32`, `winmm`, `dl`, `rt`, `iconv`, `android`) — needs an `EMSCRIPTEN` branch
- `src/CMakeLists.txt` line 601: `CMAKE_CROSSCOMPILING` sets executable output to `build/bin` — okay, but install logic needs to output `.js`/`.wasm`/`.html`
- `src/CMakeLists.txt` lines 1003-1074: Windows DLL installation logic — irrelevant, needs skipping
- `irr/src/CMakeLists.txt` line 163: `find_library(EGL_LIBRARY NAMES EGL)` — Emscripten provides EGL via `-sEGL_LIBRARY` or system libs

---

## Step-by-Step Implementation Plan

### Phase 0: Preparation & Tooling

1. **Install Emscripten SDK** (emsdk) and verify with `emcc --version`
2. **Build or obtain Emscripten ports** for dependencies:
   - Lua 5.1 (or LuaJIT if WASM support works)
   - GMP
   - JsonCPP
   - SQLite3
   - ZLIB
   - Zstd
   - Freetype
   - SDL2 (use Emscripten's built-in: `-sUSE_SDL=2`)
   - Optionally: OpenAL (Emscripten provides one; the build uses `find_package(OpenAL)`)
3. **Create a CMake toolchain file** or Emscripten preset in `CMakePresets.json`

### Phase 1: CMake & Compilation (Client Only, No Network)

Goal: Get `luanti` to compile and link as a `.js` + `.wasm` blob, even if it crashes at runtime.

1. **Create `cmake/Modules/EmscriptenOptions.cmake`** or modify `src/CMakeLists.txt`:
   - Add `elseif(EMSCRIPTEN)` branch alongside `WIN32`, `APPLE`, `UNIX`
   - Set `PLATFORM_LIBS` to Emscripten-specific libs
   - Disable `ENABLE_SOUND`, `ENABLE_CURL`, `ENABLE_GETTEXT`, `ENABLE_CURSES`
   - Disable PostgreSQL, LevelDB, Redis backends (keep SQLite3 only)
   - Disable `BUILD_SERVER`
   - Disable `BUILD_UNITTESTS` (re-enable later)
   - Set `ENABLE_GLES2=TRUE`, `ENABLE_OPENGL=FALSE`, `ENABLE_OPENGL3=FALSE`
   - Add Emscripten linker flags for SDL2, FS, memory, threading

2. **Patch `irr/src/CMakeLists.txt`**:
   - Ensure `ENABLE_WEBGL1` stays `FALSE` (broken upstream)
   - Ensure `ENABLE_GLES2` is `TRUE`
   - Verify SDL2 detection works with Emscripten's SDL2 port

3. **Patch `src/CMakeLists.txt`**:
   - Wrap Windows-specific resource compilation (`winresource.rc`) in `if(WIN32)` only
   - Wrap `sockets_init()` call or make it a no-op for Emscripten
   - Adjust `EXECUTABLE_OUTPUT_PATH` if needed
   - Remove or guard `CreateLegacyAlias` (symlinks don't exist on Emscripten FS)

4. **Use the browser `UDPSocket` transport in `src/network/socket.cpp`:**
   - Deliver loopback packets through a shared-memory queue for the internal
     singleplayer server.
   - Submit remote packets to `client/web/network.js`, which connects to the
     configured WebSocket-to-UDP proxy.
   - Register Emscripten's synthetic DNS addresses from `Address::Resolve()` so
     the proxy resolves the original hostname.

5. **Patch `src/porting.cpp` and `src/porting.h`**:
   - Add `__EMSCRIPTEN__` includes where needed
   - Implement `path_share` and `path_user` to point to virtual FS paths
   - Stub out `signal_handler_killstatus()` (SIGINT doesn't apply)
   - Stub out `secure_rand_fill_buf()` if needed, or use `getrandom` via Emscripten

6. **Patch `src/threading/thread.cpp`**:
   - Add `#ifdef __EMSCRIPTEN__` fallbacks for `setName()` (no-op) and `bindToProcessor()` (return false)

7. **Build and iterate** until linking succeeds.

### Phase 2: File System & Asset Bundling

Goal: The game can load its Lua builtins, textures, and fonts; save data goes to IDBFS.

1. **Bundle read-only assets** at link time:
   ```bash
   --preload-file ${CMAKE_SOURCE_DIR}/builtin@/builtin
   --preload-file ${CMAKE_SOURCE_DIR}/games/devtest@/games/devtest
   --preload-file ${CMAKE_SOURCE_DIR}/textures@/textures
   --preload-file ${CMAKE_SOURCE_DIR}/fonts@/fonts
   --preload-file ${CMAKE_SOURCE_DIR}/client/shaders@/client/shaders
   --preload-file ${CMAKE_SOURCE_DIR}/clientmods@/clientmods
   ```
   Or use `--embed-file` if you want them inside the `.wasm` binary.

2. **Mount and hydrate IDBFS before `main()`.**
   `client/web/persistence.js` is linked as `--pre-js`. Its `Module.preRun`
   callback holds a run dependency until `FS.syncfs(true)` succeeds, then creates
   the writable user directories. A startup storage failure intentionally keeps
   `main()` gated. See `docs/wasm-issues/01-persistence-mvp.md` for the runtime
   state contract and error behavior.

3. **Set default paths** in `src/porting.cpp`:
   - `path_share = "/"` (or wherever preloaded files are mounted)
   - `path_user = "/home/web_user/.luanti"`

4. **Service committed saves.** Engine save paths record atomic dirty
   generations. The application-worker frame pump submits them to the
   single-flight JavaScript `FS.syncfs(false)` service, with urgent disconnect,
   shutdown, and page lifecycle requests.

### Phase 3: Async Main Loop

Goal: The game renders without freezing the browser tab.

**Implemented MVP:** link with `-sPROXY_TO_PTHREAD=1` and
`-sOFFSCREEN_FRAMEBUFFER=1`. Luanti's synchronous launcher, menu, gameplay,
server-start, and shutdown stacks run away from the browser UI thread while the
SDL/EGL GL calls are proxied to the browser-owned canvas. Direct OffscreenCanvas
transfer is not enabled because it conflicts with that context-creation path in
Emscripten 6.0.3. No Asyncify or native behavior changes are required.

`porting::emscripten_validate_main_loop()` enforces this build contract at
startup. Every `RenderingEngine::run()` call services browser-platform work;
this currently submits persistence dirty generations. During final durable
shutdown, only the application worker waits, so the browser can keep showing
storage state and completing IndexedDB callbacks.

This architecture keeps the page and launcher overlays responsive during
engine work. A single long Lua callback can still stall the game canvas on the
application worker. If profiling proves that boundary unacceptable, the
follow-up is a complete `ClientLauncher` + `GUIEngine` + `Game` lifecycle state
machine for `emscripten_set_main_loop()`, not a gameplay-loop-only extraction.
See `docs/wasm-issues/03-async-main-loop.md` for the contract and focused browser
smoke.

### Phase 4: WebSocket Proxy Networking

Goal: Join native Luanti servers without changing those servers.

**Implemented transport:** The Emscripten `UDPSocket` branch presents the same
blocking interface used by `Connection`. Remote packets cross the browser main
thread through `client/web/network.js`, use a 12-byte destination/source header
over WebSocket, and are forwarded by the self-hostable Node server under
`util/wasm/proxy/`. The generated shell and `?proxy=` query parameter configure
the URL. IPv6 is intentionally rejected for this MVP.

The remaining phase gate is deployed acceptance: serve the built client with
COOP/COEP, deploy the proxy behind WSS near the test server, join by hostname,
and validate at least ten minutes of movement and chat. The proxy's shell status
and `Module.luantiNetwork.getState()` expose link RTT and packet counters.

**Browser join test (127.0.0.1):** `util/wasm/test_proxy_join.py` drives the
launcher's Join server form against a native `luantiserver` through the real
proxy: PROXY OK handshake, `TOCLIENT_HELLO`, the world, and a chat line typed in
the browser arriving in the server log; a refused origin and a dead proxy each
produce their own launcher message (`Module.luantiLauncher.getState().proxy`).
The `wasm` workflow runs it. It also covers a refused target, a proxy lost
mid-join and the join timeline; `util/wasm/test_join_launcher.py` runs the same
launcher contracts without the build. It does not cover TLS, a remote host, the
ten-minute soak above, or whether a proxy is safe to publish, so the
"Public-server browser play acceptance" box below stays open until a deployed
run is recorded. That run is `test_proxy_join.py --scenario public` (manual
workflow `wasm-public-proxy.yml`, recipe in `util/wasm/proxy/README.md`).

Two defects were found by writing it. A browser cannot read the HTTP status of a
refused WebSocket upgrade (close code 1006, no reason), so the proxy now refuses
an origin or a full table with a tagged close frame instead of a 403/429/503
(util/wasm/proxy/README.md, "Close reasons"). And `UDPSocket::Send` treated every
127.x destination as in-process, so a server on the player's own machine (the
proxy's documented default target, `127.0.0.1:30000`) was dropped instead of
sent to the proxy; only ports an in-process socket has held are in-process now.
A third came from the refused-target scenario: the transport reset its retry
delay on a successful handshake, but a proxy refuses a target after the
handshake, so the page redialled once a second without end
(`client/web/network.js`, `STABLE_LINK_MS`).

### Phase 5: Sound

Goal: In-game audio works.

- **Implemented:** OpenAL and Vorbis. `src/CMakeLists.txt` finds OpenAL with `find_package(OpenAL)` (there is no `-sUSE_OPENAL` flag) and passes `-sUSE_OGG=1 -sUSE_VORBIS=1` when sound is enabled; `ENABLE_SOUND=TRUE` is set by the preset.
- `EmscriptenDependencies.cmake` prepares `ogg` and `vorbis` ports and registers static library cache paths.
- Browser autoplay unlock: `client/web/audio_unlock.js` (a `--pre-js`) owns the OpenAL contexts, and `launcher-input.js` resumes them on user interactions.
- Threaded OpenAL audio pipeline runs seamlessly via Emscripten pthreads.

### Phase 6: Input & Browser Integration

Goal: Keyboard, mouse, touch, and gamepad work correctly in the browser.

1. **Mouse capture:**
   - SDL2 on Emscripten handles `SDL_SetRelativeMouseMode()` → calls `emscripten_request_pointerlock()`
   - Already partially handled in `irr/src/CIrrDeviceSDL_web.cpp`
   - Test and verify pointer-lock behavior when clicking into the canvas

2. **Touch controls:**
   - Luanti has touch controls for Android (`src/gui/touchcontrols.cpp`)
   - These may work out-of-the-box or need minor adjustments for browser touch events

3. **Keyboard:**
   - SDL2 maps browser key events to SDL keycodes
   - Verify that text input (`SDL_StartTextInput`) works for chat

4. **Fullscreen:**
   - Use `emscripten_request_fullscreen()` or SDL's fullscreen toggle

The MVP web experience now lives in `client/web/`. It holds `main()` with
`Module.noInitialRun` until the core asset package and IDBFS startup complete, then calls
the exported Emscripten `callMain` once with validated launcher arguments. It
includes local/direct launch flows, an opt-in public server list, deployment-
configured WSS regions, real engine loading status, deep links, sharing,
fullscreen/pointer-lock affordances, a runtime console, and release-scoped PWA
caching. See `doc/compiling/wasm-embedding.md` for the supported iframe contract.

Touch-only gameplay uses the engine's touch HUD (dig/place buttons, drag to
look) and a page text field for chat and formspecs; see "Touch, soft keyboard
and gamepad" in `doc/compiling/wasm-embedding.md`. Pause/unpause is
`Module.luantiLauncher.setPaused(bool)`: it writes one atomic flag in shared
memory that `FpsControl::limit()` honours on the application worker, so it
cannot race the synchronous `callMain` lifecycle (see
`doc/compiling/wasm-embedding.md`).

The simulation clock is the measured frame time on every loop (game, connect
and media receive), limited by `fps_max`, or by `fps_max_unfocused` while the
tab is hidden (`CIrrDeviceSDL::isWindowFocused()` is false then). The first
measured values are logged as `Frame clock: dtime=… ms`; verify with
`util/wasm/test_frame_clock.py`.

### Phase 7: Polish & Optimization

1. **Memory tuning:** done. `-sINITIAL_MEMORY` is 256 MiB and
   `-sMAXIMUM_MEMORY` is 2 GiB + 64 KiB (`WASM_INITIAL_MEMORY` /
   `WASM_MAXIMUM_MEMORY` in `src/CMakeLists.txt`), with
   `-sALLOW_MEMORY_GROWTH=1`; `client/web/startup.js` falls back to 1 GiB or
   512 MiB when the browser refuses the ceiling ("Heap ceiling probe").

2. **Binary size:** the Release link runs Binaryen `-O3` ("Which `-O` applies
   where"); sizes are logged on every CI run ("Download sizes"). The output is
   deliberately not `-sMODULARIZE=1` / `-sEXPORT_NAME`: `luanti.html` owns the
   page and the `Module` object, and the `--pre-js` files are classic scripts.
   Not done: shipping a second `wasm-opt` pass.

3. **Asset loading:** done, not with `--preload-file`. Content-addressed
   packages are streamed by `client/web/packages.js` ("File System Strategy").

4. **CI/CD:** done. `.github/workflows/wasm.yml` installs the pinned emsdk,
   builds, runs the browser tests and deploys the default branch to Cloudflare
   Pages (`doc/compiling/wasm.md`).

---

## Build Instructions

The checked-in Emscripten preset is now the supported build path:

```bash
source /path/to/emsdk/emsdk_env.sh
cmake --preset Emscripten
cmake --build build-wasm --parallel 2
python3 util/wasm/serve.py
```

Then open `http://127.0.0.1:8000/luanti.html`. The server helper sends the
COOP/COEP headers required by pthreads and shared WebAssembly memory. See
`doc/compiling/wasm.md` for the pinned SDK revision, emitted files, browser
smoke, Cloudflare Pages deployment, cache strategy, and troubleshooting.

---

## Files Requiring Changes

### CMake / Build
- `CMakeLists.txt` — Packaging (`CPACK_GENERATOR`), executable suffixes
- `src/CMakeLists.txt` — Platform libs, install rules, `find_package` logic, Emscripten branch
- `irr/src/CMakeLists.txt` — SDL2 detection for Emscripten, EGL library finding
- `cmake/Modules/*.cmake` — Possibly new `FindEmscriptenLua.cmake`, etc.

### Platform Abstraction
- `src/porting.cpp` — Paths, signals, `secure_rand_fill_buf()`, `get_sysinfo()`, `getTimeNs()`
- `src/porting.h` — `sleep_ms()`, `sleep_us()` macros (already work, but verify)
- `src/porting_emscripten.cpp/h` — dirty generations and application-thread persistence service
- `client/web/persistence.js` — pre-main hydration, IDBFS sync serialization, retries, and public API
- `src/database/sqlite_vfs_opfs.cpp/h`, `client/web/library_opfs_vfs.js` — SQLite VFS on OPFS sync access handles, served by one I/O pthread
- `client/web/storage.js` — main-thread OPFS access for the world library: backend choice, migration helpers, crash journal, backups
- `client/web/shell.html` — generated-shell persistence status and sticky errors

### File System
- `src/filesys.cpp` — `GetDirListing()`, `CreateDir()`, `RemoveDir()`, `CopyFile()`, `DeleteSingleFile()`

### Networking
- `src/network/socket.cpp` — Stub or replace UDP socket implementation
- `src/network/socket.h` — Interface is fine
- `src/network/address.cpp` — `Resolve()` may need localhost-only fallback
- `src/network/connection.cpp` — May need `#ifdef __EMSCRIPTEN__` guards around raw socket assumptions
- **NEW:** `src/network/websocket_socket.cpp/h` — Optional WebSocket transport
- **NEW:** `src/network/webrtc_transport.cpp/h` — Optional WebRTC DataChannel transport

### Threading
- `src/threading/thread.cpp` — `setName()`, `bindToProcessor()`

### Main Loop & Entry Point
- `src/main.cpp` — Submit the urgent final persistence generation on graceful shutdown
- `src/porting_emscripten.cpp/h` — Enforce and service the worker-main contract
- `src/client/renderingengine.h` — Service browser-platform work once per frame
- `src/client/clientlauncher.cpp`, `src/gui/guiEngine.cpp`, `src/client/game.cpp` — Preserve synchronous lifecycle under `PROXY_TO_PTHREAD`; a complete state-machine conversion remains optional follow-up work

### Rendering
- `src/client/renderingengine.cpp/h` — Verify GLES2 context creation
- `src/irrlicht_changes/` — Any patches may need Emscripten guards
- `client/shaders/` — Test shaders under WebGL/GLES2 constraints (no `GL_QUADS`, limited texture formats, etc.)

### Sound
- `src/sound/sound_openal.cpp` — Test with Emscripten's OpenAL port or stub out

### HTTP
- `src/httpfetch.cpp` — Replace cURL with `emscripten_fetch` or disable (`USE_CURL=FALSE`)

### Dependencies (in `lib/`)
- `lib/lua/` — Ensure Lua 5.1 builds with Emscripten
- `lib/sha256/` — Pure C, should work
- `lib/bitop/` — Pure C, should work
- `lib/lstrpack/` — Pure C, should work
- `lib/tiniergltf/` — Header-only C++, should work

---

## Dependency Notes

| Dependency | WASM Status | Action |
|------------|-------------|--------|
| **Lua 5.1** | Builds with Emscripten | Use bundled `lib/lua/` or compile upstream with `emcc` |
| **LuaJIT** | Experimental WASM support | Not recommended for first port; stick with PUC Lua 5.1 |
| **GMP** | Supported | Compile with `emconfigure ./configure && emmake make` |
| **JsonCPP** | Supported | Use bundled `lib/jsoncpp/` or compile upstream |
| **SQLite3** | Supported | Use bundled amalgamation or compile upstream |
| **ZLIB** | Emscripten port | `-sUSE_ZLIB=1` or compile upstream |
| **Zstd** | Supported | Compile upstream with `emcc` |
| **Freetype** | Emscripten port | `-sUSE_FREETYPE=1` or compile upstream |
| **SDL2** | Emscripten port | `-sUSE_SDL=2` (strongly recommended) |
| **OpenAL** | Emscripten built-in | `find_package(OpenAL)`; no `-sUSE_OPENAL` flag is passed |
| **cURL** | Complex | Disable initially; use `emscripten_fetch` or browser `fetch()` |
| **Gettext** | Not supported | Disable (`ENABLE_GETTEXT=FALSE`) |
| **Vorbis/Ogg** | Emscripten ports | `-sUSE_VORBIS=1 -sUSE_OGG=1` if using OpenAL |

---

## Networking Deep Dive

### Option A: In-Memory Loopback (Singleplayer Only)

For the fastest path to a playable WASM build, implement a fake `UDPSocket` that delivers packets directly to an in-memory queue:

```cpp
#ifdef __EMSCRIPTEN__
class LocalUDPSocket : public UDPSocket {
    std::queue<std::pair<Address, std::vector<u8>>> m_queue;
public:
    void Send(const Address &dest, const void *data, int size) override {
        // Push to a global queue that the "server" reads from
        g_loopback_queue.emplace(dest, std::vector<u8>((u8*)data, (u8*)data + size));
    }
    int Receive(Address &sender, void *data, int size) override {
        if (m_queue.empty()) return -1;
        // Pop from queue
    }
};
#endif
```

This lets you test the full client + internal server stack without any real network code.

### Option B: WebRTC DataChannels

WebRTC provides unreliable & ordered/unordered data channels (UDP-like) in browsers.

**Architecture:**
```
Browser (Luanti WASM)
  ↕ WebRTC DataChannel
Signaling Server (WebSocket, lightweight)
  ↕ WebRTC DataChannel
Native Luanti Server
```

**Implementation sketch:**
1. Write a small signaling server in Python/Node that exchanges SDP offers/answers over WebSockets
2. In `src/network/`, add `WebRTCDataChannel` class using `EM_ASM` / `emscripten::val` to call JS WebRTC APIs
3. Map `UDPSocket` interface to `RTCDataChannel.send()` / `onmessage`
4. Handle connection state changes and ICE candidates

### Option C: WebSocket Proxy

Write a proxy that sits between the browser and native Luanti servers:
```
Browser (WebSocket)  →  WS-to-UDP Proxy  →  Native Luanti Server
```

This is the implemented multiplayer path. `client/web/network.js` and
`util/wasm/proxy/` implement protocol version 1 while the C++ adapter keeps the
normal `UDPSocket` contract. TCP head-of-line blocking can still affect
real-time gameplay. The proxy can inspect unencrypted game traffic, so users
must trust its operator or self-host it.

---

## File System Strategy

### Read-Only Assets

Read-only data is **not** preloaded into the engine. `util/wasm/packages.json`
lists the packages, `util/wasm/build_packages.py` (the `luanti_packages`
target, run by every build) writes each one as a content-addressed
`assets/<name>.<sha256[:12]>.data` plus `asset-manifest.json`, and
`client/web/packages.js` downloads, hash-checks and mounts them into MEMFS on
demand. `core` is eager (the launcher waits for it); a game's package is
fetched when that game is chosen; a game's `background` packages (none today)
would be fetched once its world is running. Big optional content that only some
players reach, the showcase songs, is not packaged at all: it is runtime media,
fetched when a mod asks (see "Runtime media" below).

| Package | Mount point(s) | When it is fetched |
|---------|----------------|--------------------|
| `core`: `builtin/`, `textures/`, `fonts/`, `client/shaders/`, `clientmods/` | `/builtin`, `/textures`, `/fonts`, `/client/shaders`, `/clientmods` | first visit, in parallel with compiling `luanti.wasm` |
| `luanti_web`: `games/luanti_web/` without the songs | `/games/luanti_web` | when "Luanti Web Showcase" is started |
| `flower_island`, `rollercoaster`, `log_ride`, `spire_tunnel`, `devtest` | `/games/<id>` | when that game is started |
| `client/web/media/` (theater clips, `songs/`, `test/`) | served at `media/` | copied next to `luanti.html`, fetched at runtime; songs only when a listener first needs one |

`devtest` is deliberately not in `core` (it is 1.4 MB and only used for engine
work). A remote server brings its own content, so joining one fetches no game
package.

Package format ("LWP1", described in `build_packages.py`): the file bodies,
then a JSON index, a little-endian u32 index length and the magic. Output is
deterministic, so an unchanged tree keeps its hash, its URL and its cache entry
from one release to the next. `package_demo.py` publishes the packages once in
`/assets/` (`immutable`) and points each release's `asset-manifest.json` at
them; only the manifest is revalidated.

The service worker (`client/web/service-worker.js`) precaches the shell and
`core` for offline use, serves packages cache-first and the shell network-first
(see the header comment there for the rules, and
`util/wasm/test_service_worker_browser.py` for the stale-`luanti.wasm`
regression test). A new build installs next to the old one and waits for the
launcher's "new version available" button.

### Content Budget

`luanti.data` no longer exists, so there are two budgets: what every visitor
pays before the first frame, and what one game costs when it is chosen.

| Budget | Limit | Measured (2026-11-06) |
|--------|-------|-----------------------|
| **First visit**: `core` (builtin, fonts, textures, shaders, clientmods) | **≤ 12 MB**, enforced by `test_demo_tools.py` | 9.33 MB (4.39 MB gzipped) |
| First frame of the default game: `core` + `luanti_web` | follows from the two rows | 10.1 MB, down from the 39.1 MB `luanti.data` it replaced (about 4.7 MB gzipped) |
| **Per game**: one game's package | small demo games under ~100 KB; `luanti_web` under ~1 MB; `devtest` is the exception at 1.5 MB | `luanti_web` 0.77 MB, `devtest` 1.50 MB, the four demos 14–38 KB each |
| **Runtime media**: the showcase songs | under 30 MiB in total, under 6 MiB per set; none of it in the startup download or any package (`test_luanti_web_amps.py`) | 27.5 MB in 7 sets (about 3.5 MiB a pair), fetched one set at a time, only when a listener comes into range |
| **Mod workshop** (`client/web/workshop/`) | nothing before it is opened: not a shell file, not precached (`test_demo_tools.py`, `test_workshop_browser.py --scenario cold`) | 0.56 MB, about 0.16 MB as Brotli, on first opening. What every visitor pays for it is the launcher stub and the hooks: about 7 KB, 2.4 KB as Brotli |
| **ContentDB** (`client/web/content/`) | nothing before it is opened, as above (`test_content_browser.py --scenario norelay`) | 45 KB, 13 KB as Brotli, on first opening. What every visitor pays is the game list, the store and its hooks: 16.8 KB, 4.8 KB as Brotli. The engine and `core` did not grow |
| Engine: `luanti.wasm` + `luanti.js` | not budgeted yet (the failing check belongs to #86) | 9,133,870 + 466,203 bytes; 2,411,438 + 92,850 as Brotli 11 ("Download sizes") |
| Heap | 256 MiB initial; 2 GiB + 64 KiB maximum, or 1 GiB / 512 MiB on a browser that refuses it | `-sINITIAL_MEMORY` / `-sMAXIMUM_MEMORY`, then the probe ("Heap ceiling probe"). The showcase world stays within the initial 256 MiB |
| Texture size | 16 or 32 px tiles; no single texture over 2048 px | GLES2 limits and atlas pressure |
| Runtime media | unbounded, but fetched on demand | `client/web/media/`, never packaged |

Growing `core` is a deliberate decision: every visitor pays for it. Content
for one game belongs in that game's package; anything big and optional belongs
in runtime media (`client/web/media/`, listed in the `media` section of
`util/wasm/packages.json`) or a `background` package.

Bundle:

* `games/luanti_web` (the showcase pack) and `games/devtest` (engine work).
* Small, purpose-built demo games under a few hundred KB each — currently
  `games/flower_island`, `games/rollercoaster`, `games/log_ride`, and
  `games/spire_tunnel` (84–184 KB apiece). Each new demo game added to the
  package in `util/wasm/packages.json` counts against the per-game budget
  above, and costs nothing for visitors who never pick it.
* Showcase art as small generated PNGs — the whole `luanti_web` palette,
  theater filmstrips, map-pack props and menu art is under 90 KB, regenerated
  by `util/content/generate_luanti_web_textures.py`.
* Authored themed maps as committed `.mts` schematics in
  `games/luanti_web/mods/lw_world/schems/map_*.mts` — a few KB each on disk.
  `lw_world` keeps each loaded schematic run-length encoded, a row at a time,
  in two Lua strings (three bytes per run, three per row), so a map costs its
  runs rather than its box. Measured with `lw_world`'s own loader under Lua 5.1,
  the twenty-three maps keep **250 KiB** between them (19 KiB for the busiest, the
  58,240-cell waterfall cascade; 17 KiB for the Halloween lane; 16 KiB for the 44,800-cell snow
  mountain), where the previous one-slot-per-cell arrays (node and `param2`,
  air included, 16 bytes a slot, rounded to a power of two) kept 10.0 MiB.
  Loading one still peaks at about 250 bytes a cell (10.9 MiB for the
  mountain, 13.8 MiB for the cascade) until the engine's `read_schematic` table is collected; that is
  now what limits a single map. `util/content/test_luanti_web_maps.py`
  repeats the measurement, round-trips every cell through the encoding, and
  fails past 512 KiB kept (64 KiB for one map), a 16 MiB load peak, 65,536
  cells in one map, or 600,000 cells in the pack (a creep guard; the
  twenty-three maps are 599,948, the two Weeks on Fire islands 36,898 of them, the
  waterfall cascade 58,240, the two Christmas islands 70,080, Cliff Rim
  Overlook 30,720, the sky arches 28,224, the slot canyon 15,680, the crater
  rim 28,512, the storm coast 25,920, the crystal tower 29,744 and the alpine
  ridge 4,662). The slot canyon had left 890 cells of the old 512,000, so the
  crater rim raised the cell cap on purpose to 540,000: measured, it keeps
  15.7 KiB and peaks at 6.8 MiB while loading, so the kept-heap cap (512 KiB),
  the per-map cap and the 16 MiB load peak did not move. That left 378 cells,
  so the storm coast raised it on purpose again, to 570,000: measured, it
  keeps 8.2 KiB and peaks at 6.2 MiB while loading, and the other caps did
  not move. That left 4,458 cells, so the crystal tower raised it on purpose
  again, to 600,000: measured, it keeps 18.5 KiB and peaks at 7.2 MiB while
  loading, and the other caps did not move. That left 4,714 cells, so the
  alpine ridge was fitted to them instead (a 37 × 14 × 9 box of 4,662 cells,
  3.3 KiB kept, a 1.2 MiB load peak) and the cap stayed at 600,000, with 52
  cells to spare: the next map needs another raise. The history of the old
  caps is in `games/luanti_web/docs/maps.md` ("Budget").
* Short sound effects as mono Vorbis under a few KiB each: the lighthouse horn
  and the thunder chapel's three thunder rolls
  (`games/luanti_web/mods/lw_maps/sounds/lw_thunder.{1,2,3}.ogg`, under
  24 KiB together, each under 3 s, so decoded whole rather than streamed).
  The chapel also has an empty slot for an optional pipe-organ loop in
  `games/luanti_web/mods/lw_maps/organ/`. That folder is outside the engine's
  join-time media: the track is pushed with `core.dynamic_add_media` to
  visitors of the chapel only. It is still inside the `luanti_web` package,
  though, so a committed track grows that package (every showcase start) by its size. Keep
  it a short mono loop, or leave it out of the repository (see that folder's
  README).
* The cabaret club's songs: an empty slot in
  `games/luanti_web/mods/lw_amps/cabaret/`, for mono Ogg pairs registered in
  `songs.lua` there with `media_dir = "cabaret"`. Like the organ, they are
  outside the join-time media: `lw_amps` pushes each pair with
  `core.dynamic_add_media` (`client_cache = false`) to listeners of the
  cabaret's cabs only. Also like the organ, anything committed there is
  inside the `luanti_web` package, so it grows that package by its size. Add
  a few small pairs at most, or make a large set runtime media the way the
  Around songs are (see that folder's README).
* Short, same-origin theater clips dropped into `client/web/media/` and fetched
  at runtime.
* The Lace Waterfall songs for the stage amps
  (`client/web/media/songs/`, "Runtime media" below). That is seven mixes of
  "Around", each a pair of mono Vorbis files (27.5 MB in all) — the one
  deliberate exception to "small". They are not in the game, in a package, or
  in anything a visitor downloads before playing. `lw_amps` registers the songs
  with `lazy_media = true` and `web_media = "songs/<song>"`; when a listener
  first comes into range it asks the page for the pair
  (`core.web_media_request`), stays quiet until it is there, pushes it with
  `core.dynamic_add_media` (`client_cache = false`, so the client does not keep
  a second copy under `path_cache`, which on the web is inside the IDBFS-backed
  `path_user`), gives the files back (`core.web_media_release`) and starts the
  pair in step with the clock. The files are written into the game's `songs/`
  folder in the virtual filesystem, outside every media folder, so the server
  never hashes them at start-up or announces them on join.
  Long sounds are streamed, not decoded whole (`SOUND_DURATION_MAX_SINGLE` is
  3 s in `src/client/sound/sound_constants.h`).
  `util/content/test_luanti_web_amps.py` fails past 30 MiB of songs, and if any
  song is in the game directory or an asset package.

### Runtime media

`client/web/runtime_media.js` (a `--pre-js`) is the browser half of
`core.web_media_request(id)` / `core.web_media_release(id)`, which exist only in
the WebAssembly client (a mod feature-detects them). `asset-manifest.json`'s
`media` section lists every set by `<set>/<id>` with its destination directory
in the virtual filesystem and each file's URL, size and SHA-256, generated from
the `media` entries of `util/wasm/packages.json` by `build_packages.py` (the
directory is copied next to the page by the build; a release publishes each file
by content hash under `assets/`). The policy is narrow on purpose:

* a mod names only an id in the manifest; URLs and the destination come from
  the manifest;
* **one download at a time**: a request for another id while one is in flight
  is answered `busy` and not queued, so a listener cannot start a second
  multi-megabyte transfer; the mod asks again on its next sweep;
* both files of a set are size- and hash-checked before either is written; a
  stale HTTP cache entry is retried once uncached;
* at most two sets stay resident, and the mod releases a set once the engine
  has taken the bytes;
* answers are `ready`, `loading`, `busy`, `missing` (not in this build, or HTTP
  404: logged as `file missing`, the band stays silent, nothing throws),
  `failed` (retried after 5 s) and `invalid`.

Audio around it (`client/web/audio_unlock.js`, `sound_manager.cpp`): when the
page becomes visible again every stopped context is resumed (`resumeAll`); when
it is hidden the browser decides whether to suspend, and nothing keeps audio
going or decodes ahead. `Module.luantiLauncher.setPaused(true)` suspends the
contexts and holds them there (gestures do not wake a paused page), and the
sound thread skips stream stepping while the engine is paused; unpausing
resumes both. The console has three distinct lines: `Audio: context suspended`
(and `context resumed`), `Audio: file missing: no sound named …`, and
`Audio: stream underrun for …` (with the context's state). The sound thread
steps streams on its own measured time (`OpenALSoundManager::run`), not on the
frame's `dtime`, so a slow frame does not starve a stream. Check it with
`util/wasm/test_runtime_media_browser.py`.

Audio-state diagnostics no longer proxy to the page: `audio_unlock.js`
publishes a `BrowserAudioState` bitmask into the shared page-state block
installed by `installBrowserPageState()`. `getWebAudioState()` reads that
atomic word, without `MAIN_THREAD_EM_ASM`, a JS string allocation, or a
two-second main-thread poll. State-change events publish immediately once a
context is watched; the existing one-second page timer discovers newly
created/removed OpenAL contexts. Before installation the state is `unknown`.
Multiple contexts retain all distinct states, including Safari's
`interrupted`. `node --test util/wasm/test_audio_state.mjs` covers this bridge,
unlock retries, browser suspension, embedder pause, and heap-view replacement.
The bridge was also exercised in headless Chrome with a real `AudioContext`
and shared `WebAssembly.Memory`: click-to-resume, suspension/visible-page
resume, pause/unpause, and memory growth passed. This isolated check does not
exercise the generated OpenAL client or establish audible song playback.

* An optional tiny authoring mod (e.g. a clone-stick tool) — not a full
  modpack zoo.

Do not bundle yet:

* VoxeLibre, Mineclonia, or other large mob-pack/gameplay mods.
* Full `minetest_game` as the *default* web game (it may ship later as an
  opt-in, non-default download, in its own package and never in `core`).
* Anything that makes the demo depend on ContentDB: "Get more games" is an
  extra, and the showcase must work with networking switched off and without a
  download relay.
* 128 px / HD texture packs.
* Infinite mapgen as the landing world. The showcase world is authored and
  bounded (`games/luanti_web/mods/lw_world/init.lua`).
* Content that assumes OpenAL is production-ready. Phase 5 shipped OpenAL as
  a playable MVP (see below and #8), but it hasn't been hardened for heavy or
  long-running audio. Don't bundle content that leans on that. The stage amps
  are the one exception, and they keep it light: one song at a time, two
  sources per listener, and a listener's sources are released once they walk
  out of earshot. A missing or failing `sound_play` leaves the band dancing in
  silence instead of erroring.
* Large MP4s inside an asset package (above all `core`). Theater clips are
  runtime fetches precisely so the download cost falls only on visitors who
  walk into the theater.

When a change grows the web pack, say by how much in the pull request — see
the PR template checklist item.

Theater has three tiers: Tier A (engine-native animated tiles) and Tier B (an
HTML `<video>` overlay) are shipped and playable. Tier C (decoding frames onto
a node's texture instead of an overlay) is a feasibility spike, not demo
content — see `docs/wasm-issues/08-theater-tier-c-video-texture-spike.md`.

### Read-Write User Data
Two stores. A world's SQLite databases (`map`, `players`, `auth`,
`mod_storage`, `rollback`, each `*.sqlite` with its `-journal`/`-wal`) live in
the Origin Private File System. Everything else under `path_user` stays on
`IDBFS`: `minetest.conf`, `world.mt`, `map_meta.txt`, `env_meta.txt`,
thumbnails and mod files. If the browser has no usable OPFS, or the page asks
for `?storage=idbfs` (or `Module.luantiStorageOptions = {backend: "idbfs"}`),
the databases stay on IDBFS too, as before.

The IDBFS side is `client/web/persistence.js`, linked through `--pre-js` and
`-lidbfs.js`. It hydrates in `Module.preRun`, exposes
`Module.luantiPersistence`, and serializes every `FS.syncfs(false)` call. Engine
save paths record committed work; they do not call asynchronous JavaScript from
worker threads. See `docs/wasm-issues/01-persistence-mvp.md`.

#### World databases on OPFS

**Why.** This build uses Emscripten's JS filesystem, so every file syscall
from a pthread is proxied synchronously to the browser main thread. In proxy
render mode that thread also drains the queued GL calls, so SQLite on the
server and emerge threads waited behind frames: 0.13 server steps/s at the
first baseline, 0.77-4.63 on the Release build just before this change, with
gaps of 3-5 s ("Frame-time baseline").
IDBFS also rewrote every changed file on each sync and kept whole worlds in
memory.

**Decision: a SQLite VFS on `FileSystemSyncAccessHandle` (approach 1).**
WASMFS with its OPFS backend (approach 2) was not needed and was not tried.
After the change the proxied server runs at 51.8-52.9 steps/s, 92-94% of
the dummy backend, and its worst gap is about 0.66 s (see "Frame-time
baseline", which also explains why that was measured on the Release build
and what the PRAGMAs below contribute on their own).

- `src/database/sqlite_vfs_opfs.cpp` (`#ifdef __EMSCRIPTEN__`, compiled only
  `if(EMSCRIPTEN)`) registers the VFS `luanti-opfs` as SQLite's default before
  the first database opens (`Database_SQLite3::openDatabase`, the rollback
  database). It takes only
  `<path_user>/worlds/<world>/<name>.sqlite[-journal|-wal]`. Any other path,
  and every database while the page uses IDBFS, goes to the default VFS.
- A sync access handle exists only in a worker, belongs to the worker that
  created it, and is created asynchronously. The issue asked for handles
  opened on the calling pthread. That does not work here: the server and
  emerge threads block in C++, so they have no event loop to await
  `createSyncAccessHandle()` on, and one connection is used from more than
  one thread. Instead one dedicated I/O pthread (`luanti_opfs_serve` in
  `client/web/library_opfs_vfs.js`, a `--js-library`) owns every handle.
  A caller writes its request into a shared block and futex-waits. The I/O
  thread waits in `Atomics.wait`, runs reads, writes, truncates, flushes and
  sizes synchronously on the handle, and returns to its event loop only for
  the operations that are asynchronous in the API: open, stat, delete,
  remove, and a close that releases a lock. No database I/O goes through the
  browser main thread.
- **Exclusive handles, not `readwrite-unsafe`.** Handles are opened in the
  default `"readwrite"` mode. With one I/O thread per page there is only one
  handle per file per tab anyway, and the exclusive mode is what makes the
  browser itself refuse a second tab with `NoModificationAllowedError`, even
  a tab that hangs or crashes. `"readwrite-unsafe"` would let two tabs open
  the same file and leave safety to a Web Locks protocol of our own. It gains
  nothing here, and older Safari lacks the modes.
- **Web Locks.** While a main database is open, the I/O thread also holds
  `luanti-db:worlds/<world>/<name>.sqlite`. The lock is advisory: it lets the
  main thread tell that a world is open (`Module.luantiWorlds.inUse`) without
  touching a handle. A page that goes away releases its locks and handles
  when its workers die. In Chrome a reload leaves them held for about two
  seconds. So the launcher waits up to 5 s before it calls a world busy, and
  the engine retries a busy open for about 6 s.
- **Two tabs, one world.** The launcher refuses Play with "“<world>” is open
  in another browser tab or window" and does not start the engine. If the
  engine gets that far anyway, the busy open becomes `SQLITE_BUSY`, then a
  `DatabaseException` ("This world is open in another browser tab or window.
  Close it there, then try again."). That stops the server start cleanly, and
  the first tab's files are never opened. The page shows the reason: after a
  failed session the engine reports the error as status phase `error`, which
  the loading panel displays. `~Server` no longer throws when mod storage
  never opened (it used to reach `std::terminate`).
- **PRAGMAs on the web:** `locking_mode=EXCLUSIVE`, because there is one
  connection per file, and it keeps the rollback journal open and reused.
  Without it, every commit would create and delete the journal, each an
  asynchronous OPFS operation. Also `temp_store=MEMORY`. Writes reach the
  browser's file as soon as SQLite issues them, and `xSync` is the handle's
  `flush()`. A crashed or reloaded tab loses nothing that was committed, so
  `sqlite_synchronous` defaults to `1` (NORMAL) on the web build (native
  stays `2`). A new database is recognised by an empty schema, not by a
  missing file.
- **Errors.** Quota exhaustion maps to `SQLITE_FULL`. Every other failure is
  logged with the OPFS exception's name, and the world does not open.

**Migration (`client/web/worlds.js`, `prepareStorage`).** This runs once per
world on the first load with OPFS. It runs on the main thread in the
persistence hydration callback, while the run dependency still holds the
engine back, so no database is open. For each world with databases on IDBFS:

1. Check the quota: twice the world's size, plus 10%.
2. Write a backup: a `.luantiworld` export of the IDBFS copy, at
   `backups/<world>/<stamp>.luantiworld` in OPFS, before anything else
   changes. This is the safety net the issue asked for. The library exposes
   it as `Module.luantiWorlds.backups()`/`backupFile()`. Rename keeps it,
   deleting the world deletes it, and the launcher shows no UI for it yet.
3. For each database, write `<name>.sqlite.migrating` in OPFS.
4. Copy the journal or WAL (or remove a stale OPFS one), then the database.
5. Read every copy back and compare it byte for byte.
6. Remove the marker. This is the commit point.
7. Delete the IDBFS copies and sync.

The engine follows the same rules (`decide()` in the VFS):

- If a marker is present, the IDBFS copy is used, or nothing at all if that
  copy is gone.
- Otherwise a non-empty OPFS database wins.
- Otherwise an IDBFS copy is used.
- Otherwise the database is created in OPFS.

So an interrupted migration at any step leaves a world that opens, and the
next load finishes the job. If an OPFS database and an IDBFS copy both exist
after the commit point, the IDBFS copy is deleted. If they differ, it is
backed up first. A world that fails to migrate stays on IDBFS, is listed in
`Module.luantiWorlds.migration().failed`, and is retried on the next load.
A world another tab has open is skipped and also left for the next load.

**World library on OPFS.** `worlds.js` runs on the main thread, so it uses
only the asynchronous OPFS API there. Writes go through a small helper worker
(`client/web/storage.js`) that holds a handle only for the duration of one
file write, never while idle, and stops after 30 s idle. List, duplicate,
rename, delete, export and import all read and write the OPFS files. Each
refuses a world another tab has open, so the library never holds a handle
the engine needs. Some operations span both stores: import, duplicate,
rename and delete. These write a journal entry (`journal/<id>.json`, with
the Web Lock `luanti-journal:<id>` held while they run). OPFS additions land
before the IDBFS folder is committed, and OPFS removals happen after the
folder is gone. Startup then removes whatever an interrupted operation left
behind: an OPFS world directory is kept exactly when its IDBFS folder
exists. A world name is taken if either store has it.

`util/wasm/test_opfs_world_browser.py` covers each part in a browser:

- a node placed on IDBFS that survives the move to OPFS, and the backup
  holding the IDBFS bytes;
- place, then reload, then the node is present;
- two-tab refusal by the launcher and by the engine;
- export/import, rename, duplicate and delete on OPFS.

#### World library

`client/web/worlds.js` (a `--pre-js` after `persistence.js`) installs
`Module.luantiPersistence.library` (also `Module.luantiWorlds`): list, create,
rename, duplicate, delete, export and import worlds, thumbnails, and
`navigator.storage` usage/persistence. Every operation runs on the browser main
thread against `FS` before `callMain`, so no world is open in SQLite while it is
copied or replaced, and every change goes through the ordinary
`requestSync` queue. Metadata the launcher needs lives beside the world:
`web_library.json` (created / last played) and `web_thumbnail.jpg` (320×180,
taken from the first save a few seconds after entering the world).

The launcher creates worlds by writing `world.mt` (and `map_meta.txt` when a
seed is given) before `callMain` and starts them with `--world`. Because
`--go` skips the main menu, `ClientLauncher::launch_game` copies the world's
`creative_mode`/`enable_damage` from `world.mt` into the settings under
`__EMSCRIPTEN__`, as `builtin/mainmenu/common.lua` does natively. The New world
dialog leaves both out unless chosen, so a game's own `minetest.conf` still
decides by default.

**Archive format (`.luantiworld`, format 1).** A zip with `luanti-world.json`
(format, engine version from `luanti_engine_version()`, game id, enabled mods,
file count and size) and the world under `world/`. Import also takes a zip of a
bare world folder (`world.mt` at the root or inside one top-level directory).

**Zip in JavaScript, not libzip.** The tracking issue suggested libzip through
an exported C function. Before `callMain` there is no application thread to run
it on, so it would block the browser UI thread for the whole archive, and it
would have to write the archive into MEMFS before handing it out (the world
twice in memory). `CompressionStream`/`DecompressionStream("deflate-raw")`
stream entry by entry to the File System Access API or a Blob, keep the page
responsive, and need no relink. The reader accepts stored and deflated entries
only (no zip64, encryption or split archives), which covers mainstream tools.

**Import validation** happens before anything is written: archive size, entry
count and declared uncompressed size caps (512 MiB / 50,000 / 1 GiB by default,
`Module.luantiWorldLimits` lowers them); every entry name is rejected if it is
absolute, has a drive letter, backslash, control character, empty, `.` or `..`
component, or is a symlink; duplicates are rejected; `world.mt` must name a game
that is bundled or installed. While extracting, an entry that inflates past its
declared size is cut off and every CRC is checked. Files go to a hidden
`worlds/.import-*` directory that is renamed into place only when complete, so
a failed import leaves nothing behind and never overwrites a world.
`util/wasm/test_worlds.mjs` covers each rejection; `test_worlds_browser.py`
covers the launcher end to end.

**Share links.** `?world=<url>` downloads the archive (HTTPS or same-origin,
no credentials, the archive cap enforced while streaming whatever
`Content-Length` says, redirects re-checked), shows its manifest, and imports
only after the player confirms. `autostart=1` is ignored with `world=`. The
host must send CORS headers; under `COEP: require-corp` that is what makes the
cross-origin fetch allowed.

**On OPFS.** A world's databases live in OPFS ("World databases on OPFS"
above); the archive reads them from there and import writes them there.
`world.mt` and the other small files stay on IDBFS. Export runs once
before each world's migration and is kept as that world's backup.

---

## Rendering & Shaders

### WebGL / GLES2 Constraints

Luanti's shaders in `client/shaders/` use GLSL. Under WebGL/GLES2:
- No `GL_QUADS` — must use triangles or triangle strips (IrrlichtMt handles this internally)
- No `gl_FragColor` in WebGL2 without `out` declaration; WebGL1 uses it
- Precision qualifiers required in fragment shaders: `precision mediump float;`
- Texture format limitations — no `GL_RGB10_A2` in WebGL1
- Max texture size may be 4096 or 8192 depending on GPU

### What to Test
- Menu rendering (GUI)
- Block/node rendering
- Entity rendering
- Sky, clouds, shadows
- Post-processing (FXAA)

---

## Testing Strategy

1. **Compile-time:** Get a clean build with zero errors
2. **Link-time:** Resolve all missing symbols
3. **Startup test:** Does `main()` run? Does the virtual FS mount?

### First Playable Smoke Test (Integration Gate)
Before a public demo can be approved, the build must pass this end-to-end checklist on Chrome and Firefox:
1. Serve with COOP/COEP headers (`Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Embedder-Policy: require-corp`)
2. Page loads without JS/WASM errors
3. IDBFS sync completes
4. Main menu renders and accepts input (no tab freeze)
5. Create a new singleplayer devtest world
6. Load world, move, place 10 blocks, break 5 blocks
7. Exit to menu, hard-reload tab, load same world — blocks persist
8. `minetest.conf` change survives reload

`util/wasm/test_first_playable.py` drives steps 2-7 in a real browser; see
`doc/compiling/wasm.md` for how to run it and what stays manual.
`docs/wasm-issues/06-first-playable-gate-results.md` records the result of the
last run, the failures blocking the gate, and the browsers still to cover.

*Note: Multiplayer testing (WebSocket proxy) is tracked as a separate milestone.*

---

## Appendix: Useful Emscripten Flags

What `src/CMakeLists.txt` (`if(EMSCRIPTEN)`) passes for every build type. The
per-build-type flags are in "Appendix: Flag Matrix". When the two disagree,
the CMake file wins; fix this table.

| Flag | Purpose |
|------|---------|
| `-pthread`, `-sSHARED_MEMORY=1` | Pthreads on shared WebAssembly memory (needs COOP/COEP) |
| `-fexceptions`, or `-fwasm-exceptions -sSUPPORT_LONGJMP=wasm -sWASM_LEGACY_EXCEPTIONS=1` | C++ exceptions and `longjmp`, one model for every target, set in `cmake/Modules/WasmExceptions.cmake`: `-DWASM_EXCEPTIONS=js` or `native` ("Exception model") |
| `-sUSE_SDL=2` | Emscripten's SDL2 port (compile and link) |
| `-sUSE_ZLIB=1`, `-sUSE_FREETYPE=1` | Emscripten's zlib and Freetype ports (compile and link) |
| `-sUSE_OGG=1`, `-sUSE_VORBIS=1` | Ogg and Vorbis ports, when sound is enabled (`ENABLE_SOUND=TRUE` in the preset) |
| `-sMAX_WEBGL_VERSION=2` | Allow WebGL2 contexts |
| `-sFULL_ES2=1` | Only with `-DWASM_FULL_ES2=ON` (default OFF): client-side array emulation, which the driver does not need, see "FULL_ES2 audit" |
| `-sPROXY_TO_PTHREAD=1` | Run the synchronous application `main` on a worker |
| `-sOFFSCREEN_FRAMEBUFFER=1` | Intermediate FBO that `emscripten_webgl_commit_frame()` presents |
| `-sALLOW_MEMORY_GROWTH=1` | Grow the heap dynamically |
| `-sINITIAL_MEMORY=268435456` | 256 MiB starting heap (`WASM_INITIAL_MEMORY`) |
| `-sMAXIMUM_MEMORY=2147549184` | 2 GiB + 64 KiB ceiling (`WASM_MAXIMUM_MEMORY`); `startup.js` hands the binary a smaller memory when the browser refuses it |
| `-sPTHREAD_POOL_SIZE=8+Math.max(2,Math.min(navigator.hardwareConcurrency\|\|4,6))` | Pre-spawned worker pool, 10 to 14 by core count (`WASM_PTHREAD_POOL_SIZE`; "Thread pool sizing") |
| `-sFETCH=1` | `emscripten_fetch` API |
| `-sFORCE_FILESYSTEM=1` | Include FS support even if not auto-detected |
| `-sEXIT_RUNTIME=0` | Keep browser callbacks and final persistence retries alive after `main()` returns |
| `-sENVIRONMENT=web,worker` | Glue for a page and its workers only; no Node.js branches (`require`, `process`) in `luanti.js` |
| `-sTEXTDECODER=2` | Assume `TextDecoder`; no fallback UTF-8 decoder in `luanti.js` |
| `-sEXPORTED_RUNTIME_METHODS=callMain,HEAPU8` | The launcher calls `callMain`; `HEAPU8` stays live across heap growth |
| `-lidbfs.js` | Explicitly retain the JavaScript IDBFS backend |
| `--pre-js <file>` | `WASM_PRE_JS` in `src/CMakeLists.txt` (the one list), in this order: the generated build info, then `startup.js`, `network.js`, `persistence.js`, `storage.js`, `zip.js`, `worlds.js`, `packages.js`, `runtime_media.js`, `webgl_compat.js`, `webgl_info.js`, `audio_unlock.js`, `perf.js`, `present.js`. They are classic scripts, installed before the engine starts, not ES modules |
| `--shell-file client/web/shell.html` | The page; it loads the launcher scripts (`doc/compiling/wasm-embedding.md`) |
| `-sMALLOC=<name>` | Only with `-DWASM_MALLOC=`; the default is dlmalloc |

Not used, and not planned: `-sASYNCIFY` (the main loop runs on a worker),
`-sOFFSCREENCANVAS_SUPPORT` (it blanked the game, see "Render thread"),
`-sMODULARIZE=1` / `-sEXPORT_NAME` (the page owns `Module`),
`--preload-file` / `--embed-file` (assets are streamed packages, no
`luanti.data`) and `-sUSE_OPENAL` (OpenAL is found with `find_package`).

## Appendix: Flag Matrix

Link flags live in one place (`src/CMakeLists.txt`, `if(EMSCRIPTEN)`): a shared
base plus a per-`CMAKE_BUILD_TYPE` profile. Presets: `Emscripten` (Release,
`build-wasm`), `EmscriptenDebug` (`build-wasm-debug`) and `EmscriptenProfile`
(RelWithDebInfo, `build-wasm-profile`).

| Flag | Release / MinSizeRel | RelWithDebInfo (`EmscriptenProfile`) | Debug (`EmscriptenDebug`) |
|------|----------------------|--------------------------------------|---------------------------|
| `-sASSERTIONS` | `0` | `1` | `2` |
| `-sSAFE_HEAP=1`, `-sSTACK_OVERFLOW_CHECK=2` | off | off | on |
| `--profiling-funcs`, `-gsource-map` | off | on | on |
| DWARF in `luanti.wasm` | off | `js` only: a `native` link adds `-g0` ("Exception model") | same as Profile |
| `-O` at link (runs `wasm-opt`) | via CMake flags: `-O3` (Release), `-Os` (MinSizeRel) | via CMake flags | n/a (`-O0`/`-g`) |
| Exception model | `-DWASM_EXCEPTIONS=native` (default) or `js`, every target; a native build refuses to start on a browser without Wasm exception handling (see "Exception model") | same | same |
| `-flto` | opt-in: `-DWASM_ENABLE_LTO=ON` (experimental; with SIMD it fails at run time on 6.0.3) | off | off |
| `-msimd128` | opt-in: `-DWASM_ENABLE_SIMD=ON`, every target; a SIMD build refuses to start on a browser that cannot validate SIMD (see "SIMD") | same | same |
| Exceptions and `longjmp` (`-DWASM_EXCEPTIONS`) | `native`: `-fwasm-exceptions -sSUPPORT_LONGJMP=wasm`, legacy encoding; `js` (`-fexceptions`) is opt-in ("Exception model") | same | same |
| `-sMALLOC` | default (dlmalloc). `-DWASM_MALLOC=mimalloc` was trialled and **rejected** (larger binary, about twice the heap, startup no different; see "Allocator trial") | same | same |
| `-sINITIAL_MEMORY` / `-sMAXIMUM_MEMORY` | 256 MiB / 2 GiB + 64 KiB, from `WASM_INITIAL_MEMORY` / `WASM_MAXIMUM_MEMORY` in `src/CMakeLists.txt`, also written into `Module.luantiBuild` | same | same |
| Memory ceiling actually granted | 2 GiB + 64 KiB, else 1 GiB, else 512 MiB: `client/web/startup.js`. **Measured:** reserved in 0.7-3.1 ms; with 2 GiB refused the same `luanti.wasm` reached the launcher and a world on 1 GiB and on 512 MiB (committed heap 256 MiB); with everything refused the launcher says why and the engine does not start ("Heap ceiling probe") | same | same |
| Packed size, Brotli 11 (raw) | **Measured (6.0.3):** `luanti.wasm` 2,411,438 B (9,133,870), `luanti.js` 92,850 B (466,203), `core` 3,148,568 B (9,350,957) ("Download sizes") | not measured | not measured |
| `-sPTHREAD_POOL_SIZE` | `-DWASM_PTHREAD_POOL_SIZE=8+Math.max(2,Math.min(navigator.hardwareConcurrency\|\|4,6))` (integer or JS expression, no spaces) | same | same |

**Which SDK the numbers come from.** CI builds with the pinned Emscripten
6.0.3 (`.github/workflows/wasm.yml`, `EMSDK_VERSION`). The exception model,
SIMD and LTO comparison, the packed-size row above and "Download sizes" were
measured on 6.0.3 (2026-12-26). The heap ceiling probe, the allocator trial
and the first SIMD measurement were taken on 2026-11-19 on a local
**Emscripten 3.1.61**, with JavaScript exceptions, and have not been repeated:
treat those as a baseline, not as what CI ships. The CI job writes the size
table of each build into its summary and uploads it as
`luanti-wasm-size-<sha>`.

**Which `-O` applies where.** Read from `flags.make` and `link.txt` of a
Release configure: every compile step, for Luanti, IrrlichtMt and the bundled
libraries, uses `-O3` (`src/CMakeLists.txt` sets `CMAKE_CXX_FLAGS_RELEASE` to
`... -funroll-loops -O3 -fomit-frame-pointer ...`; the Emscripten toolchain
supplies `-O3 -DNDEBUG` for the C targets and the libraries). The link line
carries `-O3` once, from `CMAKE_CXX_FLAGS_RELEASE`, which CMake repeats on the
link command; an explicit `target_link_options(... -O3)` that repeated it is
gone, so a `MinSizeRel` build, whose flags say `-Os`, now links with `-Os` too.
What the link's `-O` buys is Binaryen: emcc runs
`wasm-opt --strip-target-features --post-emscripten -O3 --low-memory-unused
--zero-filled-memory ...` on the linked binary.

### Heap ceiling probe

`luanti.wasm` imports one shared memory declared as 4096 pages (256 MiB) to
32769 pages (2 GiB + 64 KiB); read it from the binary, not from the flags:

	$ python3 util/wasm/memory_import.py build-wasm/bin/luanti.wasm
	a.a: shared memory, minimum 268435456 bytes (256 MiB, 4096 pages), maximum 2147549184 bytes (2048 MiB, 32769 pages)

A shared memory reserves address space for its *maximum* when it is created,
so a phone or a 32-bit browser can refuse the shipping 2 GiB + 64 KiB before
any game code runs. WebAssembly only requires an imported memory to have
`initial >= declared initial` and `maximum <= declared maximum`, and
Emscripten's glue uses `Module["wasmMemory"]` instead of creating a memory when
one is supplied (and posts it to the pthread workers). Both hold on the
3.1.61 SDK used locally and on the pinned 6.0.3
(`src/runtime_init_memory.js`, behind `expectToReceiveOnModule('wasmMemory')`).
The default `INCOMING_MODULE_JS_API` of 6.0.3 does **not** list `wasmMemory`,
so until the link listed it explicitly (`src/CMakeLists.txt`) the glue
silently ignored the probed memory and made its own, and an `ASSERTIONS`
build such as `EmscriptenProfile` aborted at startup. So the fallback is **not
a second build**: `client/web/startup.js`, the first `--pre-js`, creates the
memory itself with a ceiling the browser accepts and hands it to the same
`luanti.wasm`. Consequences:

- One binary, one `luanti.js`, one set of service-worker hashes; nothing to
  select, precache or keep in step. The planned second link with a smaller
  `-sMAXIMUM_MEMORY` is not needed.
- The memory that was probed is the memory that is used, so a reservation
  that succeeded cannot fail a moment later in the engine.
- The glue is the one linked for 2 GiB + 64 KiB: `WEBGL_USE_GARBAGE_FREE_APIS`
  stays off and `client/web/webgl_compat.js` stays in every case. A build
  linked for a maximum of 2 GiB or less would turn the garbage-free WebGL entry
  points on, which hand WebGL whole-heap views and throw on a growable shared
  heap; nothing here depends on that being safe.
- The start size cannot go below 256 MiB (it is in the binary's import). A
  device that cannot reserve that cannot run this build.

Ceilings, tried largest first (exact byte counts):

| Order | Ceiling | Bytes | Pages |
|-------|---------|-------|-------|
| 1 | the build's own maximum (2 GiB + 64 KiB) | 2147549184 | 32769 |
| 2 | 1 GiB | 1073741824 | 16384 |
| 3 | 512 MiB | 536870912 | 8192 |

`?maxmem=<MiB>` makes that the largest ceiling tried (it never exceeds the
build's own), to reproduce a small device or to test one. If every ceiling is
refused, `luanti:startup-error` is dispatched and `startup.js` throws: the
launcher shows why ("This browser would not reserve shared WebAssembly memory
... refused every ceiling from 2048 MiB down to 512 MiB"), Play stays
disabled and the engine never starts. A page that is not cross-origin
isolated gets its own message (missing COOP/COEP) before any probing.
`Module.luantiStartup.memory` records the attempts, the granted ceiling, and
whether it is below the build maximum, including when forced by `?maxmem=`.
The launcher announces the reduction and caps the session's `--viewing-range`
at 40 nodes for a reduced grant above 512 MiB, or 20 nodes at or below 512 MiB;
the renderer derives its draw range from that setting. The selected preference
is retained for later sessions with a larger grant.

The Emscripten library override `client/web/heap_ceiling.js.in` supplies the
granted limit to `getHeapMax`, which `emscripten_resize_heap` uses both to
reject requests beyond the limit and to clamp its geometric growth. The page
publishes it in shared memory during pre-run so all pthreads see the same cap.
An embedder that supplies its own memory still owns its unknown ceiling.

**Previous build measurements** (`util/wasm/test_memory_probe_browser.py`, headless Chrome on
Linux x86-64 against the Release build; the browser's refusal is simulated by
wrapping `WebAssembly.Memory`, which throws the same
`RangeError: WebAssembly.Memory(): could not allocate memory` Chrome does):

| Granted by the browser | Result |
|------------------------|--------|
| everything (default) | 2 GiB + 64 KiB reserved in 0.7-2.0 ms (address space only); no retry |
| at most 1 GiB | 2 GiB refused, 1 GiB reserved; launcher reaches Play; a `luanti_web` world is entered; committed heap 256 MiB of 1 GiB |
| at most 512 MiB | 2 GiB and 1 GiB refused, 512 MiB reserved; launcher reaches Play; a `luanti_web` world is entered; committed heap 256 MiB of 512 MiB |
| less than 256 MiB | all three refused; readable error in the launcher; engine not started; the only uncaught error is `startup.js` ending `luanti.js` on purpose |

The showcase does not outgrow the 256 MiB start size, so 512 MiB leaves it
twice the heap it uses; a larger world or view distance has not been measured
against the smaller ceilings. These numbers predate the heap-limit override
and reduced range and do not establish that the new build avoids overshoots.

| Ceiling | New build showcase heap | World finished loading | Growth overshoot |
|---------|-------------------------|------------------------|------------------|
| 2 GiB + 64 KiB | Not measured | Not measured | Not measured |
| 1 GiB | Not measured | Not measured | Not measured |
| 512 MiB | Not measured | Not measured | Not measured |

The pinned 6.0.3 SDK download was refused (HTTP 403) in the implementation
environment, so the new build could not be measured there. No iOS Safari device
was available; its granted ceiling or exact refusal remains unobserved.

### Exception model

`lib/lua` is built as C++, so `pcall`, every Lua error and every protected
engine-to-Lua call are C++ exceptions, next to the `catch` sites of the engine
and IrrlichtMt. `-DWASM_EXCEPTIONS` chooses how they are compiled:

- `native`, **the default**: `-fwasm-exceptions`, with `setjmp`/`longjmp` as
  Wasm exceptions too (`-sSUPPORT_LONGJMP=wasm`, for the C libraries).
- `js`: `-fexceptions`, where a call that can throw goes out to a JavaScript
  `invoke_*` trampoline.

`cmake/Modules/WasmExceptions.cmake` is the only place the flags are written and
applies them to every target and the link. The two cannot be mixed:

- `util/wasm/check_exception_model.py` reads a built `luanti.js` and fails if
  the glue of the other model is in it (CI runs it on the build).
- The libpng and freetype ports are picked by model (`libpng-mt-legacysjlj`,
  `freetype-legacysjlj`, `cmake/Modules/EmscriptenDependencies.cmake`). The
  SDK's C++ libraries are picked by the link flags. libzip
  (`util/wasm/build_libzip.sh`) has no exception or `setjmp` symbols, so one
  build of it serves both.

**Encoding: legacy** (`-sWASM_LEGACY_EXCEPTIONS=1`, also the 6.0.3 default).
The legacy instructions are in Chrome and Edge 95, Firefox 100 and Safari 15.2,
which is no newer than what the build needs anyway for shared memory. The
standard `exnref` encoding needs Chrome 137, Firefox 131 or Safari 18.4, and
6.0.3 ships its libpng and freetype `setjmp` variants only for the legacy one.
`startup.js` validates a small module with `try`/`catch_all` before anything is
reserved or downloaded, and a browser without it reads "This build of Luanti
needs WebAssembly exception handling ..." instead of a `CompileError`.

**Behaviour.** In both models `catch (...)` catches neither a JavaScript
exception nor a `longjmp`. In the native one, C++ destructors do run while either
passes through. The one place the engine relies on a JavaScript unwind, the
OPFS I/O thread's `emscripten_exit_with_live_runtime()`
(`src/database/sqlite_vfs_opfs.cpp`), has nothing to destroy but a pointer.

**A compiler bug in 6.0.3.** Its clang replaces the call that initialises an
extern `thread_local` with `unreachable` when the call is in a `catch` block or
in a destructor run by unwinding. Luanti's log streams are such variables, so
the first native build trapped in `Server::init()`, in a `catch` that logged.
The module passes LLVM's `-disable-cleanups` (compile and link) below Emscripten
7.0.5, which does not have the bug. It is a hidden LLVM option;
`util/wasm/test_wasm_exceptions.py` builds a probe with the module and runs it,
and with `--without-fix` shows whether an SDK still needs it.

**Debug and Profile.** A `native` link of either preset aborted in Binaryen
(`wasm-debug.cpp`, `AddrExprMap::add`) while rewriting the DWARF. Their links
add `-g0`, which takes the `-g` CMake repeats on the link command back:
function names and the source map stay, the DWARF inside `luanti.wasm` does not.
Debug with DWARF needs `-DWASM_EXCEPTIONS=js`.

**Checked** 2026-12-26 on the `native` Release build: every test of the CI
`browser` jobs, `test_join_launcher.py` and the SDK probes passed. The Debug and
Profile builds pass the client smoke test and enter a world.

**Measured** 2026-12-26, Emscripten 6.0.3, Release, one 4-core Linux host,
headless Chrome on SwiftShader, three rounds with the four builds in turn.
Frame times are `bench_frame_time.py` (30 s path, view distance 100,
`?render=offscreen`), startup is `bench_startup.py` (nine fresh profiles), Lua
is `bench_lua.py`. Medians; lower is better except for fps and steps/s.

| | js | native | native + SIMD | native + SIMD + LTO |
|---|---|---|---|---|
| `luanti.wasm` raw, B | 10,416,430 | 9,131,902 (-12%) | 9,165,900 | 10,520,995 |
| `luanti.wasm` Brotli 11, B | 2,597,484 | 2,412,526 (-7%) | 2,420,922 | 2,627,055 |
| `luanti.js` raw / Brotli, B | 494,308 / 94,979 | 466,251 / 92,877 | 466,250 / 92,881 | 466,452 / 92,805 |
| First visit, Brotli, B | 5,884,233 | 5,697,172 (-3%) | 5,705,581 | 5,911,638 |
| Startup: menu / world / total, ms | 452 / 2728 / 3190 | 451 / 2618 / 3088 | 449 / 2714 / 3152 | 467 / 2501 / 3093 |
| fps | 13.8 | 14.3 | 14.2 | 14.8 |
| Frame p50 / p95, ms | 73.7 / 95.4 | 70.6 / 88.8 | 70.3 / 94.3 | 68.2 / 86.2 |
| Server steps/s | 53.0 | 53.3 | 53.3 | 53.7 |
| `pcall`, no error, ns | 126 | 65 | 66 | 62 * |
| `pcall` + `error`, µs | 46.6 | 20.4 | 20.6 | 25.0 * |
| Engine call (`core.get_node`), ns | 477 | 456 | 469 | 453 * |
| Error raised by the engine, µs | 70.9 | 38.4 | 37.8 | 48.4 * |
| JSON write + parse, µs | 34.4 | 14.3 | 13.8 | 13.2 * |
| `on_generated`, one mapchunk, ms | 82.7 | 76.6 | 72.4 | crashed |

\* two runs; the benchmark then crashed (below).

Reading it:

- **Size and Lua:** native is clearly better. A `pcall` costs half, an error
  less than half, and the binary is 1.3 MB smaller before compression.
- **Frame time, startup, server rate:** no difference that stands out from the
  round-to-round spread (frame p95 ran from 81 to 100 ms for `native` alone).
  SwiftShader is not a GPU; none of this says what a real one does.
- **SIMD** adds nothing measurable beyond `native`, and would cost a second
  artifact or the browsers without it.
- **LTO with SIMD does not work** on 6.0.3, and the binary is larger. The native
  build trapped with `RuntimeError: null function` in
  `ModApiServer::l_log_slow_callback` (a virtual call through `warningstream`
  on the server thread); the `js` build of the same configuration failed earlier,
  while joining a world, with `TypeError: type incompatibility when transforming
  from/to JS`. Neither was diagnosed, and LTO without SIMD was not tried.
  `js` + SIMD without LTO runs.

**Decision: ship `native`, without SIMD or LTO, as one binary.** It is no worse
than `js` on any row and much better on the Lua and size ones. `js` stays an
option. The cost is the dependency on the workaround above; drop it with the SDK
move to 7.0.5 or later.

### SIMD

`-DWASM_ENABLE_SIMD=ON` reaches every target (IrrlichtMt, `EngineCommon`, Lua,
zstd, the client) and is recorded as `Module.luantiBuild.simd`. A SIMD build
has v128 instructions that a browser without SIMD rejects with an opaque
`CompileError`, so `startup.js` first validates a 31-byte module containing
`i8x16.popcnt` with `WebAssembly.validate()` and, if that fails, refuses with
"This build of Luanti needs WebAssembly SIMD ..." before anything is reserved
or downloaded. SIMD arrived in Chrome and Edge 91, Firefox 89 and Safari 16.4.
The default build is not a SIMD build, so no second non-SIMD artifact is
produced: that is only in scope once SIMD is the build that ships.

**On 6.0.3** the SIMD build did not compile: clang crashes selecting
instructions for what its SLP vectorizer makes of `Clouds::update()`.
`src/CMakeLists.txt` builds `client/clouds.cpp` without that vectorizer (and
outside LTO) in SIMD builds; try without after moving the SDK. Its size, frame
time and Lua speed are under "Exception model": no measurable gain in frame
time, so SIMD stays off.

**Measured** (2026-11-19, Emscripten 3.1.61, separate `build-wasm-simd`
configured with `-DWASM_ENABLE_SIMD=ON`): `-msimd128` is in the compile flags
of all 15 compiled targets (the "every target" fix: the client, `EngineCommon`,
the five Irrlicht object libraries and `IrrlichtMt`, Lua and its extensions,
zstd, jsoncpp, gmp, sha256; none without), the link
succeeds, `luanti.wasm` is 10,716,715 bytes (+74,790, +0.7% over the default)
and its disassembly has 25,913 lines with SIMD instructions against 0 in the
default binary. `Module.luantiBuild.simd` is `true`. In headless Chrome it
starts, reaches the launcher, and enters a `luanti_web` world on the 1 GiB and
512 MiB ceilings. With `WebAssembly.validate` forced to `false` (a browser
without SIMD) the page shows "This build of Luanti needs WebAssembly SIMD ..."
and asks for no memory at all. `util/wasm/test_memory_probe_browser.py` runs
that last check whenever it is served a SIMD build, and `test_startup.mjs` runs
the same logic against fakes on every build.

On 6.0.3 the SIMD build had stopped compiling: clang 23 crashed in instruction
selection on the vector form of the three clamps in `Clouds::update`, with
either exception model. That function is now left unoptimized in a SIMD web
build. Size, frame time and Lua timings on 6.0.3 are in "Exception model";
SIMD is not shipped.

### Exception model

`-DWASM_EXCEPTIONS=native|js` picks how C++ `throw`/`catch` and C
`setjmp`/`longjmp` work in every target; it is recorded as
`Module.luantiBuild.exceptions`. The default, and what ships, is `native`. It
matters more here than in most ports: `lib/lua` is compiled as C++, so every
`pcall`, Lua error and protected engine-to-Lua call is a C++ `try` or `throw`.

| | `js` | `native` |
|---|---|---|
| Flags, compile and link | `-fexceptions` | `-fwasm-exceptions -sSUPPORT_LONGJMP=wasm -sWASM_LEGACY_EXCEPTIONS=1` |
| A call inside `try` | goes through a JavaScript `invoke_*` wrapper | is an ordinary call |
| libpng and Freetype ports | `libpng-mt`, `freetype` | `libpng-mt-legacysjlj`, `freetype-legacysjlj` |
| Browsers | any that runs the build | Chrome and Edge 95, Firefox 100, Safari 15.2 |

The other ports (libjpeg, zlib, SQLite, SDL2, Ogg, Vorbis) and libzip call
neither `setjmp` nor `longjmp`, so one build of each serves both models. This
project compiles zstd, Lua, jsoncpp, gmp, sha256 and IrrlichtMt itself, so
they take the flags, and `emcc` picks the matching libc++ and libc++abi.

**Legacy encoding.** Emscripten 6.0.3 can emit the legacy `try`/`catch`
instructions or the standard `try_table`/`exnref` ones
(`-sWASM_LEGACY_EXCEPTIONS=0`). By the SDK's `tools/feature_matrix.py` the
legacy ones need Chrome 95, Firefox 100 and Safari 15.2, the standard ones
Chrome 137, Firefox 131 and Safari 18.4. The rest of the build already needs
about the former, so `native` uses legacy. Revisit when a browser announces
that it will drop them, or when the standard ones' floor is acceptable.

**An older browser.** For a `native` build only, `startup.js` validates a
36-byte module with a `try`/`catch` before anything is reserved or downloaded,
and says which browser versions are needed.

**Two things the compiler gets wrong.** Both came up with `native`, neither
with a warning, and `util/wasm/check_exception_model.py` looks for both by
compiling every C++ source to LLVM IR. CI runs it.

*It drops calls in `catch` handlers.* With `-fwasm-exceptions`,
clang 23 (Emscripten 6.0.3) leaves the `"funclet"` bundle off the call that
initializes a `thread_local` inside a handler, and the backend replaces such a
call with `unreachable`. Nothing warns. Two files are enough, at `-O0` as at
`-O3` and in both encodings:

	// defs.cpp
	#include <string>
	thread_local std::string t_name("set by the initializer");
	// main.cpp
	#include <cstdio>
	#include <string>
	extern thread_local std::string t_name;
	int main() {
		try { throw 1; } catch (int) { std::puts(t_name.c_str()); } // traps
	}

The engine's log streams are such variables: the first scan found 77 dropped
calls, in 28 files, all of them logging from a handler.
The first `native` build trapped in `Server::init()` while entering any world.
In a `native` web build each stream name is therefore a constant object that
gets the thread's stream from a function (`ThreadLogStream`, `src/log.h`);
other builds are unchanged. The check fails on any call the backend would
discard, so a new `thread_local` used in a handler is caught by name and not
at run time.

*It runs destructors around `setjmp` twice.* A `longjmp` is a Wasm exception
here, so the cleanups of the function that called `setjmp` run while it passes,
execution resumes at the `setjmp`, and they run again when the function
returns. A local `std::string` there is freed twice:

	struct Local { ~Local() { puts("destroyed"); } };
	int load() {
		Local local;
		jmp_buf env;
		if (setjmp(env)) return 0;  // "destroyed" is printed, then again
		longjmp(env, 1);
	}

The JPEG loader did this with the file name, so every broken JPEG, including
one in a server's media, corrupted the heap; the PNG writer had two
`unique_ptr`s in the same position. The Release tests passed regardless: only
the `Debug` build, with `SAFE_HEAP`, aborted. Keep such functions free of
objects with destructors. The check fails on a destructor that a call other
than a constructor unwinds into, within a function that calls `setjmp`.

An LTO build also optimizes at link time, which the check does not see.

**Debug and Profile builds carry no DWARF.** Binaryen in 6.0.3 asserts
(`!endMap.contains(span.end)`) when it rewrites the DWARF of a `native`
binary, at link time, in `EmscriptenDebug` and in `EmscriptenProfile`. Those
two link with `-g0 --profiling-funcs -gsource-map`: function names and source
maps, which browser developer tools use. Configure with
`-DWASM_EXCEPTIONS=js` for DWARF.

**Other differences.**

- Not every mix of models fails the link. A port built for the other model
  does (`undefined symbol: emscripten_longjmp`), and so does a C++ file built
  with `-fexceptions` into a `native` build, but a C++ file built with **no**
  exception flag links, and its `catch` blocks are never reached.
  `check_exception_model.py` also checks the flags, the prebuilt libraries and
  the linked output; CI runs it.
- In a `native` build destructors also run when a JavaScript exception, or a
  `longjmp`, crosses their frame; `catch (...)` intercepts neither.
  Emscripten leaves a thread's entry function with a JavaScript exception
  (`emscripten_exit_with_live_runtime()`, used by the OPFS I/O thread). There
  it only frees that thread's start record.

`util/wasm/test_exceptions_browser.py` raises and catches in the server, async
and mapgen environments, lets `ModError` and `LuaError` stop a world from four
threads, and makes libpng, libjpeg and Freetype take their `longjmp` paths.
`test_opfs_world_browser.py` covers the `DatabaseException` of a world that is
open in another tab.

**Measured** (2026-12-26, Emscripten 6.0.3, Release, headless Chrome with
SwiftShader, 4 cores). Times are the median of five runs, with the range; the
four builds took turns, one run each per round.

| | `js` | `native` | `native` + SIMD | `native` + SIMD + LTO |
|---|---|---|---|---|
| `luanti.wasm`, bytes | 10,416,430 | 9,134,130 | 9,168,447 | 10,648,444 |
| `luanti.wasm`, Brotli 11 | 2,597,484 | 2,411,481 | 2,420,053 | 2,632,427 |
| `luanti.js`, bytes | 494,308 | 466,251 | 466,250 | 466,452 |
| `luanti.js`, Brotli 11 | 94,953 | 92,816 | 92,803 | 92,887 |
| Page load to world, ms | 2793 (2727-2916) | 2598 (2521-2931) | 2797 (2485-3081) | 2731 (2555-2976) |
| Frame p50, ms | 62.8 (59.2-64.9) | 59.7 (57.4-61.7) | 57.9 (56.2-59.4) | 58.2 (56.0-63.7) |
| Frame p95, ms | 85.3 (80.6-87.3) | 80.3 (78.4-86.6) | 76.8 (73.5-79.6) | 75.4 (73.7-85.9) |
| Server steps/s | 54.1 (54.0-54.3) | 54.2 (53.8-54.7) | 54.3 (54.0-54.7) | 54.2 (53.6-54.9) |
| `pcall` that returns, µs | 0.127 (0.109-0.130) | 0.057 (0.052-0.068) | 0.068 (0.052-0.080) | 0.064 (0.051-0.066) |
| `pcall` of `error()`, µs | 38.2 (35.0-42.9) | 18.4 (17.1-18.8) | 17.7 (15.5-18.7) | 23.1 (20.4-23.5) |
| `pcall` of a C++ exception, µs | 604 (570-639) | 484 (435-507) | 453 (427-468) | 484 (443-501) |
| Plain API call, µs | 0.37 (0.31-0.38) | 0.34 (0.31-0.47) | 0.34 (0.26-0.35) | 0.31 (0.30-0.32) |
| One `on_generated` mapchunk, ms | 64.9 (50.6-65.8) | 60.9 (57.0-64.4) | 62.7 (50.7-64.6) | 62.2 (56.6-62.5) |

Sizes are from `gzip`/`brotli` on the build's files; load times from
`bench_startup.py` against a server on the same machine, so download size
hardly shows in them; frames and server steps from `bench_frame_time.py` (view
distance 100, offscreen render mode); Lua from `bench_lua.py`.

**Decision: ship `native`, without SIMD and without LTO.**

- `native` is no worse than `js` on any row. The binary is 12% smaller (7% as
  Brotli), `pcall` costs less than half, an `error()` caught by `pcall` is
  twice as fast and a C++ exception 20% faster. Load and frame times lean the
  same way, but their ranges overlap.
- It asks for Chrome 95, Firefox 100 or Safari 15.2, which is about what the
  threads and shared memory already need.
- SIMD changes neither size nor Lua. Its frame times are 3-4% lower, within
  the spread, and it would raise Safari to 16.4. SwiftShader says little about
  a real GPU: revisit with real-GPU numbers.
- LTO makes the binary larger than the `js` one and `error()` slower than
  plain `native`, for no clear gain, and `check_exception_model.py` cannot see
  what it does at link time. (Its optimized bitcode, kept with
  `-Wl,--save-temps`, was scanned once by hand for dropped calls: none.)
- No second binary: nothing here would justify the cache and CI cost.

The cost of `native` is the two miscompiles above. Both are now checked in CI,
and `-DWASM_EXCEPTIONS=js` stays as the way back should a third show up.

### Allocator trial

`-DWASM_MALLOC=mimalloc` (`-sMALLOC=mimalloc`) against the default dlmalloc,
Release preset, Emscripten 3.1.61, one set of objects relinked (the allocator
is a link option, so nothing was recompiled and the two binaries differ only
by it). Measured with `util/wasm/bench_startup.py`: a fresh browser profile per
run, headless Chrome on SwiftShader, `luanti_web`, view distance 100, five
runs, heap read 10 s after the game loop starts. The shared host was running
other builds, so the run-to-run spread is wide; a second default run is
included as the noise floor. Run order: default, mimalloc, default again.

| | default #1 | default #2 | mimalloc |
|---|---|---|---|
| `luanti.wasm` | 10,641,925 B | 10,641,925 B | 10,802,763 B (**+160,838, +1.5%**) |
| `luanti.js` | 467,558 B | 467,558 B | 469,982 B |
| Menu (navigation to Play enabled), median (range) | 1296 ms (766-1461) | 972 ms (743-1612) | 1045 ms (933-3106) |
| World ready (Play to game loop), median (range) | 12054 ms (9744-14580) | 11207 ms (10467-13245) | 10799 ms (9855-12405) |
| Total, median | 13075 ms | 12179 ms | 11735 ms |
| Committed heap (`memory.buffer.byteLength`) | 256 MiB | 256 MiB | 368.8 MiB in 4 of 5 runs, 307.2 in one |
| Allocator break (`sbrk`), median (range) | 187 MiB (186-190) | 139 MiB (136-187) | 366 MiB (262-366) |

Reading it:

- **Size:** the binary got larger, not smaller.
- **Startup:** mimalloc's median total is 10.2% below default #1, but default
  #2 is 6.9% below default #1 with the same binary, and the spread of a single
  build (about 4.3 s) is several times the difference. Indistinguishable.
- **Heap:** the only unambiguous difference, and the wrong way. The lowest
  mimalloc run (262 MiB) is above the highest default run (190 MiB); mimalloc
  pushes the committed heap past its 256 MiB start, dlmalloc does not. The
  break wanders for dlmalloc (136-190 MiB) because it also measures how far
  world generation had got at the 10 s mark; the committed heap is the steadier
  number.
- One earlier five-run batch of the mimalloc build did not finish within a
  560 s timeout and printed nothing (its output was lost to pipe buffering).
  Two later batches ran 6 of 6 runs to completion. The stall was not
  reproduced and its cause is unknown; it is mentioned because it happened on
  the mimalloc build.

**Decision: rejected.** The rule was to switch only if both size and startup
improve. Size got worse and startup did not improve beyond the noise, so
`WASM_MALLOC` stays empty. `bench_startup.py --compare` applies that rule and
prints the verdict; CI runs the trial as a separate, non-gating, non-deployed
artifact (the "Relink with mimalloc" steps at the end of the `release` job in
`.github/workflows/wasm.yml`, relink only, pushes and manual runs) so the
answer is re-checked on the pinned SDK. Not measured: frame time, or a world
big enough to need more than the initial 256 MiB under dlmalloc; this trial
only asks whether mimalloc is a free win at startup and in size, and it is not.

**It also corrupts memory** (2026-12-26, 6.0.3): a mimalloc build fails
`test_exceptions_browser.py --scenario caught` with a garbled canvas selector
(`querySelector`: `'(A5' is not a valid selector`), with either exception model
and on `main` before "Exception model" landed. The cause is not known. Do not
ship mimalloc without finding it; the CI trial only times startup.

### Download sizes

`util/wasm/package_demo.py` prints the table below at the end of every
packaging run (`util/wasm/size_report.py`; `--size-report PATH` writes the
same numbers as JSON, and CI uploads that as `luanti-wasm-size-<sha>` and in the
job summary). Brotli is quality 11, the best case for the file: Cloudflare
Pages compresses on the fly at a lower quality. Measured 2026-12-26, Release,
default allocator, native exceptions, Emscripten 6.0.3, bytes:

| File | Raw | gzip -9 | Brotli 11 |
|------|-----|---------|-----------|
| `luanti.wasm` | 9,133,870 | 3,314,491 | 2,411,438 |
| `luanti.js` | 466,203 | 109,541 | 92,850 |
| `core` package | 9,350,957 | 4,377,066 | 3,148,568 |
| First visit (every shell file + `core`) | 19,102,750 | 7,852,107 | 5,696,051 |

Engine files by themselves: 9.6 MB raw, 2.5 MB as Brotli. These are the bytes
the budget check in #86 should compare; nothing here fails a build.

**`wasm-opt` on the packaged binary.** The link already runs Binaryen `-O3`
(see "Which `-O` applies where"). `package_demo.py --wasm-opt-trial` runs it
again on a *copy* of `luanti.wasm`, with the features of the link's own step,
and reports the difference without changing the release:

| Second pass | Raw | gzip -9 | Brotli 11 |
|-------------|-----|---------|-----------|
| `-O3` | 9,130,272 (-0.0%) | 3,310,017 (-0.1%) | 2,407,866 (-0.1%) |
| `-Os` | 9,121,492 (-0.1%) | 3,312,266 (-0.1%) | 2,408,760 (-0.1%) |

It is **not shipped**: on 6.0.3 it saves next to nothing. (On 3.1.61, with
JavaScript exceptions, it saved 5% of the Brotli size.)

### Thread workarounds

Three `__EMSCRIPTEN__` workarounds predate the pthread pool and are now
settings (defaults keep the old behaviour until measured):

| Setting | Was | Default |
|---------|-----|---------|
| `wasm_mesh_app_thread_items` | `processOnThisThread(4)` every client step (`src/client/client.cpp`) | `4` (`0` = off) |
| `wasm_mesh_threads` | forced one mesh thread (`mesh_generator_thread.cpp`) | `1` (`0` = normal auto) |
| `wasm_server_min_receive_ms` | 5 ms `Receive()` floor (`server.cpp`) | `5` (`0` = off) |
| `wasm_schematic_slice_nodes` | (new) nodes `core.place_schematic_sliced` fills per server step, never fewer than one mapblock | `4096` |

Removing one: set it to `0` in `minetest.conf`, run
`test_async_main_loop.py` and `test_first_playable.py`, and compare frame
times and mesh latency before flipping the default.

### Server step budget

Goal: no server step holds its thread for more than 50 ms, and when one does,
the page can say which one.

**What the canvas waits for.** The engine runs on application workers
(`-sPROXY_TO_PTHREAD=1`), and the server and emerge threads are workers of
their own. A long Lua callback therefore stops the *server* (input handling,
block sending, every other mod), and anything that needs the script lock. It
does not stop the render loop, which does not take that lock. What a player
sees is dig and place feedback arriving late, or blocks arriving late.

**Recording it** (`Module.luantiPerf`, ring version 3). Each frame record
carries three more numbers (`client/web/perf.js`):

| Field | Meaning |
|-------|---------|
| `stallMs`, `stallKind` | the worst stall reported since the previous record: `luaCallbacks` (one batch of server Lua callbacks, `ScriptApiBase::runCallbacksRaw`) or `schematicPlace` (`core.place_schematic`, or one slice of a sliced place) |
| `serverStepMs` | the longest `Server::AsyncRunStep` that ended since the previous record, including time spent waiting for the script lock an emerge thread holds during `on_generated` |

`summary()` adds `stallMs`, `serverStepMs` (distributions) and `worstStall`
(`{ms, kind, frame}`). A server Lua callback that runs 50 ms or longer is also
one `warningstream` line, from `core.run_callbacks` (`builtin/common/register.lua`),
which times each callback only where `core.slow_callback_us` is set (the web
server's Lua, `l_server.cpp`):

```
WARNING[Emerge-0]: Slow server callback: mod "some_mod", register_on_generated callback took 196.203 ms (budget 50 ms)
```

Logging only: nothing interrupts a callback (a `lua_sethook` that yields
mid-callback would corrupt the sandbox).

**What ran long.** Every game here generated its chunks in a main-environment
`core.register_on_generated` callback, under the env lock. Native Debug build,
`luanti_web`, the stages of one `lw_world` call (one mapchunk, 80x80x80 nodes,
over nine chunks):

| Stage | ms |
|-------|----|
| `vm:get_data()` + `get_param2_data()` | 52-66 |
| Lua stamp of every op and map inside the chunk | 7-25 |
| `vm:set_data()` + `set_param2_data()` | 31-38 |
| `vm:calc_lighting()` | 68-122 |
| `vm:write_to_map()` + `update_liquids()` | 16-21 |
| **whole callback** | **195-270** |

The Lua stamp is the small part (`util/content/test_luanti_web_maps.py`,
`test_stamp_work_per_call`, holds it at 48,000 cells a chunk). The rest is the
engine moving the nodes through Lua tables and lighting them.

**Generation runs in the mapgen environment.** Each game's generator is now a
`mapgen.lua` registered with `core.register_mapgen_script` (`doc/lua_api.md`,
"Mapgen environment"). It stamps and lights the chunk's VoxelManip on the
emerge thread, before the chunk is in the map, so it holds no lock the server
waits for and writes the chunk once. `builtin/common/mapgen_box.lua` is the
part the five games share; it reuses the node and `param2` buffers, and leaves
`param2` alone where nothing in a chunk turns a node. What needs the live map
stays in the main environment: liquid updates, and in `luanti_web`
`on_construct`, node timers and infotexts. `lw_world` passes the build order to
`mapgen.lua` with `core.ipc_set`, and the positions that need `on_construct`
come back through `core.save_gen_notify`.

`util/content/compare_worldgen.py --baseline <ref>` generates a world with each
of two revisions on a native server and compares node, `param2`, light,
metadata and node timers of every mapblock (for `luanti_web` also after
`/lw_schem place`, the `/lw_export` file, and a world saved by the old games
reopened with the new ones). The move changed none of them in any of the five
games. It is a tool for refactors, not a CI step: an intended map edit fails it.

**Measured, WASM Release** (`test_first_playable.py` and a probe mod timing the
callbacks; headless Chromium on a CI-class x86 container, `luanti_web`, ranges
over several runs):

| | Main environment | Mapgen environment |
|-|------------------|--------------------|
| Worst `stallMs` | 134-163 | 22-35 |
| Longest main-environment `on_generated`, ms | 132-161 | 8-11 |
| All of them over the 23 startup chunks, ms | 1250-1477 | about 50 |
| Slow server callback warnings from `lw_world` | 9-10 | 0 |
| Join click to world ready, s | 1.98-2.27 | 2.02-2.32 |
| Last startup chunk generated, s | 3.53-3.82 | 3.13-3.47 |
| Longest `serverStepMs` | 160-281 | 152-208 |

One run each of the other games, before and after:

| Game | Worst `stallMs` | Longest main-environment callback, ms | World ready, s |
|------|-----------------|---------------------------------------|----------------|
| `flower_island` | 186.5 → 7.6 | 185.7 → 5.7 | 1.38 → 1.23 |
| `rollercoaster` | 231 → 10.1 | 230 → 8.8 | 1.30 → 1.34 |
| `log_ride` | 206 → 9.4 | 204 → 6.7 | 1.38 → 1.32 |
| `spire_tunnel` | 205.5 → 7.4 | 205 → 5.4 | 1.29 → 1.25 |

**What is still over budget.**

* The longest server step is the periodic map save
  (`server_map_save_interval`, 5.3 s), which writes the blocks generated since
  the last one: 150-200 ms in the first interval, under 100 ms after. It did so
  before this change too. `serverStepMs` therefore stays above 50 ms on a fresh
  world, and `--step-budget-ms 50` is not on in CI.
* The emerge thread still spends 80-250 ms on a chunk with content in it. It
  delays that chunk's arrival, not the server step.

`test_first_playable.py` prints the record on every run and fails above a
budget when given `--step-budget-ms 50`. `stallMs` counts main-environment
callbacks only, so it does not see the mapgen script.

**Sliced place** (`src/mapgen/mg_schematic_sliced.h`). `core.place_schematic_sliced`
(web build only, documented in `doc/lua_api.md`) places a schematic a few
mapblocks per server step: `Server::stepSlicedPlacements()` runs one slice of
the oldest queued placement per step, under the envlock, and calls the Lua
callback after the last. Native builds keep `core.place_schematic` as it was
and do not have the function. The slicer itself is plain C++ (it needs no
Emscripten), which is how `TestSchematicSliced` checks it: on a `DummyMap` the
end state of a sliced place equals `Schematic::placeOnMap`'s for every node of
the area and a block of margin (content, `param2` and the light in `param1`),
for all four rotations, forced and unforced, and for one block or several per
slice. It places from the bottom up: lit from the top down, the light differs
from the one-shot result along slice borders. A schematic with probabilities
other than "always" draws its random numbers in another order, so the nodes
that survive differ, as they do between two `place_schematic` calls.

`lw_world` uses it in `/lw_schem place` (`restamp`), the only place it puts a
whole piece down in one go: on the web build each instance goes through the
engine with `force_placement`, then `on_construct` and the infotext labels are
applied, as the voxel-manipulator path does. Measured natively (Debug), with
the guards swapped for a test macro and a probe mod that wrecks a map's
footprint and puts it back: the Waterfall cascade (58,240 cells, the biggest
box) goes down in 23 slices of 1.3-12 ms each at the default budget, and the
snowy mountain (44,800) comes back exactly as the generator made it: same node
and `param2` at every position, same infotexts, through either path.

**Before the next maps (#130-#135).** `map.sqlite` I/O still goes through the
browser main thread (#117), which stalls the server whatever Lua does;
slicing on top of that still freezes proxy mode. Land #117 first.

### WebGL context

`CIrrDeviceSDL_web.cpp` tries WebGL2+explicit swap, WebGL2, WebGL1+explicit swap,
WebGL1 (`?webgl=1|2` forces one version). Attributes: `powerPreference:
high-performance`, `preserveDrawingBuffer: false`, `antialias: false` (the
offscreen back buffer is what is rendered to). The context actually created is
logged and exposed as `Module.luantiWebGLInfo`. Its attributes are read back
from the context (`gl.getContextAttributes()`, `client/web/webgl_info.js`, run
on whichever thread owns the context), so a browser that refuses
`high-performance` or an alpha channel is reported as such; only `render`,
`attempt` and `explicitSwap` are the engine's own. `test_client_browser.py`
asks the engine to read the context again
(`Module._luanti_debug_query_webgl_attributes()` → `Module.luantiWebGLInfoNow`)
and compares, in either render mode. Before this the offscreen path reported
`powerPreference` as `HIGH_PERFORMANCE` whatever the browser had granted.

**Software renderers.** The context is created with
`failIfMajorPerformanceCaveat: false`, so a browser with no usable GPU still
hands out SwiftShader or llvmpipe. `Module.luantiWebGLInfo.softwareRenderer`
(from `WEBGL_debug_renderer_info`) says so, and so does
`Module.luantiWebGLProbe`, read from a throwaway context at page load so the
launcher knows before the engine starts. Then defaults, not settings, are
lowered: view distance 60 (`launcher-start.js`, only while nothing chose one)
and render scale 2 (`perf.js`, never over a pinned `?scale=`). CI runs on
SwiftShader, so its tests pass an explicit `view=60`.

`desynchronized` (a low-latency canvas that skips compositor synchronisation)
**is** available: the pinned Emscripten 6.0.3 has
`EmscriptenWebGLContextAttributes.desynchronized` and passes it to
`getContext()`, and the offscreen path creates its context in our own JS. An
earlier note here said otherwise. It is off by default and opt-in with
`?desync=1` (`Module.luantiWebGL.desynchronized`), applied in both render
modes; `Module.luantiWebGLInfo.desynchronized` says whether the browser granted
it. **Not measured yet**: input-to-photon latency with and without it needs a
real display and a high-speed or photodiode rig, which CI (headless
SwiftShader) does not have. In offscreen mode the frame reaches the page as an
`ImageBitmap` on a `bitmaprenderer` canvas, so a hint on the worker's
`OffscreenCanvas` may change nothing the player sees; check that before making
it a default.

On `webglcontextlost` the engine pauses presenting and the launcher shows an
overlay, flushes IndexedDB, and offers a reload. In proxy mode
`webglcontextrestored` then rebuilds the GL resources in place (next
section) and the game resumes without a reload. In offscreen mode the engine
does the same on a new context of its own.

### Context restore

Both render modes. In proxy mode the browser restores the lost context;
offscreen, the engine replaces it (end of this section). In proxy mode, while
the context is lost, `CIrrDeviceSDL::run()` checks at the start of each frame
whether the context is alive again (`emscripten_is_webgl_context_lost()`, or
the restored event). As soon as it
is, it runs `restoreAfterContextLoss()` on the engine thread, before anything
is drawn. Waiting only for the event is not enough: the event reaches the
engine thread while `SwapWindow()` idles, after one frame has already been
drawn on the revived context with dead objects. That produced about 180 WebGL
`INVALID_OPERATION` warnings, after which Chrome stops reporting errors for
the context. The rebuild has three steps:

1. Main thread (`restoreEmscriptenContextState()`): Emscripten's own state for
   the context was created on the lost one. It re-enables the extensions
   (`initExtensionsDone = false; GL.initExtensions()`), recreates the
   `FULL_ES2` temporary buffers (`GL.generateTempBuffers`), and recreates the
   `OFFSCREEN_FRAMEBUFFER` FBO, its colour and depth targets and the blit
   program (`GL.createOffscreenFramebuffer`).
2. `COpenGL3DriverBase::recreateAfterContextLoss()`: a new cache handler and
   the initial GL state. Every GL name is forgotten, not deleted, and created
   again inside the same object, so the `ITexture*` pointers and material IDs
   the scene holds stay valid:
   - Hardware buffers (`HWBufferList`), the quad index buffer and the
     client-array and joint buffers drop their names. The mesh buffers still
     hold their vertices, so each re-uploads on its next draw. Nothing is
     re-meshed.
   - The built-in and 2D programs are recompiled from the same
     `client/shaders/Irrlicht` files (`COpenGL3MaterialRenderer::recompile`).
     Uniform indices keep their old order, because callbacks cache them.
   - Every texture gets a new GL texture of the same type, format and size.
     Kept images (font pages, `ETCF_ALLOW_MEMORY_COPY`) are uploaded again,
     render targets need none, and textures named after a file (menu images)
     are read again from that file.
   - Render targets get new FBOs and reattach on their next use.
3. The handler `Game` registers (`setContextRestoreHandler`):
   `TextureSource::reuploadAfterContextLoss()` rebuilds every texture's image
   from the source images it caches (array textures layer by layer) and
   uploads it into the same texture. `guiScalingCacheReupload()` rescales the
   GUI scaling cache from its kept source images.
   `ShaderSource::recompileAfterContextLoss()` regenerates each shader's
   source and recompiles it into the material it already has
   (`rebuildShaders()` would hand out new material IDs). It also bumps
   `g_shader_program_generation`, so every cached uniform value is sent again.

`g_webglContextLost` is cleared only after all three steps succeed and the
context is still alive. The launcher shows "Restoring graphics…" during the
rebuild and hides the overlay after the next successful
`emscripten_webgl_commit_frame()` (`notifyContextRestored`). If any step fails
(`notifyContextRestoreFailed`), the overlay and its reload button stay, and
persistence has already been flushed when the context was lost. The minimap
redraws its own textures on its next update.

Copies this relies on, none of them new: `SourceImageCache::m_images`,
`ShaderSource::m_sourcecache` and `m_shaderinfo_cache`,
`CVertexBuffer`/`CIndexBuffer::Data`, `CGUITTGlyphPage` images, and
`g_imgCache`. Spike notes: issue #95.

Offscreen mode cannot get its context back: the `webglcontextlost` event of
the worker's `OffscreenCanvas` is dispatched only by the worker's event
loop, which never runs, so nothing can call `preventDefault()` on it, which
is what allows a restore. Listening for it would change nothing. Instead,
from 500 ms after the loss and then every 500 ms, `run()` calls
`restoreAfterContextLoss()`, which first asks
`luanti_offscreen_replace_context()` for a new context of the same WebGL
version on a new `OffscreenCanvas`. That context takes the lost one's place
under the same Emscripten handle: `GLctx`, extensions, the `FULL_ES2` temporary
buffers and the client-array state are set up as `GL.registerContext()` does.
Step 1 is not needed (there is no `OFFSCREEN_FRAMEBUFFER`), and steps 2 and 3
are the same as in proxy mode. If the browser refuses a new context, for
example while its GPU process restarts, the overlay stays and the next
attempt follows 500 ms later. The overlay is hidden after the next frame
posted to the page.

`?glrestore=off` (`Module.luantiWebGL.restore = "off"`) keeps the reload-only
behaviour. `?glrestore=fail` makes every rebuild fail, which is how
`test_webgl_context.py --scenario lose` tests that path. `--scenario restore`
loses and restores the context, then checks for no reload, a drawn world, no
stale-object WebGL warnings, a dig the server logs, and the saved world. On
SwiftShader it passes in both modes (2026-12-25). The dig used to fail in
either mode, with or without a context loss, and it was the test's fault: it
turned the view down by 40 units, taken for more than a quarter turn, but
`mouse_sensitivity` makes that 8 degrees, so there was only something to dig
when the random spawn faced a slope. It now aims at the ground a step away.

### FULL_ES2 audit

`-sFULL_ES2=1` makes Emscripten's GL layer accept OpenGL ES 2.0's client-memory
arrays, which WebGL does not: `glVertexAttribPointer` with no buffer bound and
`glDrawElements` with an index pointer. It does so by tracking every attribute
call in JS, looping over all `MAX_VERTEX_ATTRIBS` slots before and after every
draw (`GL.preDrawHandleClientVertexAttribBindings` and its post twin), and, for
a client array, uploading it to a temporary VBO. It does not change how draws
are proxied: they are asynchronous either way.

**Does anything draw from client memory?** Not in the web build of the GLES2
driver. Every call site, in `irr/src/OpenGL/Driver.cpp` (the only GLES2 draw
code; `COpenGLDriver.cpp` is the desktop fixed-function driver and is not built
here, and `src/` makes no GL calls of its own):

| Call site | Vertex data | Index data |
|-----------|-------------|------------|
| `drawBuffers()` (every mesh; `setMinHardwareBufferVertexCount(1)` puts every buffer on a VBO) | the mesh's VBO, `verticesBase` 0 | its element VBO |
| `drawGeneric()` (`drawVertexPrimitiveList`, 2D lists) | `bindClientVertexBuffer()` uploads to `ClientVertexVBO`, then `vertices = nullptr` | `bindClientIndexBuffer()` uploads to `ClientIndexVBO`, then `indexList = nullptr` |
| `drawArrays()` (2D lines, quads, 3D lines) | `bindClientVertexBuffer()` | none |
| `drawElements()` (`draw2DImageBatch`) | `bindClientVertexBuffer()` | `bindClientIndexBuffer()` |
| weights and joint IDs in `drawBuffers()` | the weights VBO bound for the call | n/a |

`beginDraw()` is entered with `verticesBase == 0` in every row, so each
`glVertexAttribPointer` carries an offset into a bound `ARRAY_BUFFER`, and
`glDrawElements` an offset into a bound `ELEMENT_ARRAY_BUFFER`. The web
branches for `verticesBase != 0` in `beginDraw()`, left over from the
client-memory days, are gone; it asserts 0 there. The context-restore code (`luanti_offscreen_replace_context`,
`restoreEmscriptenContextState`) already tolerates a build without the
emulation: it touches `clientBuffers` and `generateTempBuffers` only when they
exist.

**Status: off by default since 2026-12-25.** `-DWASM_FULL_ES2=ON` links with
it, and `Module.luantiBuild.fullEs2` says which kind of build a page is
running. A missed path would not fail loudly (WebGL raises
`INVALID_OPERATION` and skips the draw), so the default waited for this
matrix: two Release links of the same objects, `test_first_playable.py` (all
eight cells passed: 8 nodes placed, 6 dug, saved, and entered again after a
reload) and `bench_frame_time.py` (three runs per cell, ON and OFF
alternating; SwiftShader, 4 cores; medians, with the range of the runs).

| Cell | first playable, ON / OFF | frame p50 ms, ON | frame p50 ms, OFF | frame p95 ms, ON / OFF |
|------|--------------------------|------------------|-------------------|------------------------|
| WebGL2, proxy | pass / pass | 103.8 (100.8-141.2) | 114.3 (98.0-117.5) | 137.7 / 151.5 |
| WebGL2, offscreen | pass / pass | 90.2 (70.7-100.6) | 78.3 (73.5-101.1) | 116.3 / 108.4 |
| WebGL1, proxy | pass / pass | 102.0 (88.5-120.3) | 104.6 (90.5-111.4) | 135.9 / 142.9 |
| WebGL1, offscreen | pass / pass | 66.0 (62.9-78.7) | 70.8 (67.2-74.1) | 91.9 / 99.5 |

The host was noisy: one cell varies more between its own runs than between ON
and OFF. Over the 12 pairs, the mean frame time OFF / ON is 0.998 (standard
deviation 0.083), so there is no regression, and no gain to see either. At
320x180, where drawing pixels costs less, six WebGL2 pairs give 0.968
(standard deviation 0.058). Not measured on a real GPU.

Neither mode logged a WebGL error about a draw. WebGL1 with proxied GL logs one
`INVALID_ENUM: texParameter: invalid parameter name`, ON and OFF alike.

The WebGL1 cells first failed in both links with `Failed to create the texture
"lowres_depth"`: the driver looked for `GL_OES_depth_texture`, which WebGL1
calls `WEBGL_depth_texture`, so a world drawn at a reduced render scale (the
default start on a software renderer) could not get its depth buffer.
`DriverGLES2.cpp` accepts the WebGL name now. The `webgl1` scenario of
`test_webgl_context.py` had not noticed, because it never checked that frames
were being drawn; it does now.

### Thread pool sizing

`-sPTHREAD_POOL_SIZE` pre-spawns workers so a `std::thread` does not have to
round-trip through the browser main thread (which is also servicing proxied
GL) before it can start. A pool that is too small does not fail: the glue makes
a worker on demand, which is the slow path the pool exists to avoid, and an
`ASSERTIONS` build (RelWithDebInfo / Profile) prints "Tried to spawn a new
thread, but the thread pool is exhausted". Too large wastes a worker (stack,
JS realm, a copy of the module) each.

What the engine starts, counted from the sources (not yet measured in a
running build):

| Thread | Count |
|---|---|
| Application (`main`, the `PROXY_TO_PTHREAD` thread) | 1 |
| `ServerThread` | 1 |
| Connection send + receive, server and client | 4 |
| `OpenALSoundManager` | 1 |
| OPFS SQLite I/O thread (`sqlite_vfs_opfs.cpp`) | 1 |
| Emerge threads | `min(4, max(1, cores - 2))`, further capped by memory / 1 GiB (musl reports little on the web, so probably 1) |
| Mesh update threads | `wasm_mesh_threads`, default 1 |
| Async Lua environment | starts at 1, grows with load up to `cores - 2` (not bounded by the pool) |

So 8 are always there and 2 to 8 more depend on the machine. The default is
now `8+Math.max(2,Math.min(navigator.hardwareConcurrency||4,6))`: 10 on a
small machine (the old fixed number, so nothing gets smaller), 14 at six cores
and above. The cap is the same 14 the issue proposed; `hardwareConcurrency + 4`
alone was rejected because it would give 6 on a 2-core phone, below the 8
threads that exist whatever the core count. This is a derived number, not a
measured one: whether 14 is too many idle workers on a big machine, or too few
once async Lua scales, is what the procedure below is for.

To measure it, in a Profile build (`ASSERTIONS` on):

1. Load the page, start a world, play for a minute (dig, walk to load new
   map blocks, open the inventory).
2. The console prints `Luanti: thread pool N workers (R running, I idle), S at
   start` when the engine starts. Call `Module._luanti_debug_thread_pool()`
   from the console and read `Module.luantiThreadPool`: `total` above `atStart`
   means threads outran the pool and the pool should be that much bigger;
   `idle` still well above zero after the world is running is what the pool
   could give back.
3. Search the console for "thread pool is exhausted".
4. Repeat on a 4-core and an 8-core-or-more machine, since the variable part
   follows the core count. Change the pool
   with `-DWASM_PTHREAD_POOL_SIZE=<n or expression>`.

`test_client_browser.py` prints the pool of the run it starts (and checks only
that the engine reports one), so the number is in every CI log.

### Render thread

`WASM_RENDER_THREAD` (CMake, default `auto`) picks which thread owns the
WebGL context; `?render=proxy|offscreen|auto` overrides it per page load, and
`Module.luantiWebGLInfo.render` reports what was actually created.

| Mode | WebGL owner | GL calls | Presenting a frame |
|------|-------------|----------|--------------------|
| `proxy` | browser main thread | proxied from the engine worker: draws and state asynchronously, calls that return something synchronously ("Proxied calls that returned early") | `emscripten_webgl_commit_frame()` blits the `OFFSCREEN_FRAMEBUFFER` FBO |
| `offscreen` | engine worker, on an `OffscreenCanvas` it creates | direct | `transferToImageBitmap()` posted to `client/web/present.js`, shown through a `bitmaprenderer` context on `requestAnimationFrame` |
| `auto` | `offscreen` if the browser can create the worker context, otherwise `proxy` | | |

The context ladder in `createBrowserWebGLContext()` (`CIrrDeviceSDL_web.cpp`) tries
offscreen WebGL2 and WebGL1 first (not in `proxy` mode), then the four proxied
attempts. A forced `offscreen` never falls back, so tests can tell the modes
apart.

Why not `-sOFFSCREENCANVAS_SUPPORT` and `transferControlToOffscreen()`, as
first planned:

- A canvas transferred to a worker presents only when that worker returns to
  its event loop (`commit()` is gone from browsers). The engine loop never
  returns, which is why the earlier attempt left the game blank.
- With `OFFSCREENCANVAS_SUPPORT`, Emscripten transfers `#canvas` on the main
  thread as soon as a context with `explicitSwapControl` is created, which is
  the first attempt of the proxied ladder; the fallback path would no longer
  be the path that ships today.
- A transferred canvas can no longer be resized from the main thread, and the
  DOM event targets SDL registers on would need rerouting.

The worker-created `OffscreenCanvas` avoids all three: `#canvas` stays an
ordinary DOM canvas (input, pointer lock, fullscreen and layout are
unchanged), the fallback is still possible after a failed worker context
because `#canvas` is untouched until the first frame, and no link flags
change. The context is registered with `GL.registerContext()`, after which
Emscripten's GL trampolines call WebGL directly because the calling thread
owns the context.

Transport: the worker posts `{luantiFrame: ImageBitmap, luantiAck: ptr}` with
the bitmap transferred, not through Emscripten's worker command channel,
whose message format changed between releases (string commands in 3.1.x,
numeric ones in 6.x). `present.js` wraps `window.Worker` before the pthread
pool exists and listens for that field on every worker; Emscripten's own
handler ignores messages without a `cmd`. The context is torn down on the
worker too (`luanti_offscreen_destroy_context()`): without
`OFFSCREENCANVAS_SUPPORT`, `emscripten_webgl_destroy_context()` always runs
on the main thread, which has no such context.

Post-processing works in both modes since the fix described in
"Post-processing".

Pacing: one frame waits for the display while the worker renders the next.
`present.js` acknowledges frames on `requestAnimationFrame` through a counter
in shared memory, so the worker runs no faster than the display. Letting it
run ahead (two in flight and a 100 ms cap on the wait) rendered frames the
page then dropped, and on SwiftShader the extra GPU work starved the
compositor: `requestAnimationFrame` fell from 13 Hz to 2 Hz. A hidden page
acknowledges immediately; the 1 s cap on the wait is only a safety net.

Context loss in offscreen mode: the worker never runs the `webglcontextlost`
event, so `SwapWindow()` polls `isContextLost()` and calls
`Module.luantiLauncher.notifyContextLost()`, which shows the same overlay as
the DOM event. The engine then replaces the context (see "Context restore").
`Module.luantiLauncher.debugLoseContext()` triggers a loss in either mode.

Per-frame main-thread queries are gone in both modes: canvas layout,
visibility and pointer-lock state are published into shared memory by
main-thread listeners (`installBrowserPageState()`), instead of synchronous
`MAIN_THREAD_EM_ASM` / `emscripten_get_*_status` calls from the frame loop.
OpenAL calls from the sound thread are still proxied synchronously.

### Post-processing

On by default on WebGL2 (`enable_post_processing`, with `mip_map`), in both
render modes; off on WebGL1, as on Android (no reliable depth textures).
`defaultsettings.cpp` runs before there is a context, so
`RenderingEngine::RenderingEngine()` sets the two defaults right after the
device is created, from the version of the context actually created
(`porting::emscripten_webgl_version()`, which reads
`Module.luantiWebGLInfo.version`). `?webgl=1` or a browser without WebGL2
therefore keeps them off. Every reader of the two settings runs after that
point, and a value the player set still wins. Bloom, volumetric light, auto
exposure, tone mapping and FXAA keep the engine's defaults (off).

Why it used to fail: up to 2026-12-18, with post-processing forced on, the
terrain faded into the sky colour while flying the `bench_frame_time.py` path
in both modes, until only the sky, a stray triangle and the HUD were left.
The cause was not a render-target format or the `OFFSCREEN_FRAMEBUFFER` blit
but stale depth. `beginScene()` calls `COpenGLCoreCacheHandler::
invalidateCachedState()` (web only) to resynchronise the GL state cache after
`emscripten_webgl_commit_frame()`. It inverted the cached cull-face, depth-test
and depth-mask flags. That only re-issues a call when the next wanted value
already matches the real state, and it skips exactly the calls that change
it. A frame ends with depth writes off (the HUD), so the cache then said
"on", the depth clear that starts the next frame ran with depth writes off,
and the 3D pass, which with post-processing draws into its own depth texture,
was tested against the previous frames' depth. Geometry further away than
anything drawn before never passed. Without post-processing the browser
hands each frame a fresh default framebuffer in offscreen mode, which hid the
bug. The cache now puts the real state back to what it records, so the next
change is always issued.

Checked on SwiftShader (2026-12-18) along the benchmark path, with
screenshots every 2.5 s: terrain stays drawn in both modes with
post-processing alone and with bloom, volumetric light, auto exposure, tone
mapping and FXAA together (`docs/wasm-issues/images/webgl2-post-processing.jpg`).
The `RuntimeError: null function` that forced-on post-processing used to
raise in proxy mode (2026-11-11) was not post-processing's: see "Proxied
calls that returned early". The colour
targets are `RGB10_A2` (`post_processing_texture_bits` 10) with a
`DEPTH_COMPONENT24` depth texture; bloom and exposure use `RGBA16F`, which
needs `EXT_color_buffer_float` (enabled by Emscripten's `GL.initExtensions()`
whenever the browser offers it; without it the engine skips bloom and
exposure with a warning). Frame times are in "Frame-time baseline".

The few `glDrawElements: Insufficient buffer size` WebGL warnings per session
that proxy mode logged (offscreen: none) had the same cause, and are gone.

### Proxied calls that returned early

Fixed 2026-12-25. This was the memory corruption of the proxied render mode:
the `EmscriptenProfile` build that aborted within seconds, the
`glDrawElements: Insufficient buffer size` warnings, and the occasional
`RuntimeError: function signature mismatch` or `null function`.

**Cause.** A bug in Emscripten 6.0.0 to 6.0.10; the pinned SDK is 6.0.3. A
synchronous proxied call goes through
`emscripten_sync_run_in_main_runtime_thread()`
(`system/lib/pthread/proxying_legacy.c`), which puts the call record
(function, arguments, result) on the caller's **stack** and then sleeps on a
futex in that record until the main thread sets `operationDone`. In those
releases the sleep is

	do { r = emscripten_futex_wait(&call->operationDone, 0, timeout); }
	while (r == EINTR && timeoutMSecs > 0);

so any wake-up ends it, whether or not `operationDone` is set. A stray one is
always on its way: the main thread first sets `operationDone` and then wakes
the futex. A caller that sees the flag before the wake returns, makes its next
synchronous call with the record at the same stack address, and that sleep is
ended by the wake that was meant for the previous one. The caller then

- goes on without its result. `glGenBuffers` leaves the name 0, so
  `OGLBufferObject::upload()` returns without uploading, while the hardware
  buffer is marked up to date. The mesh is drawn from buffer 0: `Insufficient
  buffer size` on Release, and on an ASSERTIONS build with `-sFULL_ES2` the
  assertion `must use array buffers when using element buffer`, which aborts.
- reuses the stack the record is in. The main thread reads the record later:
  another function pointer (`function signature mismatch`, `null function`,
  `table index is out of bounds`) or another result address, which it writes
  to. That is the corruption that ended in `abort()`.

Upstream introduced it in
[emscripten#26849](https://github.com/emscripten-core/emscripten/pull/26849)
(6.0.0) and fixed it in
[emscripten#27755](https://github.com/emscripten-core/emscripten/pull/27755)
(6.0.11) by looping until `operationDone` is set. 3.1.61, on which much of
this port was developed, and 5.0.7 have a correct loop. In offscreen mode GL
does not go through this function. Native builds have no such call, so the fix
is not in shared driver code. The project's own futex users
(`sqlite_vfs_opfs.cpp`, `library_opfs_vfs.js`) check their condition again
after every wake.

**Evidence** (SwiftShader, headless Chrome 159, 4 cores, the 30 s benchmark
path with `?render=proxy`). The race is narrow, so the engine was also linked
with the SDK's own `proxying_legacy.c` plus a 50 µs pause between "set
`operationDone`" and "wake", and a counter of sleeps that ended early:

| Build | Runs | Early returns | Result |
|-------|------|---------------|--------|
| Profile, SDK as is | 1 | not counted | clean (the race did not hit) |
| Profile, SDK as is, counted | 2 | 0 and 2, both in `glGenBuffers` | ran to the end |
| Profile, SDK, widened race | 3 | 40 or more each (the counter's log limit) | all died: the `FULL_ES2` assertion, `function signature mismatch` then `abort()`, `abort()` |
| Release, SDK, widened race | 3 | 40 or more each | all died with `function signature mismatch`; two also logged `Insufficient buffer size` |
| Profile, widened race **and the fix** | 1 | 0 | clean |
| Release, widened race **and the fix** | 2 | 0 | clean |
| Profile, the fix, no `FULL_ES2` (as committed) | 5 | not counted | clean; the only WebGL console lines are Chrome's "GPU stall due to ReadPixels" performance notes |

With `?checkdraws=1`, the first bad draw of a widened Release run was
`Vertices: VBO 0 holds 0 of 320 bytes; indices: VBO 31010 holds 24 of 24
bytes`: the vertex buffer's `glGenBuffers` had returned early.
`function signature mismatch` came in the same frame and `Insufficient buffer
size` within two seconds. With `opengl_debug` on instead, the same build ran to the end:
its `glGetError` after every step waits for the main thread, which hides the
race.

Outside the engine, a loop of synchronous calls on the untouched SDK returned
early once in 1.2 million calls on an idle page. With stray wakes sent on
purpose, two calls in five or more returned early without the fix, and none
of 3,774 with it (`util/wasm/test_proxy_calls.py`).

**Fix.** `cmake/Modules/WasmProxyWaitFix.cmake` compiles the SDK's own
`proxying_legacy.c` with upstream's corrected loop and links it into the
engine in place of the archive's copy. It does nothing on an SDK without the
bug, and stops the configure if an affected SDK's source is not what it
expects. Moving the pinned SDK to 6.0.11 or later makes it unnecessary; delete
it then. `test_proxy_calls.py` (CI: "Test synchronous proxied calls") builds a
small probe through the module, and `--without-fix` shows whether an SDK still
needs it.

**What was ruled out.** Which GL calls the 6.0.3 glue proxies asynchronously
with a pointer argument (`system/lib/gl/webgl1.c`, `webgl2.c`), since the
caller may have freed the memory by the time the main thread reads it:

| Calls | Pointer | Safe? |
|-------|---------|-------|
| `glVertexAttribPointer`, `glVertexAttribIPointer`, `glDrawElements`, `glDrawRangeElements`, `glDrawElementsInstanced` | passed through | yes: always an offset into a bound buffer here ("FULL_ES2 audit") |
| `glBufferData`, `glBufferSubData`, `glTexImage2D`, `glTexSubImage2D`, `glUniform{1,2,3,4}{f,i}v`, `glUniformMatrix{2,3,4}fv` | copied to the heap below 256 KiB, freed after the call; a larger one makes the call synchronous | yes |
| every other call with a pointer (`glGen*`, `glDelete*`, `glTexImage3D`, `glCompressedTex*`, `glDrawBuffers`, ...) | passed through, synchronous | only if synchronous calls wait, which was the bug |

Draws are asynchronous with or without `-sFULL_ES2`: libGL is not built in a
`FULL_ES2` variant. Two other leads were not it either: "vertex and index
data share one buffer object" was never logged, and `drawBuffers()` ignoring
the result of `updateHardwareBuffer()` only matters when an upload fails,
which none did.

**Watching for it.** The browser tests that enter a world fail on
`Insufficient buffer size`, `no ARRAY_BUFFER is bound` and the `?checkdraws=1`
report (`util/wasm/gl_console.py`).

**AddressSanitizer is not practical here** (tried 2026-12-25, SDK 6.0.3, so
there is no preset for it). With `-fsanitize=address` on every target,
`luanti.wasm` is 160 MB, and the renderer process grew past 5 GB and crashed
while the page loaded; V8's lazy and baseline-only compilation did not help.
With the checks turned into calls (`-mllvm
-asan-instrumentation-with-call-threshold=0`) it loads, but a devtest world took
three minutes to enter and the page was still at "Entering world…" 200 s
later, too slow to hit a race. `EmscriptenDebug` (`SAFE_HEAP`) enters the same
world in 35 s. It reported nothing, with or without the fix, and is not
expected to: it checks that an address is in the heap and aligned, not whose
memory it is, and a reused stack record is valid memory. It did not start at all
before: `startup.js` publishes the memory ceiling before the runtime sets the
stack limits that `-sSTACK_OVERFLOW_CHECK=2` compares with, so it now sets them
first.

### AudioWorklet investigation (#138)

The pinned Emscripten 6.0.3
[`libopenal.js`](https://github.com/emscripten-core/emscripten/blob/6.0.3/src/lib/libopenal.js)
does **not** branch on `AUDIO_WORKLET`: `alcCreateContext` creates an
`AudioContext` and a 25 ms `setInterval` scheduler; playback uses
`createBufferSource()` and `createPanner()`. `alBufferData` and `alSourcePlay`
both remain `__proxy: 'sync'`.
[`AUDIO_WORKLET`](https://github.com/emscripten-core/emscripten/blob/6.0.3/src/settings.js)
enables the Wasm AudioWorklet API, not an alternative OpenAL mixer. Simply
adding `-sAUDIO_WORKLET=1` cannot move this OpenAL scheduler into a worklet.
The flag is therefore **not enabled** in the shipped preset.

The requested Release comparison in the default `proxy` render mode remains
unmeasured (2026-11-30):

| Audio | Without `AUDIO_WORKLET` | With `AUDIO_WORKLET=1` | Main-thread ms/frame |
|-------|------------------------|----------------------|----------------------|
| Showcase song playing | not run | not run | unavailable |
| Silent | not run | not run | unavailable |

The pinned SDK installer was blocked by HTTP 403 from
`storage.googleapis.com`; no generated client was available.
`bench_frame_time.py` and `test_first_playable.py` both stopped at
“generated client not found”. These are pending acceptance checks, **not**
performance results. The current benchmark also needs an explicit song
trigger and main-thread timing instrumentation before it can establish the
requested comparison; a running `AudioContext` alone does not prove a song
was requested or audible.

Per-step OpenAL batching is also outstanding. Sound stepping interleaves
source queries/error checks with uploads and Vorbis decoding; merely
deferring calls loses ordering and buffer-lifetime guarantees, while proxying
the entire step puts decoding on the main thread. Neither workaround is
implemented. Native OpenAL, the mixer, render defaults and content are
unchanged. A missing `sound_play` still leaves the band silent.

### Frame-time baseline

Measured with `util/wasm/bench_frame_time.py` (fresh `luanti_web` world, view
distance 100, 1280x720, 30 s path). `present` is `endScene()`, which under the
proxied design is where the browser main thread drains the queued GL calls
and runs `emscripten_webgl_commit_frame()`.

| Date | Revision | Render path | GPU | Map I/O | fps | frame p50 / p95 / p99 ms | present p95 ms | draw calls p50 | server steps/s |
|------|----------|-------------|-----|---------|-----|--------------------------|----------------|----------------|----------------|
| 2026-11-11 | `perf/wasm-frame-stats` | proxy | SwiftShader, headless, 8 cores | SQLite | 9.2 | 108 / 231 / 308 | 217 | 133 | not measured |
| 2026-11-11 | render-thread work | proxy | same | SQLite | 8.3-8.7 | 111-119 / 234-267 / 327-383 | 228-254 | 132-185 | 0.13 |
| 2026-11-11 | render-thread work | offscreen | same | SQLite | 4.0-4.2 | 216-237 / 440-527 / 491-663 | 138-187 | 327-330 | 41-42 |
| 2026-11-11 | render-thread work | proxy | same | dummy | 2.9-3.2 | 289-345 / 430-501 / 520-605 | 151-200 | 329-331 | 46-49 |
| 2026-11-11 | render-thread work | offscreen | same | dummy | 4.3-4.4 | 207-213 / 439-452 / 537-574 | 129-178 | 330-334 | 48 |
| 2026-12-12 | `c6d39a5` (before OPFS), Release | proxy | SwiftShader, headless, 4 cores | SQLite on IDBFS | 34.8-39.1 | 26-28 / 49-56 / 67-97 | 40-42 | 222-233 | 0.77-4.63 |
| 2026-12-12 | world databases on OPFS, Release | proxy | same | SQLite on OPFS | 15.2-15.9 | 64-68 / 94-100 / 108-112 | 34-39 | 331 | 51.8-52.9 |
| 2026-12-12 | world databases on OPFS, Release | proxy | same | SQLite on IDBFS (`?storage=idbfs`) | 16.1-16.3 | 63-64 / 97-98 / 113-120 | 40-45 | 328-329 | 48.9 |
| 2026-12-12 | world databases on OPFS, Release | proxy | same | dummy | 14.4-14.7 | 69-71 / 98-99 / 111-117 | 23-30 | 331 | 56.2-56.3 |
| 2026-12-18 | WebGL2 post-processing, Release | offscreen, PP on | SwiftShader, headless, 4 cores | SQLite on OPFS | 14.2-14.7 | 69-72 / 89-92 / 98-101 | 55 | 332-333 | 53.6 |
| 2026-12-18 | same | offscreen, PP off | same | same | 18.1-18.5 | 51-53 / 76-78 / 83-88 | 45 | 331 | 53.4-53.9 |
| 2026-12-18 | same | proxy, PP on | same | same | 9.8-10.1 | 102-104 / 131-139 / 144-161 | 52-62 | 333-334 | 49.9-50.8 |
| 2026-12-18 | same | proxy, PP off | same | same | 11.1-11.6 | 90-92 / 124-130 / 139-142 | 50 | 331-334 | 49.0-50.5 |

Ranges are over two to four runs. Rows before 2026-12-18 are all with
post-processing off. The 2026-12-18 rows are two runs each, on another
4-core host than the 2026-12-12 rows (its proxy rows are slower), with
mipmaps on (the new WebGL2 default) and post-processing at its new WebGL2
default (on) or set off (`--setting enable_post_processing=false`); no bloom
or other effect. On this host and SwiftShader, offscreen draws 45% more
frames per second than proxy with post-processing on (60% with it off), and
post-processing adds about 35% to the median frame in offscreen mode and 13%
in proxy mode.

The first two proxy rows did not measure the scene the offscreen rows did.
The server was starved: 0.13 globalsteps per second, with gaps of up to 19 s.
The rig that carries the camera barely moved, so the camera stayed at its
start with only nearby blocks loaded (a third of the primitives and half the
draw calls). The cause is file I/O. This build uses Emscripten's JS
filesystem, not WASMFS, so every SQLite read and write from the server and
emerge threads is a synchronous call run on the browser main thread, which in
proxy mode is also draining GL. Evidence:

- With map, player and mod storage in the `dummy` backends (`--no-map-io`),
  the proxied server runs at 46-49 steps/s.
- Sleeping 20 ms after each commit (`?swapsleep=20`), which gives the main
  thread idle time, only raises it to 0.97 steps/s.
- The offscreen mode, whose main thread is idle apart from showing frames,
  keeps the server at 41-42 steps/s with SQLite.

Like for like (`dummy` rows), the worker-owned context is about 40% faster
at the median frame and no worse at p95 on SwiftShader. SwiftShader
rasterises on the CPU and contends with the page for it, so neither number
predicts a real GPU. The rows show that the proxy costs main-thread time
that other threads need, not only frame time.

No real-GPU numbers have been recorded yet. The default render mode became
`auto` on 2026-12-18 because offscreen passed the same browser tests as
proxy, including the context restore; the real-GPU comparison is still owed,
for example:

	python3 util/wasm/bench_frame_time.py --headed --gpu --query '&render=proxy'
	python3 util/wasm/bench_frame_time.py --headed --gpu --query '&render=offscreen'

Compare the `server` entries as well as the frame times.

Changes measured in these rows besides the render mode:

- The engine uses its real frame time; the fixed 16 ms `dtime` is removed,
  so `fps_max` limiting works.
- `sleep_us` no longer rounds up to whole milliseconds.
- The per-frame canvas size, visibility and pointer-lock queries are gone.
- The `webgl_compat.js` copies reuse scratch buffers. Chrome hands WebGL a
  non-growable heap here, so the shim copied nothing in any run.

The 2026-12-12 rows are two runs each, on a 4-core host, so compare them
with each other and not with the 8-core rows. They use the Release build.
The `EmscriptenProfile` build aborted within seconds in proxy mode at the
time, and one Release run with the dummy backend failed with `RuntimeError:
function signature mismatch`. That was the SDK bug in "Proxied calls that
returned early", fixed since.

- **Before** (`c6d39a5`, IDBFS), the server starved as in the first rows:
  0.77 and 4.63 steps/s, with gaps of 5.0 and 3.3 s. The camera stayed near
  its start (222-233 draw calls), so that row's frame rate is from a smaller
  scene.
- **On OPFS**, the server runs at 51.8-52.9 steps/s, 92-94% of the dummy
  backend, and draws the same scene as the dummy rows. The acceptance bound
  was "within 2×".
- **Worst server gap:** 653-665 ms on OPFS, 134-135 ms with dummy, 1.9-3.0 s
  with IDBFS on the same build, 3.3-5.0 s before.
- **`?storage=idbfs` on the same build** reaches 48.9 steps/s. The web
  PRAGMAs and `sqlite_synchronous = 1` ("World databases on OPFS") apply to
  IDBFS too. With the journal kept open, a commit makes far fewer file
  syscalls, and each of those is a proxied call that waits for the main
  thread. That most likely carries most of the rate; it was not isolated
  further. OPFS still takes database I/O off the main thread entirely: the
  worst gap shrinks three- to four-fold, each transaction is durable when
  it commits instead of at the next `syncfs`, and the databases are not
  held in memory.

`test_first_playable.py` passes with `--render offscreen` (2 of 2 runs). With
`--render proxy` it failed with "dug 0 of 5" until the world databases moved
to OPFS: the dig waited for the stalled server. It now passes in proxy mode
too (3 of 3 runs on the Release build, 2026-12-12; see
`docs/wasm-issues/06-first-playable-gate-results.md`).

The `wasm_mesh_*` knobs have not been re-benchmarked. On SwiftShader, mesh
generation is not what limits a frame; measure them on a real GPU.

### Not yet done

Done since: the launcher SIMD check, the heap ceiling probe (as a memory
supplied to the one binary, not a second build), the `mimalloc` trial
(rejected) and the size log with a `wasm-opt` trial.

Exception handling is native and SIMD and LTO stay off, from a comparison on
6.0.3 ("Exception model"). Still open: SIMD and native-exception frame times on
a real GPU, the probe on a real phone (iOS Safari in particular), and the
mimalloc trial on the pinned 6.0.3 SDK. `enable_post_processing` is
on again on WebGL2 (see "Post-processing").

Issues #117 (OPFS) and #118 (render mode / post-processing) were closed without
their code landing. Their successors are #153 and #154.

---

## Summary Checklist

- [x] Phase 0: Emscripten SDK installed (6.0.3 pinned in CI); required dependencies prepared for WASM
- [x] Phase 1: CMake configures and links a client-only build (`Emscripten`, `EmscriptenDebug`, `EmscriptenProfile` presets)
- [x] Phase 1: Browser UDP interface has in-process loopback and proxy routing
- [x] Phase 1: `porting.cpp` returns correct virtual paths
- [x] Phase 2: Assets are built into content-addressed packages and streamed on demand (`util/wasm/packages.json`); there is no `--preload-file` bundle
- [x] Phase 2: IDBFS hydration and sentinel persistence pass browser automation
- [x] Phase 3: Synchronous engine loop is isolated from the browser main thread (`-sPROXY_TO_PTHREAD=1`)
- [x] Phase 3: Rendering pipeline runs (menu visible), in `proxy` and `offscreen` render modes
- [x] Phase 4: WebSocket/UDP transport, launcher configuration, and self-hostable proxy implemented
- [ ] Phase 4: Public-server browser play acceptance completed
- [x] Phase 5: Sound enabled via OpenAL + Vorbis (`ENABLE_SOUND=TRUE`)
- [x] Phase 6: Input functional (keyboard, mouse look & pointer-lock, text input, touch)
  - Touch defaults: the launcher sets `Module.luantiInput = {maxTouchPoints, coarsePointer}` before `callMain`; `defaultsettings.cpp` reads it once (`porting::emscripten_input_probe`). Coarse pointer → `touch_controls=true`, `touch_gui=true`; otherwise `touch_controls=auto`. Pinned on (not `auto`) because browsers synthesize mouse events after a tap, which made `auto` drop the HUD again. Checked by `util/wasm/test_touch_input.py`.
  - Touch-only play: dig, place, drag-to-look and chat through the page text field (`Module.luantiTextInput` ↔ `_luanti_web_text_input`), with no mouse or keyboard events; tap compatibility mouse events are dropped on the page.
- [x] Phase 6: Gamepad delivery verified (`_IRR_COMPILE_WITH_JOYSTICK_EVENTS_` on for Emscripten; a synthetic "standard" pad in `util/wasm/test_touch_input.py` moves, looks and digs, and the log names SDL's mapping)
- [x] Phase 7: Release profile (`-O3` with Binaryen, 256 MiB / 2 GiB + 64 KiB memory, heap ceiling probe), size log, CI workflow and Cloudflare Pages deploy
- [x] Phase 7: Native Wasm exceptions, chosen over JavaScript ones, SIMD and LTO on the pinned 6.0.3
- [ ] Phase 7: Performance follow-ups (see "Not yet done"); the remaining 3.1.61 numbers in "Appendix: Flag Matrix" re-measured
- [x] **Shaders**: Added integer precision qualifiers (`int`, `uint`, `sampler2DArray`) in `src/client/shader.cpp` to ensure WebGL 2 / GLES 3 compilation passes for advanced features like FXAA and 3D UI nodes.

---

*This document is a living plan. Update it as the port progresses.*
