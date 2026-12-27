# Compiling Luanti for WebAssembly

The `Emscripten` preset builds the browser client in Release mode with
Emscripten 6.0.3. It emits a directly servable HTML shell and its JavaScript,
WebAssembly, and preloaded-data companions.

## Prerequisites

On a fresh Ubuntu system, install Git, CMake, Python, and normal build tools:

```bash
sudo apt update
sudo apt install build-essential cmake git python3 python3-pip
```

Install the same Emscripten SDK revision used by CI:

```bash
git clone https://github.com/emscripten-core/emsdk.git
cd emsdk
git checkout 1b8b2456bf3f54fd6e47d55a82dde7752978a40f
./emsdk install 6.0.3
./emsdk activate 6.0.3
source ./emsdk_env.sh
cd /path/to/luanti_wasm
```

The checkout pins both the SDK version and installer revision. The first
configure needs internet access: it populates Emscripten's SDL2, zlib, PNG,
JPEG, Freetype, SQLite, Ogg, and Vorbis ports. Luanti also builds the SHA-256-pinned zstd
1.5.7 source archive declared by the repository.

The client also needs libzip, which Emscripten has no port for. Build it once
into the SDK's sysroot (it lands in `EM_CACHE` if you set one, see below)
before the first configure:

```bash
util/wasm/build_libzip.sh
```

If the SDK is installed somewhere this user cannot modify, choose a writable
ports and system-library cache before configuring:

```bash
export EM_CACHE="$PWD/.cache/emscripten-6.0.3"
```

## Build and run

Configure and build with the checked-in preset:

```bash
cmake --preset Emscripten
cmake --build build-wasm --parallel 2
```

For diagnosing crashes or profiling use `cmake --preset EmscriptenDebug`
(`build-wasm-debug`, ASSERTIONS=2 + SAFE_HEAP) or `EmscriptenProfile`
(`build-wasm-profile`, optimised with source maps). The per-profile flag
matrix is in `wasm_porting.md` (Appendix: Flag Matrix).

