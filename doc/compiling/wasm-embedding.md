# Embedding and configuring Luanti Web

The generated `luanti.html` is the supported web entry point. It owns the
launcher, Emscripten module, canvas, persistent filesystem, worker lifecycle,
and service worker. Embed that page rather than loading `luanti.js` directly;
the generated JavaScript is not a stable standalone component API.

## Minimal iframe

```html
<iframe
  src="https://play.example.org/?address=play.example.net&port=30000&game=devtest"
  title="Play Luanti" allow="fullscreen; cross-origin-isolated"
  style="width:100%;height:720px;border:0" allowfullscreen></iframe>
```

Because this build uses pthreads and `SharedArrayBuffer`, every document in the
frame chain must be cross-origin isolated. Serve both the embedding page and
Luanti responses with:

```text
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
Cross-Origin-Resource-Policy: cross-origin
```

Do not sandbox the iframe unless the sandbox includes at least
`allow-scripts allow-same-origin allow-pointer-lock`. Add `allow-forms` if the
host wraps the launcher in a form workflow. Fullscreen additionally needs the
iframe `allow`/`allowfullscreen` permission shown above. Confirm
`crossOriginIsolated === true` inside the child frame before debugging an
Emscripten pthread failure.

Cross-origin isolated top-level pages cannot freely embed unrelated third-party
content. If a forum, wiki, or education platform cannot adopt COOP/COEP for its
whole frame chain, link to the standalone demo in a new tab instead.

## Deep links

The launcher accepts these query parameters:

| Parameter | Meaning |
| --- | --- |
| `address` | Prefills a server hostname or IPv4 address and opens Join server. |
| `port` | Server UDP port, default `30000`. |
| `name` | Player name, limited to letters, digits, `_`, and `-`. |
| `game` | Local game ID, currently `devtest`. |
| `view` | View-distance preset: `60`, `100`, or `160`. |
| `language` | Engine locale code when the deployment includes locale packs. |
| `proxy` | Custom `ws://` or `wss://` UDP proxy URL. HTTPS pages require WSS. |
| `autostart=1` | Start after assets and storage are ready if all fields validate. Ignored with `world`, `mod` and `room`. |
| `room` | Join a friend's hosted world: 32 hex digits from their "Play with a friend" link. Opens Join server with the address fixed; the player picks a name and confirms. `roomworld` and `game` name what they are joining; `proxy` names the host's proxy. |
| `worldname` | Preselect a saved world by name (it must belong to `game`). |
| `world` | HTTPS (or same-origin) URL of a `.luantiworld` to offer. The launcher downloads it, shows its game, size and mods, and imports a copy only if the player confirms. The host must allow CORS. |
| `mod` | HTTPS (or same-origin) URL of a mod as a `.zip`. Opens the mod workshop, which downloads it under the rules of `world` and lists its files. The player confirms twice: to store it, and to run it. Ignored with `world`. |

An ordinary shared server link should omit `name`, `proxy`, and `autostart` so
the recipient chooses their identity and uses the deployment's nearest proxy.
The in-game Copy invite link button follows that rule. URLs never include a
password.

"Play with a friend" (world menu) starts the world with the engine's server
(host and join, so the player needs a name), opens a room on the configured
proxy, and shows a link with `room`, `roomworld`, `game` and `proxy`, plus the
guest count. The host tab is the server: closing it ends the room, and its
world file stays the only save. A proxy restart shows an error and the room is
reopened under the same id; guests rejoin from the link.

## Hosted proxy regions

Edit `launcher-config.js` in the deployed output, or its source at
`client/web/launcher-config.js`, to publish deployment-owned proxy regions:

```js
window.LUANTI_WEB_CONFIG = {
  serverListUrl: "https://servers.luanti.org/list.json",
  defaultProxy: "wss://eu-proxy.example.org/",
  proxies: [
    { id: "eu", label: "Europe", url: "wss://eu-proxy.example.org/" },
    { id: "na", label: "North America", url: "wss://na-proxy.example.org/" }
  ]
};
```

