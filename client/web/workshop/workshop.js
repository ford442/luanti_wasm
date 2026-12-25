// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

// @ts-check

// The mod workshop: write a Lua mod in the page, run it in a world, share it.
// Full-screen over the launcher, docked beside a running game.
//
// "Run" saves the mod, enables it in the chosen world and starts that world.
// Luanti cannot unregister what a mod registered, so with a world already
// running it stops the engine (which saves the world), then reloads the tab;
// sessionStorage carries the open file, cursor and undo history across.
//
// Loaded by ../launcher-workshop.js, only when it is wanted.

import {createEditor} from "./editor.js";
import {createModStore, isTextFile, locateError} from "./mods.js";
import {templates} from "./templates.js";

const STATE_KEY = "luanti.workshop";
const AUTOSAVE_MS = 600;
// A clean stop saves the world, which can take a few seconds; after this
// the reload goes ahead anyway, as if the player had pressed Reload.
const STOP_TIMEOUT_MS = 20000;
const CHAT_LINES = 300;

/** @param {any} error */
function messageOf(error) {
	return String(error && error.message || error);
}

/** The first line of a Lua error, without the location it starts with. @param {string} message */
function headline(message) {
	return message.split("\n")[0].replace(/^.*?\.lua:\d+: /, "");
}

function loadStyles() {
	return new Promise((resolve, reject) => {
		const link = document.createElement("link");
		link.rel = "stylesheet";
		link.href = new URL("workshop.css", import.meta.url).href;
		link.onload = resolve;
		link.onerror = () => reject(new Error("workshop.css did not load"));
		document.head.append(link);
	});
}

/**
 * @param {LuantiLauncherShell} shell
 * @returns {Promise<LuantiWorkshop>}
 */
