// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

// The contract between the launcher scripts themselves (launcher*.js).
//
// emscripten-module.d.ts is the contract with the engine and the --pre-js
// files: everything C++ or an embedder may reach through `Module`. This file
// is the other half. The launcher is several classic scripts loaded from
// shell.html in a fixed order (see doc/compiling/wasm-embedding.md); the first
// one, launcher.js, creates `window.luantiShell` and each later script adds the
// piece it owns. Nothing here is reachable from C++, so nothing here belongs
// on `Module`.

/** A validated launch request (launcher-start.js). */
interface LuantiSession {
	mode: "local" | "remote";
	address: string;
	port: number;
	name: string;
	game: string;
	/** The singleplayer world to open; null for a remote server. */
	world: string | null;
	/** View-distance preset: "60", "100" or "160". */
	view: string;
	language: string;
	/** A local world hosted for guests ("Play with a friend"): the engine runs a server. */
	host?: boolean;
	/** A remote join into a friend's room (`?room=`): the room id. */
	room?: string;
}

/**
 * The launcher markup is fixed (client/web/shell.html), so every element is
 * looked up once, by id, in launcher.js and typed here.
 */
interface LuantiLauncherUi {
	launcher: HTMLElement;
	gameShell: HTMLElement;
	form: HTMLFormElement;
	localTab: HTMLButtonElement;
	remoteTab: HTMLButtonElement;
	localPanel: HTMLElement;
	remotePanel: HTMLElement;
	address: HTMLInputElement;
	port: HTMLInputElement;
	name: HTMLInputElement;
	game: HTMLSelectElement;
	quality: HTMLSelectElement;
	language: HTMLSelectElement;
	proxyRegion: HTMLSelectElement;
	customProxyRow: HTMLElement;
	proxyUrl: HTMLInputElement;
	proxyNotice: HTMLElement;
	proxySummary: HTMLElement;
	proxyAlert: HTMLElement;
	proxyAlertText: HTMLElement;
	proxyAlertReload: HTMLButtonElement;
	play: HTMLButtonElement;
	playLabel: HTMLElement;
	error: HTMLElement;
	serverListButton: HTMLButtonElement;
	serverList: HTMLElement;
	/** The text field that stands in for a hardware keyboard (launcher-input.js). */
	textField: HTMLFormElement;
	textInput: HTMLInputElement;
	textCancel: HTMLButtonElement;
	loading: HTMLElement;
	loadingPhase: HTMLElement;
	loadingStatus: HTMLElement;
	loadingProgress: HTMLElement;
	share: HTMLButtonElement;
	fullscreen: HTMLButtonElement;
	consoleButton: HTMLButtonElement;
	consolePanel: HTMLDetailsElement;
	consoleOutput: HTMLElement;
	consoleClear: HTMLButtonElement;
	resume: HTMLElement;
	resumeButton: HTMLButtonElement;
	glLost: HTMLElement;
	glLostText: HTMLElement;
	glLostReload: HTMLButtonElement;
	update: HTMLElement;
	updateReload: HTMLButtonElement;
	worldList: HTMLElement;
	newWorld: HTMLButtonElement;
	importWorld: HTMLButtonElement;
	importFile: HTMLInputElement;
	moreGames: HTMLButtonElement;
	workshopButton: HTMLButtonElement;
	workshopGameButton: HTMLButtonElement;
	photo: HTMLButtonElement;
	clip: HTMLButtonElement;
	captureStatus: HTMLElement;
	libraryStatus: HTMLElement;
	storageNote: HTMLElement;
	dialog: HTMLDialogElement;
	dialogForm: HTMLFormElement;
	dialogTitle: HTMLElement;
	dialogBody: HTMLElement;
	dialogError: HTMLElement;
	dialogCancel: HTMLButtonElement;
	dialogConfirm: HTMLButtonElement;
}

