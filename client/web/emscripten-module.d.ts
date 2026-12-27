// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

// The `Module` surface shared between the browser scripts in client/web and
// the C++ engine (client/web/library_luanti.js, declared to C++ in
// irr/include/LuantiWebJs.h). This is
// the review surface for that boundary: a new `Module.luanti*` field is
// declared here in the same change as the C++ call and the JS implementation.
//
//   - `LuantiModule` has no index signature on purpose. A script that reads an
//     undeclared member fails `npm run typecheck`, and
//     util/wasm/check_module_contract.mjs (run by it) fails when C++ reads a
//     `Module` member that is not declared below.
//   - What the launcher scripts share among themselves is not part of this
//     contract; see launcher-shell.d.ts.
//
// Property names are always accessed as quoted strings in the scripts so they
// survive Closure/JS minification; the declarations use plain identifiers.

/** Cumulative proxy-link counters exposed by `Module.luantiNetwork`. */
interface LuantiNetworkState {
	state: string;
	url: string | null;
	rttMs: number | null;
	sentPackets: number;
	receivedPackets: number;
	droppedPackets: number;
	/** Why the link failed or ended: a refusal or a plain "could not connect". */
	error: string | null;
	/**
	 * The tag the proxy closed the link with (origin, per_ip_limit,
	 * global_limit, target_denied, rate_limited, handshake_timeout, idle, ...),
	 * or null when it said nothing (unreachable, or a clean close).
	 */
	reason: string | null;
	/** WebSocket close code of the last close, e.g. 1006 for "never connected". */
	closeCode: number | null;
}

/**
 * What the TCP hop to the proxy cost during one join, in milliseconds after
 * the join began (the launcher's markJoin, else the first datagram sent).
 * Marks are null until the moment happens. See util/wasm/proxy/README.md,
 * "Measuring the TCP hop".
 */
interface LuantiNetworkTimings {
	/** Whether the join began at the launcher's markJoin (else at the first datagram). */
	joinMarked: boolean;
	/** How long the pre-join probe needed to reach PROXY OK (TLS included). */
	probeMs: number | null;
	proxyOpenMs: number | null;
	proxyReadyMs: number | null;
	firstSendMs: number | null;
	firstReceiveMs: number | null;
	/** The first TOSERVER_PLAYERPOS the engine sent: the player is in the world. */
	firstPlayerPosMs: number | null;
	receivedDatagrams: number;
	gapsOver100Ms: number;
	gapsOver250Ms: number;
	gapsOver1000Ms: number;
	longestGapMs: number;
	/** A pause of 250 ms or more that ended with three datagrams within 20 ms. */
	stalls: number;
	longestStallMs: number;
	/** PING/PONG round trips over the proxy link, sampled every five seconds. */
	rtt: { samples: number; minMs: number | null; maxMs: number | null; meanMs: number | null };
}

/** The room this page hosts or joined (`Module.luantiNetwork.getRoom`). */
interface LuantiNetworkRoom {
	role: "host" | "guest" | string;
	/** 32 hex digits; the guest link is `?room=<id>`. The host token is never exposed. */
	id: string;
	/** waiting (server not bound yet / not joined), connecting, open, error, closed. */
	state: string;
	/** Guests connected, as the proxy last reported (host only). */
	guests: number;
	error: string | null;
	/** The proxy's close tag (room_not_found, room_closed, room_full, ...). */
	reason: string | null;
}

/** What `Module.luantiNetwork.probe` learned from dialling a proxy once. */
interface LuantiNetworkProbeResult {
	/** The proxy accepted this page's origin and protocol version 1. */
	ok: boolean;
	url: string;
	/** A sentence for the player; empty when `ok`. */
	message: string;
	/** The proxy's close tag (origin, global_limit, ...), "timeout" or "protocol", or null. */
	reason: string | null;
	closeCode: number | null;
	handshakeMs: number | null;
	rttMs: number | null;
}

/**
 * WebSocket-proxy transport (client/web/network.js, a --pre-js file).
 * Methods starting with `_` are called from C++ (src/network/socket.cpp).
 */