This file is public: do not put credentials in it. The repository ships with
`defaultProxy: ""` and no `proxies`, and no proxy address belongs in the client
source. A deployment supplies its own file **at build time**, because the
service worker verifies every shell file against the release manifest and a
file rewritten afterwards would fail it:

```bash
python3 util/wasm/write_launcher_config.py --output build-config/launcher-config.js \
    --proxy eu=Europe=wss://proxy.example.org/=2027-06-30 --default eu
cmake --preset Emscripten -DLUANTI_WEB_LAUNCHER_CONFIG=$PWD/build-config/launcher-config.js
```

The generator refuses `ws://` (an HTTPS page cannot open it) and URLs with
credentials, a query or a fragment. In CI, set the repository variable
`WASM_PUBLIC_PROXY_URL` (plus optionally `WASM_PUBLIC_PROXY_LABEL`,
`WASM_PUBLIC_PROXY_ID`, `WASM_PUBLIC_PROXY_EXPIRES`) and the `wasm` workflow
builds with that region as its default.

`expires` (an ISO date or timestamp) is the owner's own end date for a region:
from then on the launcher stops offering it, and a date that does not parse
counts as passed. A default or remembered proxy that has expired is dropped
rather than shown as a "custom" URL.

**What the Join server panel does with that configuration**

* It shows the chosen region and its host (`Proxy: Europe · proxy.example.org`),
  and the privacy notice when that proxy is not on the player's machine.
* With **no usable region** (none configured, or every one expired) the address,
  port and server-browser fields are disabled and the panel says why. The player
  can still choose *Custom / self-hosted*, or play singleplayer. Pressing Join
  gives the same reason instead of an address error.
* **Join checks the proxy first.** Before the engine starts, the launcher dials
  the proxy once (`Module.luantiNetwork.probe`): certificate, origin and protocol
  version, with no datagram sent to any game server. A proxy that is down, expired,
  full, or does not allow this page fails *in the launcher form* with the proxy's
  own sentence, and the player can pick another region. The game server is checked
  later, by the proxy, on the first datagram: a target outside its allowlist
  arrives as `target_denied`, shown in the in-game alert with the proxy's reason.
* After a refusal the transport retries with a growing delay (1 s, 2 s, 4 s ...
  up to 30 s). The delay starts over only for a link that stayed up for ten
  seconds, so a refused target is not redialled once a second.

### ContentDB downloads

**Get more games** needs a relay for its downloads (`util/wasm/proxy/README.md`,
"ContentDB relay"). The launcher asks the proxy the player chose, else the first
hosted region, over `https:`. A deployment whose relay lives elsewhere adds
`contentRelay: "https://relay.example.org/"` to its launcher config. Without one
the panel still shows ContentDB, says why it cannot install, and offers no
Install button.

### Public demo proxy

No proxy is deployed from this repository yet, so no address is recorded here.
When one is, its region, URL and expiry go in the `WASM_PUBLIC_PROXY_*`
repository variables (and a row here); the deployment recipe, the outside-in
check (`npm run check`) and the public acceptance job are in
`util/wasm/proxy/README.md`.

A proxy that is not on the player's own machine (not `localhost`, `127.x` or
`::1`) can read the game: Luanti's protocol is unencrypted, so the proxy sees
gameplay and chat in the clear. The **Join server** panel says so whenever the
selected proxy is not loopback.

When the proxy refuses a join or cannot be reached, the launcher reports why
instead of a generic connection error (in the launcher form before the engine
starts, in the in-game alert after). `Module.luantiLauncher.getState().proxy`
holds `{state, url, message, reason, closeCode}`: `message` is the sentence
shown to the player (for example that the proxy does not allow this page's
origin, is full, will not forward to that server, or could not be reached),
and `reason` is the tag the proxy closed with (`origin`, `per_ip_limit`,
`global_limit`, `target_denied`, `rate_limited`, ...; `null` when it said
nothing). The same text is in `Module.luantiNetwork.getState().error` and the
`luanti:network` event. The close reasons are listed in
`util/wasm/proxy/README.md`.

## Launcher scripts