/** The launcher's session state. Owned by launcher.js; the other scripts read it. */
interface LuantiLauncherState {
	/** The engine runtime exists (`onRuntimeInitialized` ran). */
	runtimeReady: boolean;
	/** The eager `core` asset package is mounted. */
	coreReady: boolean;
	/** `callMain` has been called: the engine owns the canvas and the open world. */
	started: boolean;
	launchInFlight: boolean;
	backgroundStarted: boolean;
	/** Embedder pause request; kept so one made before the runtime exists still applies. */
	enginePaused: boolean;
	activeMode: "local" | "remote";
	/** assets, storage, engine, menu, loading or playing (the engine may report others). */
	activePhase: string;
	currentSession: LuantiSession | null;
	loadingShellDismissed: boolean;
	/** Set when startup.js ended luanti.js before the engine existed. */
	startupFailure: { code?: string; message?: string } | null;
}

/**
 * Moments launcher.js announces to the scripts that load after it. "ready": Start world
 * works; "stopped": the engine left the world, cleanly or with an error (its last phase).
 */
type LuantiLauncherEvent = "ready" | "playing" | "stopped" | "framepresented";

/** The world-library panel (launcher-library.js), which renders `Module.luantiWorlds`. */
interface LuantiLauncherLibrary {
	/** Re-read the saved worlds and redraw the list. */
	refresh(): Promise<void>;
	/** The selected world's name, or null for the game's default world. */
	selectedWorld(): string | null;
	/** Show the world's game and select the world. */
	select(name: string): Promise<void>;
	/** The launcher's modal; resolves with `accept`'s result, or null when cancelled. */
	dialog(options: { title: string; body: any; confirm?: string | null; cancel?: string; danger?: boolean;
		accept?: () => any }): Promise<any>;
	make(tag: string, attributes?: Record<string, any>, content?: Array<Node | string> | Node | string): any;
	field(label: string, control: { id: string }): any[];
	sizeText(bytes: number | null | undefined): string;
	/** Hand a file to the browser's downloads. */
	download(blob: Blob, fileName: string): void;
	/** Create the session's world if it does not exist yet, and mark it played. */
	prepareWorld(session: LuantiSession): Promise<void>;
}

/** The multiplayer connection panel (launcher-connect.js). */
interface LuantiLauncherConnect {
	/** Apply the chosen proxy to `Module.luantiNetwork`; throws a player-facing Error. */
	validateProxy(remote: boolean): string;
	/**
	 * Start the join clock and dial the chosen proxy once, before the engine is
	 * started. Resolves when a join can go ahead; rejects with a player-facing
	 * Error carrying the proxy's own reason.
	 */
	preflight(): Promise<LuantiNetworkProbeResult | null>;
	/** Why joining a server is not possible with the current choices, or "". */
	blocker(): string;
	/** The chosen proxy, else the deployment's first one, or "". */
	proxyUrl(): string;
}

/** A game or mod from ContentDB as launcher-content.js stores it. */
interface LuantiContentPackage {
	/** "author/name" on ContentDB. */
	id: string;
	author: string;
	name: string;
	title: string;
	/** The engine's id of a game; null for a mod or mod pack. */
	gameId: string | null;
	/** ContentDB's release number. */
	release: number;
	license: string;
	/** ContentDB's content warnings. */
	warnings: string[];
	page: string;
	/** Its scripts mention core.request_insecure_environment, which is never granted. */
	insecure: boolean;
	installed: number;
	/** Bytes of `zip`, and of the files in it. */
	size: number;
	unpacked: number;
	/** The folder of the zip that is the game or mod: "" or "name/". */
	prefix: string;
	/** The mods in it, each with the mods it cannot do without. */
	mods: Array<{ name: string; depends: string[] }>;
	zip: Blob;
}

/** Installed packages in IndexedDB. put() stores all of its records or none. */
interface LuantiContentStore {
	list(): Promise<LuantiContentPackage[]>;
	put(records: LuantiContentPackage[]): Promise<unknown>;
	remove(id: string): Promise<unknown>;
}