interface LuantiNetwork {
	setProxyUrl(value: string): unknown;
	getState(): LuantiNetworkState;
	/** Start the clock for a join; the launcher calls it when the player presses Join. */
	markJoin(): void;
	getTimings(): LuantiNetworkTimings;
	/**
	 * Dial the proxy once, send no datagram, and report whether a join can work:
	 * certificate, origin, protocol. The game server is checked later, by the
	 * proxy, on the first datagram.
	 */
	probe(value: string, timeoutMs?: number): Promise<LuantiNetworkProbeResult>;
	/** Open a room for the world about to be hosted; returns the room id. */
	hostRoom(): string;
	/** Send this page's next join into the room `id` instead of to a server. */
	joinRoom(id: string): void;
	leaveRoom(): void;
	getRoom(): LuantiNetworkRoom | null;
	/** socket.cpp: a socket bound to a chosen port (the in-process server's). */
	_bindSocket(handle: number, port: number): unknown;
	_createSocket(handle: number, port: number): unknown;
	_destroySocket(handle: number): unknown;
	/** `address` is the dotted-quad IPv4 string (socket.cpp passes UTF8ToString). */
	_registerHostname(address: string, hostname: string): unknown;
	/** `pointer`/`length` locate the datagram on the heap; `address` is a dotted-quad string. */
	_send(handle: number, pointer: number, length: number, address: string, port: number): unknown;
	/** Exposed for the unit tests only. */
	_test: { encapsulate: Function; decodeFrame: Function };
}

/** IDBFS persistence service (client/web/persistence.js, a --pre-js file). */
interface LuantiPersistence {
	requestSync(options?: { reason?: string; urgent?: boolean }): Promise<unknown>;
	getState(): {
		state: string;
		reason: string | null;
		pending: boolean;
		fatal: boolean;
		error: string | null;
	};
	/** Called from C++ (emscripten_sync_filesystem) with the dirty generation. */
	_requestGeneration(options: { generation: number; reason: string; urgent: boolean }): void;
	/** World library (client/web/worlds.js); also Module.luantiWorlds. */
	library?: LuantiWorldLibrary;
}

interface LuantiWorld {
	name: string;
	path: string;
	game: string;
	creative: boolean;
	damage: boolean;
	size: number;
	files: number;
	created: number | null;
	lastPlayed: number | null;
	modified: number | null;
	hasThumbnail: boolean;
	/** Another tab (or this page's engine) has the world's databases open (OPFS). */
	inUse: boolean;
}

/**
 * World databases in OPFS (client/web/storage.js, a --pre-js file). Names are
 * world names and file names directly in a world (map.sqlite); every
 * operation is asynchronous and holds no file open once it settles.
 * Errors are Error objects with name "LuantiStorageError" and a `code`:
 * invalid, in-use, exists, quota, storage.
 */
interface LuantiStorage {
	/** "opfs" or "idbfs" once decided (before the engine starts), else "pending". The engine reads this. */
	backend(): "pending" | "opfs" | "idbfs";
	/** Why the backend is "idbfs": "requested", "unsupported" or the probe's error. */
	reason(): string | null;
	decide(): Promise<string>;
	isDatabase(name: string): boolean;
	mainOf(name: string): string;
	/** Suffix of the file that marks a database whose copy into OPFS is unfinished. */
	marker: string;
	worldFiles(world: string): Promise<Array<{ name: string; size: number; mtime: number; file: File }>>;
	worldEntries(world: string): Promise<string[]>;
	worldExists(world: string): Promise<boolean>;
	file(world: string, name: string): Promise<File | null>;
	writer(world: string, name: string): Promise<LuantiStorageWriter>;
	removeFile(world: string, name: string): Promise<void>;
	removeWorld(world: string): Promise<void>;
	copyWorld(from: string, to: string): Promise<void>;
	inUse(world: string): Promise<boolean>;
	/** Records a world operation; the returned function ends the record. */
	journal(operation: string, worlds: string[]): Promise<() => Promise<void>>;
	/** Finishes left-over operations; returns the worlds whose databases were removed. */
	recover(hasWorld: (world: string) => boolean): Promise<string[]>;
	backupWriter(world: string): Promise<LuantiStorageWriter>;
	backups(world?: string): Promise<Array<{ world: string; name: string; size: number; created: number }>>;
	backupFile(world: string, name: string): Promise<File | null>;
	removeBackups(world: string): Promise<void>;
	moveBackups(from: string, to: string): Promise<void>;
	stopHelper(): void;
	chunk: number;
}

interface LuantiStorageWriter {
	write(bytes: Uint8Array): Promise<void>;
	close(): Promise<void>;
	abort(): Promise<void>;
}

/** What importing an archive would do; nothing is written until importArchive. */
interface LuantiWorldArchivePlan {
	name: string;
	game: string;
	gameTitle: string;
	gameAvailable: boolean;
	engine: string | null;
	exported: string | null;
	content: Array<{ type: string; name: string; bundled?: boolean }>;
	archiveBytes: number;
	uncompressedBytes: number;
	files: number;
	warnings: string[];
}

/**
 * Errors are Error objects with name "LuantiWorldError" and a `code`:
 * name, exists, missing, game, invalid, unsafe-path, too-large, missing-game,
 * quota, unsupported, invalid-url, download, storage.
 */