The page is plain classic JavaScript on purpose. The engine's `--pre-js` files
are concatenated into `luanti.js` in link order and run before `main`; they are
not ES modules, and a bundler or a TypeScript build step would fight that
order. The launcher on top of them follows the same rule: one script per
concern, loaded by `shell.html` before `luanti.js`, in a fixed order. Each one
talks to one object and nothing else.

| Script | Owns | Talks to |
| --- | --- | --- |
| `launcher.js` | Shared state and element lookups (`window.luantiShell`), the loading panel, status line, runtime log, the Local / Join server tabs, the in-game toolbar, and `Module.luantiLauncher` | the engine (`reportEngineStatus`, `setPaused`, ...) |
| `launcher-connect.js` | Multiplayer proxy picker, hosted regions and their `expires`, its privacy notice, the server fields' availability, the pre-join proxy check, the public server list | `Module.luantiNetwork` |
| `launcher-library.js` | World list and menu, New / Rename / Delete / Import dialogs, export, `?world=` offers, world thumbnails | `Module.luantiWorlds` |
| `launcher-input.js` | Pointer-lock resume panel, audio unlock, canvas size before the engine owns it, the touch/pointer probe, the soft-keyboard text field, dropping tap compatibility mouse events | `Module.luantiInput`, `Module.luantiTextInput`, `audio_unlock.js` |
| `launcher-glloss.js` | WebGL context-loss overlay; adds `getGLState` and `notifyContext*` to `Module.luantiLauncher` | `Module.luantiPersistence` |
| `launcher-update.js` | Service-worker registration and the "new version" toast | `service-worker.js` |
| `launcher-workshop.js` | The Mod workshop buttons and `?mod=`; downloads the workshop (`workshop/`, below) the first time it is wanted | `workshop/workshop.js` |
| `launcher-content.js` | The game list (`asset-manifest.json` plus installed games), the store of installed games and mods, and putting a session's game and mods into the filesystem; downloads the ContentDB panel (`content/`, below) when it is opened | `Module.luantiPackages`, `content/panel.js` |
| `launcher-start.js` | The launch form: validation, `callMain` | all of the above |

The order matters: `launcher.js` creates `window.luantiShell` and every later
script adds to it, `launcher-glloss.js` extends the `Module.luantiLauncher`
that `launcher.js` made, and `launcher-start.js` needs four scripts before
it (`connect`, `library`, `input`, `content`). A script that loads out of order throws a
one-line error naming what it needs. `shell.html` lists them like this. The
build's own list is `cmake/Modules/WasmWebFiles.cmake`: the build copies from
it and writes `web-files.json` next to `luanti.html` from it, and
`build_packages.py`, `package_demo.py` and `deploy_1ink.py` read that file
instead of keeping lists. `util/wasm/test_demo_tools.py` fails if `shell.html`
or this page disagrees with it:

```text
launcher.js
launcher-connect.js
launcher-library.js
launcher-input.js
launcher-glloss.js
launcher-update.js
launcher-workshop.js
launcher-content.js
launcher-start.js
```

`capture.js` (photo mode, not one of the `launcher` scripts) loads between
`launcher-content.js` and `launcher-start.js`: it shows the **Photo** and
**Record clip** buttons while a world is open. The engine hands a photo to
`Module.luantiPhoto(png, caption)`; an embedder with its own shell can set that
hook and call `Module._luanti_request_photo()`.

`worlds.js` is a `--pre-js` that owns storage (its zip codec is `zip.js`, a
`--pre-js` before it that knows nothing about `Module`); `launcher-library.js`
only renders what `Module.luantiWorlds` returns.

### Mod workshop

`client/web/workshop/` holds ES modules, unlike everything else on the page,
and nothing of it is downloaded until the player opens it: `launcher-workshop.js`
imports `workshop.js` on demand. Its files are listed separately in
`WasmWebFiles.cmake` (`onDemand` in `web-files.json`), so a release ships them but
neither the service worker's precache nor the first-visit size counts them.