export async function start(shell) {
	const launcher = shell.library;
	const library = Module.luantiWorlds;
	if (!launcher || !library)
		throw new Error("the world library is not available");
	const {dialog, field, make} = launcher;
	const {state, ui} = shell;
	await Promise.all([loadStyles(), library.ready()]);
	const store = createModStore(library);

	/** @type {string | null} */
	let mod = null;
	/** @type {string | null} The open file, relative to the mod. */
	let file = null;
	let dirty = false;
	let busy = false;
	/** @type {ReturnType<typeof setTimeout> | undefined} */
	let saveTimer;
	/** @type {"problems" | "chat"} */
	let panel = "problems";
	/** @type {LuantiLuaError[]} */
	const problems = [];
	/** @type {import("./editor.js").ApiFunction[]} */
	let api = [];
	fetch(new URL("lua-api.json", import.meta.url)).then(async (response) => {
		if (!response.ok)
			throw new Error("HTTP " + response.status);
		api = (await response.json()).functions;
	}).catch((error) => shell.appendLog("workshop", ["no API completion: " + messageOf(error)]));

	// ------------------------------------------------------------------- DOM

	/** @param {string} id @param {string} text @param {() => unknown} action @param {string} [className] */
	function button(id, text, action, className) {
		const node = make("button", {type: "button", id: "luanti-workshop-" + id, className}, text);
		node.addEventListener("click", () => attempt(action));
		return /** @type {HTMLButtonElement} */ (node);
	}

	const modSelect = /** @type {HTMLSelectElement} */ (make("select", {id: "luanti-workshop-mod", "aria-label": "Mod"}));
	const worldSelect = /** @type {HTMLSelectElement} */ (make("select", {id: "luanti-workshop-world", "aria-label": "World to run in"}));
	const runButton = button("run", "Run ▶", run, "primary-button");
	const disableButton = button("disable", "Take out of world", takeOut);
	const exportButton = button("export", "Export", exportMod);
	const deleteButton = button("delete", "Delete", deleteMod);
	const addFileButton = button("add-file", "New file", addFile);
	const addTextureButton = button("add-texture", "Add texture", () => texturePicker.click());
	const removeFileButton = button("remove-file", "Delete file", removeFile);
	const texturePicker = make("input", {type: "file", accept: ".png,image/png", multiple: true, hidden: true});
	const zipPicker = make("input", {type: "file", accept: ".zip,application/zip", hidden: true,
		id: "luanti-workshop-import-file"});
	const fileList = make("ul", {className: "workshop-files", id: "luanti-workshop-files"});
	const editorHost = make("div", {className: "workshop-editor", id: "luanti-workshop-editor"});
	const preview = make("div", {className: "workshop-preview", hidden: true});
	const empty = make("div", {className: "workshop-empty"}, [
		make("p", {}, "Write a mod in Lua and try it in a world straight away. Nothing to install."),
		button("first-mod", "New mod", newMod, "primary-button"),
	]);
	const status = make("span", {className: "workshop-status", id: "luanti-workshop-status", role: "status"});
	const problemsTab = button("problems-tab", "Problems", () => showPanel("problems"));
	const chatTab = button("chat-tab", "Chat", () => showPanel("chat"));
	const problemList = make("ul", {className: "workshop-problems", id: "luanti-workshop-problems"});
	const chatLog = make("pre", {className: "workshop-chat", id: "luanti-workshop-chat", tabindex: "0"});
	const root = make("section", {className: "workshop", id: "luanti-workshop", "aria-label": "Mod workshop", hidden: true}, [
		make("header", {className: "workshop-bar"}, [
			make("strong", {}, "Mod workshop"), modSelect,
			button("new", "New mod", newMod),
			button("import", "Import", () => zipPicker.click()),
			exportButton,
			button("share", "Share", shareLink),
			deleteButton,
			button("close", "Close", () => toggle(false), "workshop-close"),
		]),
		make("div", {className: "workshop-bar"}, [
			make("label", {for: worldSelect.id}, "Run in"), worldSelect, runButton, disableButton, status,
		]),
		make("div", {className: "workshop-body"}, [
			make("aside", {}, [fileList,
				make("div", {className: "workshop-file-actions"}, [addFileButton, addTextureButton, removeFileButton]),
				make("p", {className: "field-note"}, "Drop PNG textures here.")]),
			editorHost, preview, empty,
		]),
		make("footer", {}, [
			make("div", {className: "workshop-tabs"}, [problemsTab, chatTab]), problemList, chatLog,
		]),
		texturePicker, zipPicker,
	]);
	document.body.append(root);

	const editor = createEditor(editorHost, {
		functions: () => api,
		onChange() {
			dirty = true;
			setStatus("Editing…");
			clearTimeout(saveTimer);
			saveTimer = setTimeout(() => attempt(flush), AUTOSAVE_MS);
		},
		onSave: () => { attempt(flush); },
		onRun: () => { attempt(run); },
	});

	// SDL listens for keys on the window and would act on them (and prevent
	// their default). What is typed here, or in a dialog, is not for the game.
	for (const area of [root, ui.dialog])
		for (const type of ["keydown", "keyup", "keypress"])
			area.addEventListener(type, (/** @type {Event} */ event) => event.stopPropagation());

	// The game captures the pointer as soon as it can, which would pull it out
	// of the editor. While the player works here, it has to be asked for with
	// a click on the game.
	let working = true;
	window.addEventListener("pointerdown", (event) => {
		const target = /** @type {Node} */ (event.target);
		working = root.contains(target) || ui.dialog.contains(target);
	}, {capture: true});
	const requestPointerLock = Module.canvas.requestPointerLock;
	Module.canvas.requestPointerLock = function(options) {
		return working && !root.hidden ? Promise.resolve() : requestPointerLock.call(this, options);
	};

	/** @param {string} text @param {boolean} [isError] */
	function setStatus(text, isError) {
		status.textContent = text;
		status.classList.toggle("is-error", !!isError);
	}

	/** Run an action of the panel; what goes wrong ends up in the status line. @param {() => unknown} action */
	async function attempt(action) {
		try {
			await action();
		} catch (error) {
			setStatus(messageOf(error), true);
		}
	}

	// ------------------------------------------------------------ mods, files

	/** Write the open file; resolves once it is in the browser's storage. */
	async function flush() {
		clearTimeout(saveTimer);
		if (dirty && mod && file) {
			store.write(mod, file, editor.text());
			dirty = false;
			await store.save();
			if (!dirty)
				setStatus("Saved");
		}
	}

	function renderMods() {
		const mods = store.list();
		if (!mod || !mods.includes(mod))
			mod = mods[0] || null;
		modSelect.replaceChildren(...mods.map((name) => make("option", {value: name}, name)));
		modSelect.value = mod || "";
		for (const control of [modSelect, runButton, disableButton, exportButton, deleteButton,
			addFileButton, addTextureButton, removeFileButton])
			control.disabled = !mod;
		renderWorldState();
	}

	function renderFiles() {
		fileList.replaceChildren(...(mod ? store.files(mod) : []).map((entry) => {
			const open = make("button", {type: "button", "data-path": entry.path,
				"aria-current": entry.path === file ? "true" : null}, entry.path);
			open.addEventListener("click", () => attempt(() => openFile(entry.path)));
			return make("li", {}, open);
		}));
	}

	/** @param {string | null} path */
	async function openFile(path) {
		await flush();
		file = mod && path && store.files(mod).some((entry) => entry.path === path) ? path : null;
		const isText = !!file && isTextFile(file);
		editorHost.hidden = !isText;
		preview.hidden = !file || isText;
		empty.hidden = !!mod;
		const image = preview.querySelector("img");
		if (image)
			URL.revokeObjectURL(image.src);
		preview.replaceChildren();
		if (mod && file && isText) {
			editor.open(file, store.readText(mod, file) || "");
		} else if (mod && file) {
			preview.append(/\.png$/i.test(file) ?
				make("img", {alt: file, src: URL.createObjectURL(new Blob([store.readBytes(mod, file)], {type: "image/png"}))}) :
				make("p", {}, "This file cannot be edited here."));
			preview.append(make("p", {}, file.slice(file.lastIndexOf("/") + 1)));
		}
		renderFiles();
	}

	/** @param {string | null} name @param {string} [path] */
	async function openMod(name, path) {
		await flush();
		mod = name;
		renderMods();
		await openFile(path || "init.lua");
	}

	async function newMod() {
		await flush();
		const name = make("input", {id: "luanti-workshop-new-name", maxlength: "48", autocomplete: "off", spellcheck: "false"});
		let suggestion = "mymod";
		for (let n = 2; store.exists(suggestion); n++)
			suggestion = "mymod" + n;
		name.value = suggestion;
		const gallery = make("div", {className: "workshop-gallery", role: "radiogroup", "aria-label": "Start from"},
			templates.map((entry, index) => make("label", {}, [
				make("input", {type: "radio", name: "template", value: entry.id, checked: index === 0}),
				make("strong", {}, entry.title), make("span", {}, entry.description),
			])));
		const created = await dialog({
			title: "New mod",
			body: [...field("Name (lower-case letters, numbers and _)", name), make("label", {}, "Start from"), gallery],
			confirm: "Create mod",
			accept: () => store.create(name.value, gallery.querySelector("input:checked").value),
		});
		if (!created)
			return;
		await openMod(created);
		await store.save();
		setStatus("Created " + created + ". Press Run to try it.");
		editor.focus();
	}

	async function deleteMod() {
		const name = mod;
		if (!name || !await dialog({title: "Delete " + name + "?", danger: true, confirm: "Delete mod",
			body: make("p", {}, "This removes the mod from this browser for good, and blocks and items it " +
				"added to a world become unknown. Export it first if you might want it back.")}))
			return;
		dirty = false;
		store.remove(name);
		await openMod(null);
		await store.save();
		setStatus("Deleted " + name);
	}

	async function addFile() {
		const name = make("input", {id: "luanti-workshop-file-name", autocomplete: "off", spellcheck: "false",
			placeholder: "blocks.lua"});
		const created = await dialog({title: "New file", confirm: "Create file", body: field("File name", name),
			accept() {
				const path = name.value.trim();
				if (!isTextFile(path))
					throw new Error("Give it a text file ending, such as .lua or .txt.");
				if (store.files(/** @type {string} */ (mod)).some((entry) => entry.path === path))
					throw new Error(path + " already exists.");
				store.write(/** @type {string} */ (mod), path, "");
				return path;
			}});
		if (!created)
			return;
		await openFile(created);
		await store.save();
		if (created.endsWith(".lua"))
			setStatus("Load it from init.lua: dofile(core.get_modpath(\"" + mod + "\") .. \"/" + created + "\")");
	}

	async function removeFile() {
		if (!mod || !file || !await dialog({title: "Delete " + file + "?", danger: true, confirm: "Delete file",
			body: make("p", {}, "This cannot be undone.")}))
			return;
		dirty = false;
		store.removeFile(mod, file);
		await openFile("init.lua");
		await store.save();
	}

	/** @param {File[]} dropped */
	async function addFiles(dropped) {
		const zip = dropped.find((entry) => /\.zip$/i.test(entry.name));
		if (zip)
			return importZip(zip);
		if (!mod)
			throw new Error("Create a mod first, then add textures to it.");
		let last = null;
		for (const entry of dropped)
			last = store.addTexture(mod, entry.name, new Uint8Array(await entry.arrayBuffer()));
		if (last) {
			await openFile(last);
			await store.save();
			setStatus("Added. Use the file name in your code: \"" + last.slice("textures/".length) + "\"");
		}
	}

	// --------------------------------------------------------------- sharing

	async function exportMod() {
		if (!mod)
			return;
		await flush();
		launcher?.download(await store.exportMod(mod), mod + ".zip");
		setStatus("Exported " + mod + ".zip");
	}

	async function shareLink() {
		const url = make("input", {id: "luanti-workshop-share-url", type: "url", placeholder: "https://example.org/mymod.zip",
			autocomplete: "off", spellcheck: "false"});
		const link = await dialog({
			title: "Share a mod as a link",
			body: [make("p", {}, "Export the mod, put the zip on a web host that allows other sites to read it (CORS), " +
				"and paste its address. Whoever opens the link sees the mod's files before anything runs."),
			...field("Address of the zip", url)],
			confirm: "Copy link",
			async accept() {
				if (!/^https:\/\//i.test(url.value.trim()) || !URL.canParse(url.value.trim()))
					throw new Error("The address has to start with https://");
				const made = new URL(location.pathname, location.href);
				made.searchParams.set("mod", url.value.trim());
				await navigator.clipboard.writeText(made.href).catch(() => { window.prompt("Copy this link", made.href); });
				return made.href;
			},
		});
		if (link)
			setStatus("Link copied");
	}

	/** @param {import("./mods.js").ModFile[]} files */
	function fileTable(files) {
		return make("ul", {className: "workshop-file-table"}, files.map((entry) =>
			make("li", {}, entry.path + " (" + launcher?.sizeText(entry.size) + ")")));
	}

	/**
	 * Shows what an archive holds and stores it if the player agrees. It does
	 * not run: that takes Run, which asks once more (approve).
	 * @param {Blob} blob
	 * @param {import("./mods.js").ModPlan} plan
	 * @param {{url: string, host: string} | null} source
	 */
	async function confirmImport(blob, plan, source) {
		const body = [make("p", {}, (source ? "A link asked to add a mod from " + source.host + ". " : "") +
			"A mod is a program that runs inside your worlds. Adding it does not run it yet. These are its files:"),
		fileTable(plan.files)];
		if (plan.exists)
			body.push(make("p", {className: "form-error"}, "You already have a mod called " + plan.name +
				". It will be replaced" + (plan.enabledIn.length ? ", and taken out of: " + plan.enabledIn.join(", ") : "") + "."));
		const added = await dialog({title: "Add the mod " + plan.name + "?", body,
			confirm: plan.exists ? "Replace mod" : "Add mod", danger: plan.exists,
			accept: () => store.importMod(blob, plan, source ? source.url : null)});
		if (!added)
			return;
		dirty = false;
		await openMod(added);
		setStatus("Added " + added + ". Read it, then press Run to try it.");
	}

	/** @param {File} zip */
	async function importZip(zip) {
		await flush();
		await confirmImport(zip, await store.inspect(zip, zip.name), null);
	}

	/** @param {string} url */
	async function openShared(url) {
		setStatus("Downloading a shared mod…");
		try {
			const shared = await store.fetchShared(url, (done) =>
				setStatus("Downloading a shared mod… " + launcher?.sizeText(done)));
			setStatus("");
			await confirmImport(shared.blob, shared.plan, shared);
		} catch (error) {
			throw new Error("Could not open the shared mod: " + messageOf(error), {cause: error});
		} finally {
			const clean = new URL(location.href);
			clean.searchParams.delete("mod");
			history.replaceState(history.state, "", clean.href);
		}
	}

	/** An imported mod runs only after the player agreed to its files. @param {string} name */
	async function approve(name) {
		const origin = store.origin(name);
		if (!origin || origin.approved)
			return true;
		if (!await dialog({title: "Run " + name + "?", confirm: "Run mod",
			body: [make("p", {}, "You imported this mod" + (origin.source ? " from " + origin.source : "") +
				". Run it only if you trust where it came from. Its files:"), fileTable(store.files(name))]}))
			return false;
		store.approve(name);
		return true;
	}

	// ----------------------------------------------------------- worlds, Run

	/** @param {string | null} [wanted] */
	async function renderWorlds(wanted) {
		const offered = Array.from(ui.game.options, (option) => option.value);
		const worlds = (await launcher?.refresh(), await library?.list() || [])
			.filter((world) => offered.includes(world.game));
		const current = wanted ?? worldSelect.value;
		worldSelect.replaceChildren(...worlds.map((world) => make("option", {value: world.name}, world.name)),
			make("option", {value: ""}, "New test world"));
		const preferred = [current, state.currentSession?.world, launcher?.selectedWorld()]
			.find((name) => name && worlds.some((world) => world.name === name));
		worldSelect.value = preferred || "";
		renderWorldState();
	}

	function renderWorldState() {
		disableButton.hidden = !mod || !worldSelect.value || !store.isEnabled(mod, worldSelect.value);
	}

	async function takeOut() {
		if (!mod || !worldSelect.value)
			return;
		store.setEnabled(mod, worldSelect.value, false);
		await store.save();
		renderWorldState();
		setStatus(mod + " will not load the next time " + worldSelect.value + " starts");
	}

	/** Leave the running world the way quitting does, so that it is saved. @returns {Promise<void>} */
	function stopWorld() {
		return new Promise((resolve) => {
			const stop = Module._luanti_request_shutdown;
			if (state.activePhase === "error" || !stop) {
				resolve();
				return;
			}
			setTimeout(resolve, STOP_TIMEOUT_MS);
			shell.on("stopped", resolve);
			Module.luantiLauncher?.setPaused(false);
			stop();
		});
	}

	async function run() {
		if (!mod || busy)
			return;
		if (state.currentSession && state.started &&
				(state.currentSession.mode === "remote" || state.currentSession.host))
			throw new Error(state.currentSession.host ? "Friends are playing in this world. Reload the page to end the room, then run the mod." :
				"You are on a server. Reload the page, then run the mod in a world of your own.");
		busy = true;
		runButton.disabled = true;
		try {
			await flush();
			if (!await approve(mod))
				return;
			let world = worldSelect.value;
			if (!world && library) {
				world = (await library.create({name: await library.suggestName("Workshop"),
					game: ui.game.value || "luanti_web", creative: true})).name;
				await renderWorlds(world);
			}
			problems.length = 0;
			editor.clearErrors();
			renderProblems();
			if (!state.started && !state.launchInFlight) {
				store.setEnabled(mod, world, true);
				await store.save();
				await startWorld(world);
				return;
			}
			setStatus("Saving the world…");
			await stopWorld();
			store.setEnabled(mod, world, true);
			await store.save();
			remember(world);
			window.removeEventListener("pagehide", onPageHide);
			location.reload();
			await new Promise(() => {}); // Nothing more happens on this page.
		} finally {
			busy = false;
			runButton.disabled = !mod;
			renderWorldState();
		}
	}

	/** @param {string} world */
	async function startWorld(world) {
		setStatus("Starting " + world + "…");
		if (!(state.runtimeReady && state.coreReady))
			await new Promise((resolve) => shell.on("ready", () => resolve(undefined)));
		if (state.activeMode !== "local")
			ui.localTab.click();
		await launcher?.select(world);
		ui.form.requestSubmit();
		if (!state.launchInFlight)
			throw new Error(ui.error.textContent || "The world did not start.");
	}

	// The launcher hides the game again when a launch fails, with the reason
	// in its own form, which the workshop covers.
	function followGame() {
		document.body.classList.toggle("workshop-docked", !root.hidden && !ui.gameShell.hidden);
		if (ui.gameShell.hidden && !ui.error.hidden)
			setStatus(ui.error.textContent || "", true);
	}
	new MutationObserver(followGame).observe(ui.gameShell, {attributes: true, attributeFilter: ["hidden"]});
	shell.on("playing", () => {
		setStatus("Running in " + (state.currentSession?.world || "the world"));
		// Too narrow for both (workshop.css): show the game.
		if (matchMedia("(max-width: 860px)").matches)
			toggle(false);
	});

	// ----------------------------------------------------------- the engine

	/** @param {"problems" | "chat"} name */
	function showPanel(name) {
		panel = name;
		problemList.hidden = name !== "problems";
		chatLog.hidden = name !== "chat";
		problemsTab.setAttribute("aria-pressed", String(name === "problems"));
		chatTab.setAttribute("aria-pressed", String(name === "chat"));
		chatLog.scrollTop = chatLog.scrollHeight;
	}

	/** @param {LuantiLuaError} problem */
	async function showProblem(problem) {
		const place = locateError(problem, store.list(), store.files);
		if (!place)
			return;
		if (place.mod !== mod || place.path !== file) {
			await flush();
			await openMod(place.mod, place.path);
		}
		editor.showError(place.line, headline(problem.message));
	}

	function renderProblems() {
		problemsTab.textContent = problems.length ? "Problems (" + problems.length + ")" : "Problems";
		problemList.replaceChildren(...problems.map((problem) => {
			const place = locateError(problem, store.list(), store.files);
			const jump = make("button", {type: "button", disabled: !place}, [
				make("strong", {}, place ? place.mod + "/" + place.path + ":" + place.line :
					problem.file ? problem.file + ":" + problem.line : "The world stopped"),
				" " + headline(problem.message)]);
			jump.addEventListener("click", () => attempt(() => showProblem(problem)));
			return make("li", {}, [jump, make("details", {}, [make("summary", {}, "Details"), make("pre", {}, problem.message)])]);
		}));
		if (!problems.length)
			problemList.append(make("li", {className: "field-note"}, "Lua errors show up here."));
	}

	/** @param {LuantiLuaError} problem */
	function addProblem(problem) {
		// The first error is the cause; what follows is fallout of the same stop.
		if (problems.some((entry) => entry.message === problem.message))
			return;
		problems.push(problem);
		renderProblems();
		showPanel("problems");
		if (problems.length === 1) {
			toggle(true);
			setStatus("Error: " + headline(problem.message), true);
			attempt(() => showProblem(problem));
		}
	}

	/** @param {string[]} lines */
	function addChat(lines) {
		const atEnd = chatLog.scrollTop + chatLog.clientHeight >= chatLog.scrollHeight - 8;
		chatLog.append(...lines.map((line) => line + "\n"));
		while (chatLog.childNodes.length > CHAT_LINES)
			chatLog.firstChild.remove();
		if (atEnd)
			chatLog.scrollTop = chatLog.scrollHeight;
	}

	// library_luanti.js keeps what came before the workshop was opened. An
	// embedder's own hooks keep working.
	const luaErrorHook = Module.luantiOnLuaError;
	Module.luantiOnLuaError = (error) => {
		luaErrorHook?.(error);
		addProblem(error);
	};
	const chatHook = Module.luantiOnChatMessage;
	Module.luantiOnChatMessage = (line) => {
		chatHook?.(line);
		addChat([line]);
	};
	// A world can also refuse to start without a Lua error: a missing dependency.
	shell.on("stopped", () => {
		if (state.activePhase === "error" && !problems.length)
			addProblem({mod: "", file: "", line: 0, message: ui.loadingStatus.textContent || "The world stopped"});
	});

	// ---------------------------------------------------------------- events

	modSelect.addEventListener("change", () => attempt(() => openMod(modSelect.value)));
	worldSelect.addEventListener("change", renderWorldState);
	texturePicker.addEventListener("change", () => {
		const chosen = /** @type {File[]} */ (Array.from(texturePicker.files));
		texturePicker.value = "";
		attempt(() => addFiles(chosen));
	});
	zipPicker.addEventListener("change", () => {
		const chosen = zipPicker.files[0];
		zipPicker.value = "";
		if (chosen)
			attempt(() => importZip(chosen));
	});
	root.addEventListener("dragover", (/** @type {DragEvent} */ event) => {
		if (event.dataTransfer?.types.includes("Files")) {
			event.preventDefault();
			root.classList.add("is-dropping");
		}
	});
	root.addEventListener("dragleave", (/** @type {DragEvent} */ event) => {
		if (!root.contains(event.relatedTarget))
			root.classList.remove("is-dropping");
	});
	// Before CodeMirror, which would insert a dropped file as text.
	root.addEventListener("drop", (/** @type {DragEvent} */ event) => {
		root.classList.remove("is-dropping");
		const dropped = Array.from(event.dataTransfer?.files || []);
		if (!dropped.length)
			return;
		event.preventDefault();
		event.stopPropagation();
		attempt(() => addFiles(dropped));
	}, {capture: true});

	/** @param {string} [world] A world to start after the reload. */
	function remember(world) {
		/** @type {LuantiWorkshopState} */
		const value = {open: !root.hidden, mod, file, world: world || worldSelect.value, panel, run: world,
			editor: file && isTextFile(file) ? editor.snapshot() : undefined};
		try {
			sessionStorage.setItem(STATE_KEY, JSON.stringify(value));
		} catch (_) {
			// A very long undo history does not fit: keep everything else.
			delete value.editor;
			try {
				sessionStorage.setItem(STATE_KEY, JSON.stringify(value));
			} catch (__) {}
		}
	}
	function onPageHide() {
		attempt(flush);
		remember();
	}
	window.addEventListener("pagehide", onPageHide);
	document.addEventListener("visibilitychange", () => {
		if (document.hidden)
			attempt(flush);
	});

	/** @param {boolean} [open] */
	function toggle(open) {
		root.hidden = !(open ?? root.hidden);
		working = !root.hidden;
		followGame();
		if (root.hidden) {
			attempt(flush);
			return;
		}
		if (document.pointerLockElement)
			document.exitPointerLock();
		attempt(() => renderWorlds());
	}

	addChat(Module.luantiChatLog || []);
	showPanel(panel);
	await openMod(null);
	renderProblems();
	setStatus("");
	(Module.luantiLuaErrors || []).forEach(addProblem);

	return {
		toggle,
		async resume(saved, shared) {
			toggle(true);
			if (saved && saved.open) {
				showPanel(saved.panel);
				if (saved.mod && store.exists(saved.mod)) {
					await openMod(saved.mod, saved.file || undefined);
					editor.restore(saved.file || "", saved.editor);
				}
				await renderWorlds(saved.world);
				remember(); // The restart happens once: a later reload stays in the launcher.
				if (saved.run)
					await attempt(() => startWorld(/** @type {string} */ (saved.run)));
			}
			if (shared)
				await attempt(() => openShared(shared));
		},
	};
}