interface LuantiWorldLibrary {
	ready(): Promise<void>;
	limits(): { archiveBytes: number; uncompressedBytes: number; entries: number; pathDepth: number; nameBytes: number };
	list(): Promise<LuantiWorld[]>;
	get(name: string): Promise<LuantiWorld>;
	games(): Promise<Array<{ id: string; title: string; source: "bundled" | "installed" }>>;
	validateName(name: string): string;
	suggestName(base: string): Promise<string>;
	pathFor(name: string): string;
	create(options: { name: string; game: string; seed?: string; creative?: boolean; damage?: boolean }): Promise<LuantiWorld>;
	rename(from: string, to: string): Promise<LuantiWorld>;
	duplicate(from: string, to?: string): Promise<LuantiWorld>;
	remove(name: string): Promise<unknown>;
	markPlayed(name: string): Promise<void>;
	thumbnail(name: string): Promise<Blob | null>;
	saveThumbnail(name: string, image: Blob): Promise<unknown>;
	/** Resolves to a Blob, or to null after writing to options.writable. */
	exportWorld(name: string, options?: {
		writable?: WritableStream | FileSystemWritableFileStream;
		onProgress?: (done: number, total: number) => void;
		store?: boolean;
	}): Promise<Blob | null>;
	inspectArchive(archive: Blob, options?: { fileName?: string }): Promise<LuantiWorldArchivePlan>;
	importArchive(archive: Blob, options?: {
		name?: string;
		fileName?: string;
		source?: string | null;
		onProgress?: (done: number, total: number) => void;
	}): Promise<LuantiWorld>;
	/** Downloads (HTTPS or same-origin only) and inspects; never imports. */
	fetchShared(url: string, options?: { signal?: AbortSignal; onProgress?: (done: number, total: number) => void }):
		Promise<{ blob: Blob; url: string; host: string; fileName: string; plan: LuantiWorldArchivePlan }>;
	/** Resolves once no other page has the world open; rejects ("in-use") if one keeps it open. */
	whenIdle(name: string): Promise<void>;
	storage(): Promise<{ usage: number | null; quota: number | null; persisted: boolean | null }>;
	requestPersistence(): Promise<boolean>;
	/** The games installed from ContentDB, for games() (launcher-content.js). */
	_setInstalledGames(games: Array<{ id: string; title: string }>): void;
	/** Filesystem, .conf and zip helpers, for the mod workshop and installed content alone. */
	_files: LuantiLibraryFiles;
	[key: string]: any;
}

/** `luantiWorlds._files` (worlds.js). Paths are absolute, on the Emscripten filesystem. */
interface LuantiLibraryFiles {
	/** path_user: the persistent tree. */
	root: string;
	/** The zip codec (zip.js). */
	zip: any;
	exists(path: string): boolean;
	isDir(path: string): boolean;
	children(path: string): string[];
	mkdirs(path: string): void;
	removeTree(path: string): void;
	walk(dir: string, prefix: string): Array<{ rel: string; path: string; size: number; mtime: number }>;
	readRange(path: string, position: number, length: number): Uint8Array<ArrayBuffer>;
	/** null when there is no such file; throws when it is larger than `maxBytes`. */
	readText(path: string, maxBytes?: number): string | null;
	write(path: string, data: string | Uint8Array): void;
	rename(from: string, to: string): void;
	parseConf(text: string | null): Record<string, string>;
	setConfValue(text: string | null, key: string, value: string): string;
	/** Downloads (HTTPS or same-origin only) up to the archive cap; `noun` names it in messages. */
	download(url: string, options: { onProgress?: (done: number, total: number) => void } | undefined, noun: string):
		Promise<{ blob: Blob; url: string; host: string; fileName: string }>;
	save(reason?: string): Promise<unknown>;
}

/** An error in a mod's Lua code (`Module.luantiOnLuaError`). */
interface LuantiLuaError {
	/** The mod the engine was loading or calling; "" or "??" when it does not know. */
	mod: string;
	/** As Lua names it: long paths start with "...". "" when the message has no location. */
	file: string;
	/** 1-based; 0 when the message has no location. */
	line: number;
	/** The whole message, with the stack traceback if there is one. */
	message: string;
}

/** One entry of asset-manifest.json (written by util/wasm/build_packages.py). */
interface LuantiAssetPackage {
	url: string;
	bytes: number;
	sha256: string;
	files: number;
	label: string;
	eager: boolean;
}