| File | Role |
| --- | --- |
| `workshop.js`, `workshop.css` | The panel, Run, dialogs |
| `mods.js` | Mods on the persistent filesystem, zip import and export; no DOM |
| `editor.js` | The editor: Lua syntax, completion, error marks |
| `templates.js` | The New mod gallery |
| `codemirror.js` | CodeMirror 6, built from the versions pinned in `util/wasm/workshop/package-lock.json` (`npm ci && npm run build` there; `npm run check` says whether it is current) |
| `lua-api.json` | Completion data, generated by the build from `doc/lua_api.md` (`util/wasm/build_lua_api.py`) |

Mods live in `/home/web_user/.luanti/mods/<name>/`. **Run** sets
`load_mod_<name> = true` in the world's `world.mt` and starts the world. If one is
running it is closed first, which saves it, and the tab reloads: `callMain` runs
once per page. The open file, cursor and undo history cross the reload in
`sessionStorage` (`luanti.workshop`).

An imported mod, from a file or `?mod=`, is unpacked into `mods-pending/`, where
the engine does not look, and moves to `mods/` when the player confirms the list of
its files at the first Run. A `world.mt` that names it changes nothing.

An embedder can use the two hooks behind the panel:

```js
Module.luantiOnLuaError = ({mod, file, line, message}) => {}; // a script failed
Module.luantiOnChatMessage = (line) => {};                    // plain text
```

`Module.luantiLuaErrors` and `Module.luantiChatLog` keep the latest of each.

### Where new code goes

- New **engine** behaviour is C++ under `#ifdef __EMSCRIPTEN__`. It calls into
  JavaScript through functions declared in `irr/include/LuantiWebJs.h` and
  implemented in `client/web/library_luanti.js` (a `--js-library`), not through
  inline `EM_ASM`/`EM_JS`. The library says which thread runs each function
  (`__proxy`); it reaches the page through the existing `Module.luanti*`
  objects.
- New **browser** behaviour goes in the script that owns the object it talks
  to, or in a new script of its own (add it to `WasmWebFiles.cmake` and
  `shell.html`; the packaging scripts follow `web-files.json`).
- Every new `Module.luanti*` member is declared in
  `client/web/emscripten-module.d.ts` in the same change as the C++ call and
  the JavaScript that implements it. `LuantiModule` has no index signature, so
  a script that reads an undeclared member fails `npm run typecheck`.
  `util/wasm/check_module_contract.mjs` (also run by it) fails when the C
  declarations and the JavaScript libraries disagree in either direction, names
  or signatures, and when inline JavaScript in C++ reads a `Module` member that
  is not declared. What the launcher scripts share among themselves is typed in
  `client/web/launcher-shell.d.ts`; that is not part of the engine contract.
- Add `// @ts-check` to new scripts. `client/web` is checked with
  `noImplicitAny` and `strictNullChecks`; `npm run lint` and
  `npm run typecheck` are the gate (`npm test` is the proxy suite only).

## Browser behavior

- Clicking the game lets SDL request pointer lock. Escape releases pointer
  lock or fullscreen; the resume overlay returns focus to the canvas.
- The service worker precaches the coherent HTML, JavaScript, Wasm, data pack,
  and launcher assets. Offline use is available after installation completes;
  multiplayer and the live public server list still require a network.
- Worlds and settings remain origin-scoped in IndexedDB. Embedding the same
  deployment URL preserves that storage; moving to another origin does not.
- The engine runs on its measured frame time, capped by `fps_max`. While the
  page is hidden (`document.hidden`) it runs at `fps_max_unfocused` (default
  10) instead, and the browser main thread stays free for the launcher.
- An embedder can stand the frame loop still with
  `Module.luantiLauncher.setPaused(true)` and resume it with
  `setPaused(false)`. The call is safe at any point of the page lifetime,
  including before the launcher has called `callMain`: it only writes a flag
  in shared memory, and a request made before the runtime exists is applied as
  soon as it does. Paused time is never passed to the simulation as
  one step. A singleplayer server thread keeps running; the client world,
  input and presents wait. `Module.luantiLauncher.getFrameClock()` returns
  `{frames, lastDtimeMs, paused}`.
  Players can export a world as a `.luantiworld` file and import it elsewhere.
  After the first save the launcher asks the browser for persistent storage
  (`navigator.storage.persist()`); browsers may grant it silently or not at all.