C++ exceptions are native WebAssembly ones. `-DWASM_EXCEPTIONS=js` switches
every target back to JavaScript exceptions (`wasm_porting.md`, "Exception
model"). Check a finished build with:

```bash
python3 util/wasm/check_exception_model.py build-wasm
```
The exception model's CMake probe can also be run against the active SDK:

```bash
python3 util/wasm/test_wasm_exceptions.py
```

`util/wasm/packages.json` is the source of truth for the read-only assets:
nothing is preloaded into the engine any more. The `luanti_packages` build
target (part of `all`; it only needs Python 3) turns each package into an
immutable `assets/<name>.<hash>.data` and writes `asset-manifest.json`, and
the page streams them in on demand (core first, a game when it is chosen).
Run it alone with `cmake --build build-wasm --target luanti_packages` or
`python3 util/wasm/build_packages.py --output build-wasm/bin`. A successful
build creates the engine bundle, the packages and launcher/PWA companions:

```text
build-wasm/bin/luanti.html
build-wasm/bin/luanti.js
build-wasm/bin/luanti.wasm
build-wasm/bin/asset-manifest.json
build-wasm/bin/assets/core.<hash>.data
build-wasm/bin/assets/<game>.<hash>.data   # one per game, plus the song packages
build-wasm/bin/launcher.js         # launcher shell and status; launcher-*.js load after it
build-wasm/bin/launcher-connect.js
build-wasm/bin/launcher-library.js
build-wasm/bin/launcher-input.js
build-wasm/bin/launcher-glloss.js
build-wasm/bin/launcher-update.js
build-wasm/bin/launcher-start.js
build-wasm/bin/launcher.css
build-wasm/bin/launcher-config.js
build-wasm/bin/manifest.webmanifest
build-wasm/bin/service-worker.js   # stamped with the build id by build_packages.py
build-wasm/bin/luanti-web.svg
```

Serve the output with the repository helper:

```bash
python3 util/wasm/serve.py
```

Open <http://127.0.0.1:8000/luanti.html>. Do not open the HTML with a
`file://` URL or use a plain static server. Pthreads and shared WebAssembly
memory require a secure context (HTTPS, or localhost for development) and
these headers on every response:

```text
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

The helper also sends `Cross-Origin-Resource-Policy: cross-origin` so an
isolated parent page can embed the demo, disables local caching, and serves
`.wasm` as `application/wasm`.

The page first downloads `core` (with progress on the Start button) and opens
the persistent filesystem, then enables the launcher; the chosen game's
package is fetched when you press Start. Start a local DevTest world or choose Join server. A
remote server additionally requires a configured WebSocket/UDP proxy.

To serve another build directory or accept connections from another machine:

```bash
python3 util/wasm/serve.py --directory build-wasm/bin --bind 0.0.0.0 --port 8000
```

Binding to all interfaces does not provide HTTPS. Use a TLS reverse proxy for
non-localhost access.

## Smoke tests

The generated-client test needs Playwright's Python package and an installed
Google Chrome:

```bash
python3 -m pip install --user playwright==1.59.0
python3 util/wasm/test_client_browser.py
```

It verifies that the page is cross-origin isolated, IndexedDB hydration is
ready before the launch button is enabled, networking starts disabled, a local
world can be launched, C++ runs on an application worker, browser-main timers
remain responsive, and real engine loading status reaches the launcher. This
is the automated CI smoke; it is not a visual regression test.

Two more browser tests cover the streamed packages. Neither needs a game
world to be playable:

```bash
# Real engine: first visit fetches only core; a game fetches only its own
# package; with the network off a cached game still starts and an uncached one
# fails with a clear message; the showcase songs are not downloaded at all
# until a mod asks for them (a few KB fixture pair is fetched by the next test).
python3 util/wasm/test_packages_browser.py --browser "$(command -v google-chrome)"

# Runtime media (the song fetch path) with a tiny fixture pair: one download at
# a time, a missing file is logged and silent, the AudioContext is running after
# the launch click and survives hide/show and pause/unpause.
python3 util/wasm/test_runtime_media_browser.py --browser "$(command -v google-chrome)"

# No engine needed: the service worker against a fake, versioned site. Includes
# the stale-luanti.wasm regression (a deploy, an HTTP error, a half-deployed or
# corrupt build must never be answered with an old binary or a mix of builds).
python3 util/wasm/test_service_worker_browser.py --browser "$(command -v google-chrome)"
python3 util/wasm/test_demo_tools.py    # packager, package format, first-visit budget, size report

# Real engine: C++ exceptions raised and caught on the server, async and mapgen
# threads, libpng, libjpeg and Freetype leaving through longjmp, and a stopped
# world saying why (ModError at load, LuaError from each thread).
python3 util/wasm/test_exceptions_browser.py --browser "$(command -v google-chrome)"

# The mod workshop: its mod store without a browser, then the real thing (write a
# mod, Run, place its node, reload; Lua errors at their line; ?mod= links).
node --test util/wasm/test_workshop.mjs
python3 util/wasm/test_workshop_browser.py --browser "$(command -v google-chrome)"

# Installing from ContentDB, against a stand-in for it and the real relay: install a
# game, play, reload, play, play offline, remove; refusals leave nothing behind;
# no relay. Needs npm ci --prefix util/wasm/proxy.
node --test util/wasm/test_content.mjs
python3 util/wasm/test_content_browser.py --browser "$(command -v google-chrome)"

# Showcase expeditions: discover a map, complete objectives, reload, find the
# journal intact (games/luanti_web/docs/expeditions.md).
python3 util/wasm/test_expedition_browser.py --browser "$(command -v google-chrome)"

# Photo mode: in both render modes a PNG of the canvas without the HUD and a
# short clip, and sharing by touch.
python3 util/wasm/test_photo_browser.py --browser "$(command -v google-chrome)"
```

The startup checks in `client/web/startup.js` (SIMD detection and the
shared-memory ceiling probe) have a unit test that needs only Node, and a
browser test against the real engine that makes the browser refuse the 2 GiB
ceiling and checks that the same `luanti.wasm` still reaches the launcher and a
world on 1 GiB and on 512 MiB, and that a browser granting nothing gets a
readable error instead of an engine:

```bash
node --test util/wasm/test_startup.mjs
python3 util/wasm/test_memory_probe_browser.py --browser "$(command -v google-chrome)"
python3 util/wasm/memory_import.py build-wasm/bin/luanti.wasm   # the memory the binary declares
```

To see the fallback by hand, open `luanti.html?maxmem=512`: the page tries a
512 MiB ceiling first, and `Module.luantiStartup.memory` says what was granted.

Before publishing a demo, the build must pass the **First Playable Smoke Test**,
the integration gate for the browser client. Every step has to pass on both
**Chrome** and **Firefox** (latest stable).

1. Serve with COOP/COEP headers (`Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Embedder-Policy: require-corp`).
2. Page loads without JS/WASM errors.
3. IDBFS sync completes (the launcher reaches storage state `ready`, non-fatal).
4. Main menu renders and accepts input (no tab freeze).
5. Create a new singleplayer world in the default game (`luanti_web`, the
   showcase pack; `devtest` is still selectable for engine work).
6. Load world, move, place 10 blocks, break 5 blocks.
7. Exit to menu, hard-reload tab, load same world — blocks persist.
8. `minetest.conf` change survives reload.

Steps 2 to 7 are automated:

```bash
python3 util/wasm/test_first_playable.py --browser "$(command -v google-chrome)"
```

It seeds a `minetest.conf`, reloads, creates and enters a world, checks that
keyboard input round-trips through a chat command, digs and places nodes, then
hard-reloads the tab and re-enters the same world. Before the reload,
`minetest.conf` comes back byte-identical. The world databases depend on where
they live:

- On IDBFS, `map.sqlite` and `players.sqlite` also come back byte-identical
  after a sync.
- On OPFS, a running world writes in place and never goes quiet. The gate
  waits for two engine saves after the interaction, then requires the
  databases to be whole and no smaller after the reload. It then requires them
  to stay byte-identical through a second page load: startup must not touch
  them. That a placed node comes back is checked by
  `test_opfs_world_browser.py`.
`--screenshot-dir DIR` saves the launcher, the world and the reloaded world;
`--engine firefox --browser PATH` drives a Playwright Firefox build instead of
Chrome. `--game devtest` runs the same gate against the bare engine sandbox
instead of the showcase, which is the useful comparison when a failure might be
content-specific. `--render proxy|offscreen` and `--webgl 1|2` pin the render
mode and the WebGL version.

Like every browser test that draws a world, it fails when the console says that
a draw did not have its data (`util/wasm/gl_console.py`). Add `?checkdraws=1` to
the URL to find out which one.

Every run also prints the engine's stall record for the session
(`Module.luantiPerf`: the longest server step, and the worst Lua callback batch
or schematic place; see "Server step budget" in `wasm_porting.md`).
`--step-budget-ms 50` turns it into a failure when a server step took longer.

World databases live in the Origin Private File System, behind a SQLite VFS
that never runs I/O on the browser main thread (`wasm_porting.md`, "World
databases on OPFS"). A separate test covers that path in Chrome. It saves a
world with `?storage=idbfs` (the old layout) and checks the one-time move to
OPFS, including the backup and the byte-for-byte copies. It then checks that a
node placed before a reload is present after it, and that a second tab on the
same world is refused by both the launcher and the engine without harm to the
first tab. Finally it runs export/import, rename, duplicate and delete on
OPFS:

```bash
python3 util/wasm/test_opfs_world_browser.py --browser "$(command -v google-chrome)"
```

Context loss and restore, the WebGL1 fallback, resizing and pointer lock have
their own test, which CI runs in both render modes:

```bash
python3 util/wasm/test_webgl_context.py --render proxy
python3 util/wasm/test_webgl_context.py --render offscreen
```

`test_proxy_calls.py` needs the SDK but no engine build. It checks that a
synchronous call to the browser main thread waits for its result, which the
pinned SDK gets wrong without `cmake/Modules/WasmProxyWaitFix.cmake`
(`wasm_porting.md`, "Proxied calls that returned early"). Run it with
`--without-fix` when moving to another SDK:

```bash
python3 util/wasm/test_proxy_calls.py
```

What the automation cannot decide stays manual: how the game feels to walk
around in, mouse-look, sound, the pause menu, GPU rendering (the headless run
uses software GL), and step 8 through the engine's own settings UI. Neither
smoke replaces that pass.

The gate is not currently green. `docs/wasm-issues/06-first-playable-gate-results.md`
records the last run step by step, along with the known failures that block it
and the browsers still to be covered. Update that file whenever the gate is
re-run, and keep the demo gated until it passes.

## Joining a server through the proxy

```bash
npm ci --prefix util/wasm/proxy   # once
cmake -S . -B build-server -G Ninja -DCMAKE_BUILD_TYPE=Release -DRUN_IN_PLACE=TRUE \
  -DBUILD_CLIENT=FALSE -DBUILD_SERVER=TRUE -DBUILD_UNITTESTS=FALSE \
  -DENABLE_CURSES=FALSE -DENABLE_GETTEXT=FALSE -DENABLE_CURL=FALSE \
  -DENABLE_LEVELDB=FALSE -DENABLE_POSTGRESQL=FALSE -DENABLE_REDIS=FALSE \
  -DENABLE_LUAJIT=FALSE -DENABLE_SYSTEM_GMP=FALSE -DENABLE_SYSTEM_JSONCPP=FALSE
cmake --build build-server --parallel      # writes bin/luantiserver
python3 util/wasm/test_proxy_join.py --browser "$(command -v google-chrome)"
```

This is the browser leg of the Phase 4 public-server acceptance, with everything
on 127.0.0.1. It starts a native `luantiserver` (devtest, a flat world), the
proxy (`npm start` in `util/wasm/proxy`, allowed to reach only that server and
only from the test page's origin) and the built client, then fills in the
launcher's **Join server** form like a player: address, port, name and a custom
proxy URL. It passes when the client completes the proxy handshake
(`Module.luantiNetwork.getState().state === "ready"`), the engine logs
`TOCLIENT_HELLO` and `World ready; entering game loop`, the server logs the
player joining, and a chat line typed in the browser appears in the server log.

Four more scenarios run by default (`--scenario join|origin|proxy-down|target|midjoin`
picks one). The launcher dials the proxy once before it starts the engine, so a
proxy that does not allow the page's origin and an address nothing listens on
both fail *in the launcher form* with the proxy's own sentence, and the engine
never starts. `target` is a proxy that allows the page but not the game server:
the engine starts, the proxy closes with `target_denied`, the launcher's alert
and `Module.luantiLauncher.getState().proxy` carry the reason, the proxy log and
metrics show the refusal, the player never appears on the server, and the
transport backs off instead of redialling. `midjoin` kills the proxy after the
handshake: the launcher reports the lost link, the page stays alive, and the
transport reconnects when the proxy is back (the Luanti session itself cannot
resume on a new WebSocket).

The test says nothing about TLS, a remote server, or whether a proxy is safe to
publish; the operator checklist in `util/wasm/proxy/README.md` still applies.
CI runs it in the `wasm` workflow with a cached Release server build.

The same launcher contracts run in seconds, without the WASM build, against the
real proxy and a stand-in engine:

```bash
python3 util/wasm/test_join_launcher.py --browser "$(command -v google-chrome)"
```

The deployed proxy has its own test (`--scenario public`, a manual workflow with
secrets, and `npm run check` from `util/wasm/proxy`); see "Deploying the public
proxy" and "Public acceptance" in `util/wasm/proxy/README.md`.

## Frame-time benchmark

```bash
python3 util/wasm/bench_frame_time.py --headed --gpu --output bench.json
```

Creates a fresh `luanti_web` world at view distance 100, flies a fixed path
around the island for 30 s and writes a JSON report: frame time p50/p95/p99,
draw and present (`endScene`) time, draw calls, mesh queue length, a
per-second timeline, the WebGL context and the GPU the browser reports. The
path follows server wall-clock time, so slower builds cover the same ground.
`--setting KEY=VALUE` writes a `minetest.conf` line for the run (for example
`--setting wasm_mesh_threads=0`) and `--query` adds launcher parameters.
Without `--gpu` it runs on SwiftShader, which is what CI does; those numbers
are only comparable with other SwiftShader runs.

Compare render modes with `--query '&render=proxy'` and
`--query '&render=offscreen'`. The report's `server` entry gives the internal
server's globalsteps per second during the path. In proxy mode the server
used to starve, because its SQLite I/O ran on the busy browser main thread.
With world databases on OPFS it keeps up, but `?storage=idbfs` (or a browser
without OPFS) still shows multi-second gaps. When the server falls behind,
the camera stays near its start and the frame times describe a different
scene. `--no-map-io` keeps the world in the `dummy` backends to compare
rendering alone. Offscreen mode also reports `presented` (frames shown on the
page) and both report `rafHz`, the page's animation-frame rate after the path.

The numbers come from `Module.luantiPerf` (`client/web/perf.js`), which any
page or the browser console can query in game:

```js
Module.luantiPerf.summary({seconds: 10})   // last 10 s: fps, frameMs.p95, ...
const c = Module.luantiPerf.cursor(); /* ... */ Module.luantiPerf.summary({since: c})
```

The browser automatically adjusts world `undersampling` between 1, 2 and 4
using frame times. The canvas, HUD and pointer coordinates remain in CSS
pixels; only the 3D world is rendered at reduced resolution. Use `?scale=1`,
`?scale=2` or `?scale=4` to pin the scale, for example when comparing
benchmarks. `?perf=1` shows the page overlay; the engine's debug HUD key also
toggles it. The overlay uses the default five-second `summary()` window; server
step rate is available for the internal server, not a remote server.

The first-playable gate can exercise both pinned and adaptive scaling:

```bash
python3 util/wasm/test_first_playable.py --scale 1
python3 util/wasm/test_first_playable.py --scale 2
python3 util/wasm/test_first_playable.py --force-slow-scale
```

Repeat with `--render proxy` and `--render offscreen` to cover both modes.
The forced-slow run substitutes slow controller statistics; it still renders
and digs through the real engine.

Baselines are recorded in `wasm_porting.md` ("Frame-time baseline").

## ContentDB games

Installed games and mods are kept as zips and unpacked when a world starts.
Unpacking them once under `path_user` would be simpler, but IDBFS holds every
file in memory from page load on and compares all of them on every save. Measured
with the real client in Chrome on a 4-core Linux machine, in milliseconds:

| | Minetest Game (3.2 MB zip, 1,434 files) | VoxeLibre (84 MB zip, 6,692 files) |
|---|---:|---:|
| Zip: unpack on Start world | 150 | 1,299 |
| Zip: added to each save and page load | 0 | 0 |
| IDBFS: first save after installing | 370 | 2,478 |
| IDBFS: each later save, on the page's main thread | 31 to 88 | 128 to 246 |
| IDBFS: page load (about 370 to 500 without it) | 531 to 650 | 1,029 to 1,150 |

A zip may be 128 MB and unpack to 256 MB (`LIMITS` in
`client/web/launcher-content.js`), which the largest games on ContentDB fit.

How they play, from `bench_frame_time.py` (20 s path, view distance 60, 1280x720,
Chrome 159, 4 cores, 2026-12-27):

```bash
python3 util/wasm/bench_frame_time.py --duration 20 --view 60 --game minetest --package minetest_game.zip
```

| Game | Start to world | fps | Frame ms p50 / p95 / p99 | Server steps/s, worst gap |
|---|---:|---:|---|---|
| Luanti Web Showcase (bundled) | 2.4 s | 19.5 | 50 / 70 / 76 | 54.8, 388 ms |
| Minetest Game, release 38214 | 3.4 s | 21.2 | 48 / 59 / 70 | 54.4, 580 ms |
| VoxeLibre, release 39534 | 24.7 s | 20.5 | 49 / 61 / 73 | 48.6, 869 ms |

These are SwiftShader numbers: drawing in software sets the frame rate, and a GPU
will differ. One run each. What they do show is the engine side: the server keeps
its step rate with plain Lua 5.1 (this build has no LuaJIT), and a large game
takes most of half a minute to load. Heavy Lua (many mobs, big machines) was not
measured.

Packages run in Luanti's ordinary Lua sandbox. `core.request_insecure_environment`
always answers `nil` here; the launcher says so before it installs a package whose
scripts mention it.

## Startup, heap and size

```bash
python3 util/wasm/bench_startup.py --label default --output startup-default.json
python3 util/wasm/bench_lua.py --label default --output lua-default.json
python3 util/wasm/bench_startup.py --compare startup-default.json startup-candidate.json
python3 util/wasm/package_demo.py --version "$(git rev-parse HEAD)" --output wasm-demo \
  --size-report wasm-size/size-report.json --wasm-opt-trial
```

`bench_startup.py` starts a fresh browser profile per run, waits for Play to be
enabled, starts a `luanti_web` world, and records the time to each point, the
committed heap and the allocator's `sbrk` break after a settle period, plus the
binary sizes and the `Module.luantiBuild` flavour that was actually served.
`--compare` applies the rule for adopting a build flag: smaller binary **and**
faster startup beyond the run-to-run spread. Run the baseline twice: the spread
between two runs of the same build is the noise floor. Pass `--build DIR` to
benchmark a copy of `build-wasm` (it must contain `bin/`).

`package_demo.py` prints raw, gzip and Brotli (quality 11) bytes for every
shipped file and package, and with `--wasm-opt-trial` what a second Binaryen
pass would save on a copy of `luanti.wasm` (the release is never changed).
Brotli needs `python3 -m pip install brotli`; without it that column says so.
`bench_lua.py` checks that Lua and engine errors behave, then times `pcall`,
errors, engine calls and an `on_generated` callback on the server thread.
Results and decisions: `wasm_porting.md` ("Allocator trial", "Download sizes").

## CI and demo deployment

`.github/workflows/wasm.yml` runs on relevant pull requests, default-branch
pushes, and manual dispatches, in three parts:

- **Checks without a build:** the `util/wasm/test_*.mjs` unit tests, the
  packaging tool tests, and the launcher join flow with a stand-in engine.
- **Release build:** installs Emscripten 6.0.3, builds the client (and the
  native server for the proxy join test), packages the result, and uploads it
  as a 14-day artifact. It first runs the synchronous proxied call test.
- **One job per browser test** on that build. A failing test does not stop the
  others, and "Re-run failed jobs" repeats only the test (the build artifact is
  kept for 7 days).

The build job also uploads the size log (`luanti-wasm-size-<sha>`, and in the job summary)
and, on pushes and manual runs, relinks with mimalloc as a separate
non-gating trial artifact; the default build is never replaced by it.
The deploy job needs all three parts. Once stable, make the `wasm` checks
required in branch protection.

Production deploys use a pre-created Cloudflare Pages Direct Upload project.
Set that project's production branch to this repository's default branch.
Configure these GitHub repository settings:

- Variable `WASM_DEMO_DEPLOY_ENABLED`: set to `true` only after the manual
  menu/world gate passes on the candidate hosting setup.
- Variable `CLOUDFLARE_PAGES_PROJECT`: the Pages project name.
- Secret `CLOUDFLARE_ACCOUNT_ID`: the owning Cloudflare account ID.
- Secret `CLOUDFLARE_API_TOKEN`: a token allowed to deploy that Pages project.

Unless the enable variable is exactly `true` and the project variable is set,
CI still builds, tests, and uploads the demo artifact but deliberately skips
external deployment. Cloudflare Pages reads the generated `_headers` file and
applies the required isolation headers to the static responses. Verify a
deployed build with:

```bash
curl -I https://PROJECT.pages.dev/
curl -I https://PROJECT.pages.dev/releases/BUILD_ID/luanti.wasm
```

Both responses must include COOP and COEP before the demo is announced.

## Versioning and caches

`util/wasm/package_demo.py` places every generated build under
`releases/<git-sha>/`. The engine bundle and launcher/PWA files therefore share
one immutable build namespace and cannot be mixed with companions from another
revision. Root `index.html` and `version.json` are served with `no-store`; the
build-scoped files are served with a one-year immutable cache policy. The
service-worker script is the exception and is revalidated so browsers can
discover an update; its cache is scoped to the immutable release URL.

Create the same layout locally with:

```bash
python3 util/wasm/package_demo.py \
  --version "$(git rev-parse HEAD)" --output wasm-demo
python3 util/wasm/serve.py --directory wasm-demo
```

The output directory must not already exist. A user who keeps an old tab open
continues to use that tab's coherent build. Opening the demo root again selects
the current build. If an older deployment was cached before this strategy was
introduced, close old tabs, clear site data, and hard-refresh once.

## Runtime constraints and common failures

- The current target uses `PROXY_TO_PTHREAD` and an offscreen framebuffer to
  keep the synchronous engine stack off the browser UI thread. It does not use
  Asyncify or `emscripten_set_main_loop()`.
- Which thread owns the WebGL context is chosen per page load with
  `?render=proxy|offscreen|auto`; the default comes from the CMake option
  `WASM_RENDER_THREAD` (default `auto`). `auto` tries `offscreen` and falls
  back to `proxy`. `offscreen` creates the context on the engine worker and
  posts each finished frame to the page. `proxy` keeps it on the browser main
  thread and proxies every GL call to it. `Module.luantiWebGLInfo.render`
  reports what was created. Details and measurements: `wasm_porting.md`,
  "Render thread".
- A browser that hands out a CPU rasterizer (SwiftShader, llvmpipe, WARP; the
  unmasked `WEBGL_debug_renderer_info` renderer, reported as
  `Module.luantiWebGLInfo.softwareRenderer`) gets lighter defaults instead of a
  slideshow: the launcher starts the view distance at 60 and the adaptive
  render scale (`perf.js`) starts at 2. Only defaults move: a `?view=`, a
  distance the player picked (or saved on an earlier visit) and a pinned
  `?scale=` all win. The context is still created with
  `failIfMajorPerformanceCaveat: false`, so the game runs, just lighter.
- `?desync=1` asks the browser for a desynchronized (low-latency) context in
  either render mode. It is off by default until input-to-photon latency has
  been measured with and without it on real hardware;
  `Module.luantiWebGLInfo.desynchronized` says whether it was granted.
- `?checkdraws=1` compares every mesh draw with the size of the data uploaded
  for it and logs the first one that needs more: its buffers, material, texture
  and call stack (`EmscriptenProfile` keeps the function names). It makes no GL
  calls. `opengl_debug` waits for `glGetError` all the time in the proxied
  render mode, which hides timing bugs.
- On a WebGL2 context, post-processing (`enable_post_processing`) and
  mipmaps (`mip_map`) default to on; on WebGL1 (`?webgl=1`, or a browser
  without WebGL2) they stay off, as on Android. Bloom, volumetric light, auto
  exposure, tone mapping and FXAA keep the engine's defaults (off) and work
  when turned on. `wasm_porting.md`, "Post-processing".
- Initial memory is 256 MiB and may grow to 2 GiB + 64 KiB. A browser that
  refuses to reserve that ceiling (phones, 32-bit browsers) is not turned
  away: `client/web/startup.js` retries with 1 GiB and then 512 MiB and gives
  the same `luanti.wasm` the memory it got (`Module.luantiStartup.memory`
  says what was granted). `?maxmem=<MiB>` makes that the largest ceiling
  tried, to reproduce a small device. If nothing can be reserved the launcher
  says so and the engine is not started. The tab can still be terminated by
  the operating system on memory-constrained devices. Details and
  measurements: `wasm_porting.md`, "Heap ceiling probe".
- An SDL version probe that reports SDL is too old can mask a failed linker
  probe. Inspect `build-wasm/CMakeFiles/CMakeConfigureLog.yaml`; a read-only
  SDK cache is fixed by setting `EM_CACHE` to a writable directory, then
  reconfiguring from a clean build directory or clearing the failed probe.
- A missing `SharedArrayBuffer` normally means HTTPS/localhost or COOP/COEP is
  wrong. Check both the document and subresource response headers.
- A 404 for `.data`, `.wasm`, or a launcher/PWA companion means the generated
  output was separated or stale HTML referenced another deployment. Deploy the
  packaged directory as one unit.
- Startup storage errors are fail-closed by design. The shell reports the
  IndexedDB error instead of silently starting with an ephemeral filesystem.
- Remote multiplayer additionally needs a configured WSS proxy; it is not
  required for the singleplayer build or CI smoke.

See `wasm_porting.md` for architecture details and the remaining browser MVP
work.

See [wasm-embedding.md](wasm-embedding.md) for deep links, proxy-region
configuration, iframe permissions, PWA behavior, and embedding limitations.