interface LuantiAssetManifest {
	schema: number;
	buildId: string;
	packages: Record<string, LuantiAssetPackage>;
	games: Record<string, { packages: string[]; background?: string[] }>;
	/** Runtime media sets by `<set>/<id>` (songs), fetched by runtime_media.js. */
	media?: Record<string, LuantiMediaSet>;
	shell: Record<string, { bytes: number; sha256: string; verify: boolean }>;
}

interface LuantiMediaSet {
	/** Virtual-filesystem directory the files are written to. */
	dest: string;
	bytes: number;
	files: { name: string; url: string; bytes: number; sha256: string }[];
}

type LuantiMediaState = "ready" | "loading" | "busy" | "missing" | "failed" | "invalid";

/** Runtime media (client/web/runtime_media.js, a --pre-js file). */
interface LuantiRuntimeMedia {
	/** Starts the download if none is running; otherwise answers without queueing. */
	request(id: string): LuantiMediaState;
	/** `"idle"` for an id nobody asked for. */
	state(id: string): LuantiMediaState | "idle";
	/** Delete a ready set's files from the virtual filesystem. */
	release(id: string): boolean;
	requestCode(id: string): number;
	releaseCode(id: string): number;
	status(): { inFlight: string | null; resident: string[]; sets: Record<string, string> };
}

/** Streamed asset packages (client/web/packages.js, a --pre-js file). */
interface LuantiPackages {
	manifest(): Promise<LuantiAssetManifest>;
	/** Download, verify and mount the named packages; progress is summed bytes. */
	load(names: string[], onProgress?: (loaded: number, total: number) => void): Promise<unknown>;
	loadCore(onProgress?: (loaded: number, total: number) => void): Promise<unknown>;
	loadGame(game: string, onProgress?: (loaded: number, total: number) => void): Promise<unknown>;
	/** The game's optional `background` packages, one at a time (none today). */
	loadBackground(game: string): Promise<unknown>;
	/** Resolves when the eager `core` packages are mounted. */
	core: Promise<unknown>;
	getStates(): Record<string, { state: string; loaded: number; total: number }>;
}

/**
 * Launcher hooks the engine calls back into. launcher.js creates the object;
 * the context-loss members are added by launcher-glloss.js.
 */
interface LuantiLauncher {
	/** Called by network.js on every proxy-link state change. */
	reportProxyStatus(detail: LuantiNetworkState): void;
	/** `percent` is -1 or null when unknown; `phase` is null when unset. */
	reportEngineStatus(message: string, percent: number | null, phase: string | null): void;
	prepareCompositor(percent: number): void;
	notifyFramePresented(): void;
	/**
	 * Stand the engine's frame loop still (true) or resume it (false). Safe at
	 * any time, including before `callMain`: a request made before the runtime
	 * exists is applied once it does. An integrated server thread keeps running.
	 * Returns the requested state.
	 */
	setPaused(paused: boolean): boolean;
	isPaused(): boolean;
	/** Measured frame clock of the engine loop; null until the runtime exists. */
	getFrameClock(): { frames: number; lastDtimeMs: number; paused: boolean } | null;
	/** launcher-glloss.js: WebGL context-loss counters since page load. */
	getGLState?(): { lost: number; restored: number; recovered: number; restoreFailed: number; overlay: boolean };
	/** launcher-glloss.js: called by the engine when its offscreen (worker-owned) context is lost. */
	notifyContextLost?(): void;
	notifyContextRestoring?(): void;
	notifyContextRestored?(): void;
	notifyContextRestoreFailed?(): void;
	/** launcher-glloss.js, test hook: lose the engine's context; false if the browser cannot. */
	debugLoseContext?(): boolean;
	getState(): {
		runtimeReady: boolean;
		started: boolean;
		phase: string;
		mode: string;
		loadingDismissed: boolean;
		/** Ask the engine to keep calling notifyFramePresented (thumbnail capture). */
		frameHookWanted: boolean;
		/** The singleplayer world being played, if any. */
		world: string | null;
		coreReady: boolean;
		packages: Record<string, { state: string; loaded: number; total: number }>;
		/**
		 * The proxy link as network.js last reported it. `message` is the
		 * player-facing sentence for a refusal or failure and stays until the
		 * link is ready again or the proxy choice changes.
		 */
		proxy: { state: string; url: string | null; message: string; reason: string | null; closeCode: number | null };
	};
}

/** Showcase theater <video> overlay (Tier B, client/web/theater.js). */
interface LuantiTheater {
	/** Returns false when the overlay or clip is unavailable (not an error). */
	show(options: { clip: string; title: string; loop: boolean; muted: boolean }): boolean;
	hide(): void;
	isVisible(): boolean;
}