## World library API

`Module.luantiPersistence.library` (the same object as `Module.luantiWorlds`)
lets an embedder drive the world library the launcher uses. Every method
returns a promise, waits for storage to hydrate, and saves through the normal
persistence queue. Use it before the engine starts; once `callMain` has run the
engine owns the open world.

| Method | Result |
| --- | --- |
| `list()` | `[{name, game, size, files, created, lastPlayed, modified, creative, damage, hasThumbnail, path}]` |
| `create({name, game, seed?, creative?, damage?})` | The new world. `creative`/`damage` are left to the game when omitted. |
| `rename(from, to)`, `duplicate(from, to?)`, `remove(name)` | The changed world (`remove`: nothing). |
| `exportWorld(name, {writable?, onProgress?})` | A `Blob` (`application/zip`), or `null` after writing to a `FileSystemWritableFileStream`/`WritableStream`. |
| `inspectArchive(blob, {fileName?})` | What an import would do: `{name, game, gameAvailable, files, archiveBytes, uncompressedBytes, content, warnings, …}`. Writes nothing. |
| `importArchive(blob, {name?, fileName?, onProgress?})` | The imported world. Never overwrites; without `name` it picks a free one. |
| `fetchShared(url)` | `{blob, plan, host, …}` for a share link; does not import. |
| `games()`, `storage()`, `thumbnail(name)`, `limits()` | Available games, `{usage, quota, persisted}`, a JPEG `Blob` or `null`, the import caps. |

Failures reject with an `Error` whose `name` is `LuantiWorldError` and whose
`code` is one of `name`, `exists`, `missing`, `invalid`, `unsafe-path`,
`too-large`, `missing-game`, `quota`, `invalid-url`, `download`, `storage`.
The `message` is written for players.

Each completed change is announced with the existing `luanti:persistence`
window event: `event.detail` is the usual persistence state plus
`library: {operation, world, from?}`, where `operation` is `create`,
`rename`, `duplicate`, `delete`, `import`, `export` or `thumbnail`.
- Touch, soft keyboard and gamepad. On a coarse pointer the engine's own touch
  HUD is the control surface (`touch_controls` and `touch_gui` pinned on,
  `touch_interaction_style = buttons_crosshair`: dig and place buttons, look by
  dragging the empty canvas). The page never takes pointer lock there, and it
  drops the compatibility mouse events a tap produces. When chat or a formspec
  field takes focus, the engine calls `Module.luantiTextInput(show, rect)` and
  the launcher shows `#luanti-text-field` above the canvas, which opens the
  browser's soft keyboard. Send presses Enter in the engine, Cancel presses
  Escape (`_luanti_web_text_input`). A fine pointer never sees that field. A
  browser gamepad goes through Emscripten's SDL "Standard Gamepad" mapping:
  left stick moves, right stick looks, the right and left triggers dig and
  place. `util/wasm/test_touch_input.py` covers all three on Chrome device
  emulation. A real phone is still needed for hit-target sizes, and to check
  that the soft keyboard leaves the text field visible.

See [wasm.md](wasm.md) for building, serving, cache versioning, and deployment
headers.

### ContentDB ("Get more games")

`client/web/content/` is downloaded on the same terms as the workshop:

| File | Role |
| --- | --- |
| `panel.js`, `content.css` | The panel, and a world's **Mods…** dialog |
| `library.js` | Search, details, dependencies, download checks, install, update, remove, `load_mod_<name>` in `world.mt`; no DOM |

Installed packages are zips in the IndexedDB database `luanti-content`, one
record each. A package and everything it needs are written in one transaction, so
a failed install leaves nothing. `launcher-content.js` unpacks them on **Start
world** to `/games/<id>` and, for mods the world has turned on, `/mods/<name>`,
which last as long as the page. It is a shell file, so installed games also start
offline. Why zips, and what it costs: `doc/compiling/wasm.md`, "ContentDB games".