/** Installed games and mods (launcher-content.js); also what content/library.js builds on. */
interface LuantiLauncherContent {
	store: LuantiContentStore;
	/** What a package may be. */
	limits: { archiveBytes: number; uncompressedBytes: number; entries: number; pathDepth: number; nameBytes: number };
	/** Resolves once the launcher's game list is filled. */
	ready(): Promise<void>;
	refreshGames(): Promise<void>;
	/** The games of this build: id -> title. */
	bundledGames(): Promise<Record<string, string>>;
	/** The names of the mods a game brings along. */
	gameMods(id: string): Promise<string[]>;
	/** What a world.mt asks for; `others`: mods it has that no installed package brings. */
	worldMods(world: string): { isEnabled(name: string): boolean; others: string[] };
	/** The mods made in the workshop. */
	userMods(): string[];
	/** Put the session's game and its world's installed mods into the filesystem. */
	prepare(session: LuantiSession, onProgress: (label: string, done: number, total: number) => void): Promise<void>;
	/** Bytes as something zip.js can read like a Blob. */
	inMemory(bytes: Uint8Array<ArrayBuffer>): any;
	inParallel<T>(items: T[], act: (item: T) => Promise<unknown>): Promise<unknown>;
	/** An archive's files, each path checked. */
	entriesOf(blob: any): Promise<Array<{ path: string; entry: any }>>;
	readEntry(blob: any, entry: any): Promise<Uint8Array>;
	/** Open the world's Mods… dialog. */
	chooseMods(world: string): void;
}

/** Pointer, touch, audio and canvas-size handling (launcher-input.js). */
interface LuantiLauncherInput {
	unlockAudio(): void;
	/** Match the canvas backing store to its CSS box (a no-op once the engine runs). */
	syncCanvasBackingStore(): void;
	/** What the engine reads once, before `callMain` (`Module.luantiInput`). */
	probe(): NonNullable<LuantiModule["luantiInput"]>;
	/** Show or hide the soft-keyboard text field (the engine drives it on coarse pointers). */
	setTextField(show: boolean): void;
}

/** What the workshop keeps in sessionStorage ("luanti.workshop") across a reload of the tab. */
interface LuantiWorkshopState {
	open: boolean;
	mod: string | null;
	file: string | null;
	world: string;
	panel: "problems" | "chat";
	/** The editor's cursor, undo history and scroll position (workshop/editor.js). */
	editor?: any;
	/** The world to start once the page is back. */
	run?: string;
}

/** The mod workshop (workshop/workshop.js), once loaded. */
interface LuantiWorkshop {
	toggle(open?: boolean): void;
	/** Continue after a reload, and offer the mod of a `?mod=` link. */
	resume(saved: LuantiWorkshopState | null, shared: string | null): Promise<void>;
}

/** `window.luantiShell`: created by launcher.js, extended by each launcher script after it. */
interface LuantiLauncherShell {
	config: Partial<LuantiWebConfig>;
	query: URLSearchParams;
	ui: LuantiLauncherUi;
	state: LuantiLauncherState;

	appendLog(kind: string, values: ArrayLike<unknown>): void;
	/** Show (or, with an empty message, hide) the launch-form error line. */
	showError(message: string): void;
	/** `percent` is null or undefined when unknown. */
	reportStatus(message: string | null, percent?: number | null, phase?: string | null): void;
	safeStorageGet(key: string): string;
	safeStorageSet(key: string, value: string): void;
	on(event: LuantiLauncherEvent, handler: () => void): void;
	/**
	 * Whether the engine should keep calling `notifyFramePresented` after the
	 * loading shell is dismissed. launcher-library.js replaces this while it
	 * waits to capture a world thumbnail.
	 */
	frameHookWanted(): boolean;
	/** launcher-workshop.js: `?autostart=1` must not start a world now. */
	holdAutostart: boolean;

	library?: LuantiLauncherLibrary;
	connect?: LuantiLauncherConnect;
	/** Host the named library world for guests (launcher-start.js). */
	playWithFriend?: (world: string) => void;
	input?: LuantiLauncherInput;
	content?: LuantiLauncherContent;
}

interface Window {
	luantiShell?: LuantiLauncherShell;
}