/** Video-to-texture decoder (Tier C, client/web/videotexture.js). */
interface LuantiVideoTexture {
	/** Returns false when decoding is unsupported (the game stays on Tier A/B). */
	start(options: {
		clip: string;
		width: number;
		height: number;
		fps: number;
		/** Heap addresses of the two RGBA frame buffers owned by C++. */
		bufferPtr0: number;
		bufferPtr1: number;
		bufferSize: number;
	}): boolean;
	stop(): void;
}

/** A WebGL context as the browser reports it (gl.getContextAttributes() and WEBGL_debug_renderer_info). */
interface LuantiWebGLDescription {
	version: number;
	alpha: boolean;
	depth: boolean;
	stencil: boolean;
	antialias: boolean;
	premultipliedAlpha: boolean;
	preserveDrawingBuffer: boolean;
	failIfMajorPerformanceCaveat: boolean;
	desynchronized: boolean;
	/** "default", "low-power" or "high-performance"; "" when the browser does not say. */
	powerPreference: string;
	/** The unmasked renderer string (masked where the browser hides it). */
	renderer: string;
	vendor: string;
	/** The renderer is a CPU rasterizer (SwiftShader, llvmpipe, WARP, ...). */
	softwareRenderer: boolean;
}

interface LuantiModule {
	// Emscripten-standard hooks and members.
	canvas: HTMLCanvasElement;
	preRun: Array<() => void>;
	/** Run once the runtime is initialized; exports may be called from then on. */
	postRun?: Array<() => void> | (() => void);
	noExitRuntime: boolean;
	print: (text: string) => void;
	printErr: (text: string) => void;
	setStatus: (text: string) => void;
	onRuntimeInitialized: () => void;
	callMain(args?: string[]): void;
	HEAPU8: Uint8Array;
	/** The SDL2 audio state Emscripten keeps on Module (launcher-input.js resumes its context). */
	SDL2?: { audioContext?: AudioContext };

	// C exports (EMSCRIPTEN_KEEPALIVE in src/ and irr/src/), present once the
	// runtime exists. Called from the page; the engine never calls them itself.
	/** videotexture.js: a decoded frame is ready. */
	_luanti_video_texture_frame?: (bufferIndex: number, width: number, height: number) => void;
	/** persistence.js: a sync failed / completed for this engine-side generation. */
	_luanti_persistence_sync_failed?: (generation: number) => void;
	_luanti_persistence_sync_completed?: (generation: number) => void;
	/** launcher.js: the embedder pause flag (an atomic in shared memory). */
	_luanti_set_paused?: (paused: number) => void;
	_luanti_is_paused?: () => number;
	/** workshop.js: leave the world and end the engine as quitting does; it reports phase "menu" once the world is saved. */
	_luanti_request_shutdown?: () => void;
	/** launcher.js: frames counted by the engine loop and its latest dtime, in ms. */
	_luanti_frame_clock_count?: () => number;
	_luanti_frame_clock_last_dtime_ms?: () => number;
	/** launcher-glloss.js, tests: lose the WebGL context owned by the engine worker. */
	_luanti_debug_lose_webgl_context?: () => void;
	/** Tests, wasm_porting.md "Thread pool sizing": re-read the worker pool occupancy into `luantiThreadPool`. */
	_luanti_debug_thread_pool?: () => void;
	/** Tests: have the engine re-read its context's attributes into `luantiWebGLInfoNow` at the next frame. */
	_luanti_debug_query_webgl_attributes?: () => void;
	/** launcher-input.js: the UTF-8 buffer luanti_web_text_input reads, and its size. */
	_luanti_web_text_buffer?: () => number;
	_luanti_web_text_buffer_size?: () => number;
	/** launcher-input.js: 0 inserts `length` buffer bytes, 1 presses Enter, 2 presses Escape. */
	_luanti_web_text_input?: (action: number, length: number) => void;
	/** network.js: deliver a datagram to the engine's UDP socket `handle`. */
	_luanti_websocket_proxy_receive?: (handle: number, pointer: number, length: number, address: number, port: number) => void;
	/** perf.js: address of the frame-statistics ring in shared memory. */
	_luanti_perf_ring?: () => number;
	/** startup.js: the allocator's sbrk break, in bytes. */
	_luanti_heap_break?: () => number;

	// Luanti services; each is installed by the script named above it.
	luantiNetwork?: LuantiNetwork;
	luantiPersistence?: LuantiPersistence;
	/** storage.js: where world databases live, and their OPFS files. */
	luantiStorage?: LuantiStorage;
	/** Embedder or test: {backend: "idbfs"} keeps world databases on IDBFS (also ?storage=idbfs). */
	luantiStorageOptions?: { backend?: "idbfs" | "opfs" };
	/** worlds.js: the same object as luantiPersistence.library. */
	luantiWorlds?: LuantiWorldLibrary;
	/** worlds.js: lower the import caps (tests, embedders). */
	luantiWorldLimits?: Partial<Record<"archiveBytes" | "uncompressedBytes" | "entries" | "pathDepth" | "nameBytes", number>>;
	_luanti_engine_version?: () => number;
	luantiLauncher?: LuantiLauncher;
	/**
	 * Called by the engine for every Lua error that stops a script: a mod that does not
	 * load, or a callback that fails. Set by the mod workshop or an embedder.
	 */
	luantiOnLuaError?: (error: LuantiLuaError) => void;
	/** The latest of those errors, oldest first, whether or not the hook was set. */
	luantiLuaErrors?: LuantiLuaError[];
	/** Called for every line added to the in-game chat, as plain text. */
	luantiOnChatMessage?: (line: string) => void;
	/** The latest of those lines, oldest first, whether or not the hook was set. */
	luantiChatLog?: string[];
	/**
	 * capture.js: the engine calls it with a photo (an empty array when it could not
	 * take one) and the caption the game gave, which may be empty.
	 */
	luantiPhoto?: (png: Uint8Array, caption: string) => void;
	/** capture.js: the caption of the place a clip started in. */
	luantiClipCaption?: (caption: string) => void;
	/** Ask for a photo of the next frame (src/porting_emscripten.cpp). */
	_luanti_request_photo?: () => void;
	/** Leave the HUD out while the page records the canvas. */
	_luanti_set_recording?: (recording: number) => void;
	/** Pointer probe set by the launcher before callMain; read once by the engine. */
	luantiInput?: { maxTouchPoints: number; coarsePointer: boolean };
	/** Set by launcher-input.js; the engine calls it when a text box gains or loses focus (CIrrDeviceSDL_web.cpp). */
	luantiTextInput?: (show: boolean, area: { x: number; y: number; width: number; height: number }) => void;
	luantiPackages?: LuantiPackages;
	/** Override for the asset manifest location (default: asset-manifest.json). */
	luantiAssetManifestUrl?: string;
	luantiTheater?: LuantiTheater;
	luantiVideoTexture?: LuantiVideoTexture;
	/** audio_unlock.js: resume suspended OpenAL contexts; returns how many. */
	luantiResumeAudio?: (reason?: string) => number;
	/** audio_unlock.js: comma-separated AudioContext states, or "none". */
	luantiAudioState?: () => string;
	/** SDL page-state word: BrowserAudioState mask, published by audio_unlock.js. */
	luantiPublishAudioState?: (state: number) => void;
	/** audio_unlock.js: suspend every OpenAL context and hold it there (embedder pause). */
	luantiSuspendAudio?: (reason?: string) => number;
	/** audio_unlock.js: release the hold and resume every stopped context. */
	luantiUnpauseAudio?: (reason?: string) => number;
	/** runtime_media.js: fetch media sets on demand for mods (core.web_media_request). */
	luantiRuntimeMedia?: LuantiRuntimeMedia;
	/** Render overrides read by CIrrDeviceSDL_web.cpp (`?webgl=`, `?render=`, `?swapsleep=`, `?glrestore=`, `?desync=`) and OpenGL/Driver.cpp (`?checkdraws=`). */
	luantiWebGL?: {
		/** Ask for a desynchronized (low-latency) context; `luantiWebGLInfo.desynchronized` says whether it was granted. */
		desynchronized?: boolean;
		/** Log the first draw that needs more vertices or indices than its buffer objects hold. */
		checkDraws?: boolean;
		major?: 1 | 2;
		render?: "proxy" | "offscreen" | "auto";
		swapSleepMs?: number;
		/** Context-loss response: rebuild GL resources (default), reload only ("off" or false), or force a failed rebuild. */
		restore?: "off" | "fail" | false;
	};
	/**
	 * Written by CIrrDeviceSDL_web.cpp: the context actually created. Everything but
	 * `render`, `attempt` and `explicitSwap` is read back from the context
	 * (webgl_info.js), so it is what the browser granted, not what was asked for.
	 */
	luantiWebGLInfo?: Partial<LuantiWebGLDescription> & Pick<LuantiWebGLDescription, "version"> & {
		/** Thread that owns the context: the browser main thread or the engine worker. */
		render: "proxy" | "offscreen";
		attempt: number;
		explicitSwap: boolean;
	};
	/**
	 * Worker pool occupancy (page only, written by the engine at startup and by
	 * `_luanti_debug_thread_pool`). `total` is idle + running workers; `atStart` is the
	 * total when the engine's main() began, which is -sPTHREAD_POOL_SIZE unless the glue
	 * had already grown it. `total > atStart` later means threads outran the pool.
	 */
	luantiThreadPool?: { idle: number; running: number; total: number; atStart: number };
	/** Tests: the same description, read again on request (`_luanti_debug_query_webgl_attributes`). */
	luantiWebGLInfoNow?: LuantiModule["luantiWebGLInfo"];
	/**
	 * webgl_info.js (page only): what a throwaway context on this page reports, read at load
	 * so the launcher can pick lighter defaults before the engine's own context exists;
	 * null when the browser gives no WebGL.
	 */
	luantiWebGLProbe?: LuantiWebGLDescription | null;
	/** webgl_info.js (every thread): the granted attributes and renderer of a context. */
	luantiDescribeWebGL?: (gl: WebGLRenderingContext | WebGL2RenderingContext) => LuantiWebGLDescription;
	/** Generated by CMake (build-info.js.in): the choices this build was configured with. */
	luantiBuild?: {
		type: string;
		/** The engine version (g_version_string). */
		version: string;
		simd: boolean;
		/** The exception model (`-DWASM_EXCEPTIONS`); "native" needs Wasm exception handling. */
		exceptions?: "js" | "native";
		lto: boolean;
		/** -DWASM_EXCEPTIONS: C++ exceptions in JavaScript, or in WebAssembly. */
		exceptions?: "js" | "native";
		/** "default" unless configured with -DWASM_MALLOC=. */
		malloc: string;
		/** Linked with `-sFULL_ES2` (client-side array emulation); off unless built with `-DWASM_FULL_ES2=ON`. */
		fullEs2?: boolean;
		/** Bytes: the -sINITIAL_MEMORY / -sMAXIMUM_MEMORY the binary was linked with. */
		initialMemory: number;
		maximumMemory: number;
	};
	/** The shared memory the engine runs in; startup.js creates it, or an embedder supplies it. */
	wasmMemory?: WebAssembly.Memory;
	/** startup.js: the checks that run before the engine allocates anything. */
	luantiStartup?: {
		build: LuantiModule["luantiBuild"] | null;
		simd: { required: boolean; supported: boolean | null };
		exceptions: { required: boolean; supported: boolean | null };
		memory: {
			state: "skipped" | "provided" | "reserved" | "failed";
			initial?: number;
			buildMaximum?: number;
			/** Ceiling of the memory in use (0 when none could be reserved). */
			maximum?: number;
			/** True when the granted ceiling is below the build's own maximum. */
			reduced?: boolean;
			attempts?: Array<{ maximum: number; ok: boolean; ms: number; error?: string }>;
		};
		fatal: { code: string; message: string } | null;
		/** Committed heap size now, in bytes. */
		heapBytes(): number;
		/** The allocator's sbrk break in bytes (0 before the engine runs): how much heap is carved up. */
		heapBreakBytes(): number;
	};
	/** perf.js: frame statistics the engine records in shared memory. */
	luantiPerf?: {
		available(): boolean;
		cursor(): number;
		samples(since?: number): { first: number; next: number; frames: Array<Record<string, number>> };
		summary(opts?: { seconds?: number; since?: number }): Record<string, any>;
	};
	luantiPerfToggle?: () => void;
	_luanti_set_render_scale?: (scale: number) => void;
	_luanti_get_render_scale?: () => number;
	_luanti_get_fps_limit?: () => number;
	/** webgl_compat.js: copies made for resizable-heap views (this thread only). */
	luantiWebGLCompat?: { stats(): Record<string, number> };
	/** present.js: shows a frame posted by the engine worker (offscreen mode). */
	luantiPresentFrame?: (bitmap: ImageBitmap, ackPtr: number) => void;
	luantiPresentStats?: () => { shown: number; dropped: number };
	/** Optional `?proxy=` override read by network.js before the launcher runs. */
	luantiProxyUrl?: string;
	/** Test hook: tweaks persistence timing (util/wasm/test_persistence_browser.py). */
	luantiPersistenceTestOptions?: Record<string, unknown>;
	/** Set and read by library_luanti.js alone: the page-state publisher it installs on the main thread. */
	luantiPublishPageState?: () => void;
}

/** Raw Wasm exports are available before Emscripten initializes the runtime. */
declare var wasmExports: {
	luanti_set_memory_ceiling(bytes: number): void;
	/** Only with `-sSTACK_OVERFLOW_CHECK=2` (EmscriptenDebug). */
	__set_stack_limits?: (base: number, end: number) => void;
	emscripten_stack_get_base(): number;
	emscripten_stack_get_end(): number;
};

interface LuantiWebConfig {
	serverListUrl: string;
	defaultProxy: string;
	/**
	 * Hosted proxy regions. `expires` (an ISO date or timestamp) is the deployment
	 * owner's own end date for a proxy: from then on the launcher stops offering
	 * it, instead of letting a join hang against a proxy nobody maintains.
	 */
	proxies: Array<{ id: string; label: string; url: string; expires?: string }>;
	/**
	 * Base URL (https:) of the relay that ContentDB downloads come through, ending
	 * in "/". Without it the launcher asks the chosen (else the first) proxy.
	 */
	contentRelay?: string;
	/** ContentDB itself; only tests set another. */
	contentdbUrl?: string;
}

declare var Module: LuantiModule;
declare var FS: any;
declare var IDBFS: any;
declare var AL: any;
declare var HEAPU8: Uint8Array;
// Emscripten --js-library scope (client/web/library_*.js).
declare var HEAP32: Int32Array;
declare var HEAPU32: Uint32Array;
declare var HEAPF64: Float64Array;
declare function addToLibrary(entries: Record<string, unknown>): void;
declare var LibraryManager: { library: Record<string, unknown> };
declare function mergeInto(target: Record<string, unknown>, entries: Record<string, unknown>): void;

/** A context as Emscripten's GL library ($GL) keeps it, plus the state library_luanti.js resets. */
interface LuantiGLContext {
	GLctx: (WebGLRenderingContext | WebGL2RenderingContext) & {
		canvas: OffscreenCanvas & { GLctxObject?: LuantiGLContext };
		currentArrayBufferBinding?: number;
		currentElementArrayBufferBinding?: number;
		currentPixelPackBufferBinding?: number;
		currentPixelUnpackBufferBinding?: number;
	};
	version: number;
	attributes?: Record<string, unknown>;
	clientBuffers?: Array<{ enabled: boolean; clientside: boolean }>;
	initExtensionsDone: boolean;
}

/** Emscripten's GL library ($GL); only what library_luanti.js uses. */
declare var GL: {
	contexts: Array<LuantiGLContext | null | undefined>;
	currentContext: LuantiGLContext | null | undefined;
	currArrayBuffer: number;
	currElementArrayBuffer: number;
	unpackAlignment?: number;
	registerContext(context: object, attributes: object): number;
	makeContextCurrent(handle: number): boolean;
	deleteContext(handle: number): void;
	initExtensions(context: LuantiGLContext): void;
	generateTempBuffers?: (quads: boolean, context: LuantiGLContext) => void;
	createOffscreenFramebuffer?: (context: LuantiGLContext) => void;
};
/** The calling thread's current WebGL context. */
declare var GLctx: LuantiGLContext["GLctx"] | undefined;

/** Emscripten's pthread library ($PThread): the worker pool. */
declare var PThread: { unusedWorkers: unknown[]; pthreads: Record<string, unknown> };

/** `self` on the application worker, as library_luanti.js posts frames with it. */
interface LuantiWorkerScope {
	postMessage(message: unknown, transfer: Transferable[]): void;
}
declare function _malloc(size: number): number;
declare function _free(pointer: number): void;
declare function addRunDependency(id: string): void;
declare function UTF8ToString(pointer: number): string;
declare function removeRunDependency(id: string): void;

/** The `detail` of the `luanti:persistence` event (persistence.js, plus worlds.js with `library`). */
interface LuantiPersistenceEvent {
	state: string;
	reason?: string | null;
	pending?: boolean;
	fatal?: boolean;
	error?: string | null;
	/** Present when the event reports a world-library operation (create, rename, ...). */
	library?: { operation: string; [key: string]: unknown };
}

/** The `detail` of the `luanti:package` event (packages.js). */
interface LuantiPackageEvent {
	name: string;
	state: string;
	loaded: number;
	total: number;
	error: string | null;
}

/** Page events fired by the --pre-js files (`window.dispatchEvent`). */
interface WindowEventMap {
	"luanti:persistence": CustomEvent<LuantiPersistenceEvent>;
	"luanti:package": CustomEvent<LuantiPackageEvent>;
	"luanti:network": CustomEvent<LuantiNetworkState>;
	/** webgl_info.js probed the browser's WebGL renderer: `Module.luantiWebGLProbe` is set. */
	"luanti:webgl-probed": Event;
	/** startup.js ended luanti.js before the engine existed; `detail` is `Module.luantiStartup.fatal`. */
	"luanti:startup-error": CustomEvent<{ code: string; message: string }>;
}

interface Window {
	Module: LuantiModule;
	LUANTI_WEB_CONFIG?: LuantiWebConfig;
	AL?: any;
	webkitAudioContext?: typeof AudioContext;
	/** Test hook (launcher-glloss.js): keeps the WEBGL_lose_context extension of the context it lost. */
	luantiLoseContextExt?: WEBGL_lose_context;
}
