// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

// @ts-check

// The "Get more games" panel and a world's "Mods…" dialog. library.js does the
// work; this file only shows it and asks. Nothing is downloaded, installed or
// turned on without a click, and everything ContentDB says is shown as text.

import {createContentLibrary} from "./library.js";

/** @typedef {import("./library.js").PackageDetails} PackageDetails */
/** @typedef {import("./library.js").InstallPlan} InstallPlan */

const CONTENTDB = "https://content.luanti.org/";

/** @param {string} id */
function warningText(id) {
	return id.replace(/[-_]/g, " ");
}

/** @param {any} error */
function messageOf(error) {
	return String(error && error.message || error);
}

/** @template T @param {T | null | undefined} part @returns {T} */
function present(part) {
	if (!part)
		throw new Error("the launcher is not complete");
	return part;
}

/** @param {LuantiLauncherShell} shell */
export async function start(shell) {
	const launcher = present(shell.library);
	const content = present(shell.content);
	const connect = present(shell.connect);
	const worlds = present(Module["luantiWorlds"]);
	const {make, sizeText} = launcher;
	const ui = shell.ui;

	const style = make("link", {rel: "stylesheet", href: new URL("content.css", import.meta.url).href});
	await new Promise((resolve) => {
		style.onload = style.onerror = resolve;
		document.head.append(style);
	});

	const library = createContentLibrary({
		worlds, content,
		api: shell.config.contentdbUrl || CONTENTDB,
		engine: String(Module["luantiBuild"] && Module["luantiBuild"]["version"] || ""),
		// A deployment can name a relay of its own; else its proxy may be one.
		relay: () => shell.config.contentRelay || connect.proxyUrl().replace(/^ws/, "http"),
		fetch: (...args) => fetch(...args),
	});

	/** @type {"game" | "mod" | "installed"} */
	let tab = "game";
	let ticket = 0;
	let canInstall = false;
	/** @type {PackageDetails[] | null} */
	let newer = null;

	const tabs = /** @type {const} */ ([["game", "Games"], ["mod", "Mods"], ["installed", "Installed"]])
		.map(([id, label]) => {
			const button = make("button", {type: "button", className: "tab", role: "tab", id: "luanti-content-tab-" + id}, label);
			button.addEventListener("click", () => {
				tab = id;
				refresh();
			});
			return {id, button};
		});
	const searchField = make("input", {id: "luanti-content-search", type: "search", maxlength: "80",
		placeholder: "Search ContentDB", "aria-label": "Search ContentDB", autocomplete: "off", spellcheck: "false"});
	const notice = make("p", {id: "luanti-content-notice", className: "content-notice form-error", role: "status", hidden: true});
	const status = make("p", {id: "luanti-content-status", className: "content-notice inline-status", role: "status",
		"aria-live": "polite", hidden: true});
	const list = make("div", {id: "luanti-content-list", className: "content-list", tabindex: "-1"});
	const close = make("button", {type: "button", id: "luanti-content-close", className: "text-button"}, "Close");
	const panel = make("dialog", {id: "luanti-content", className: "dialog content-panel", "aria-labelledby": "luanti-content-title"}, [
		make("div", {className: "content-head"}, [make("h2", {id: "luanti-content-title"}, "Get more games"), close]),
		make("div", {className: "content-bar"}, [
			make("div", {className: "tabs", role: "tablist"}, tabs.map((entry) => entry.button)), searchField]),
		notice, status, list,
		make("p", {className: "content-foot field-note"}, ["Games and mods come from ",
			outside(CONTENTDB, "ContentDB"), ", made by its community. They run in Luanti's sandbox."]),
	]);
	document.body.append(panel);
	close.addEventListener("click", () => panel.close());

	/** @param {string} href @param {string} text */
	function outside(href, text) {
		return make("a", {href, target: "_blank", rel: "noopener noreferrer"}, text);
	}

	/** @param {string} text @param {string} [state] */
	function say(text, state) {
		status.textContent = text;
		status.hidden = !text;
		status.dataset.state = state || "";
	}

	let typing = 0;
	searchField.addEventListener("input", () => {
		clearTimeout(typing);
		typing = window.setTimeout(refresh, 350);
	});
	searchField.addEventListener("keydown", (/** @type {KeyboardEvent} */ event) => {
		if (event.key !== "Enter")
			return;
		event.preventDefault();
		clearTimeout(typing);
		refresh();
	});

	/**
	 * @param {{title: string, author: string, note: string, text: string}} entry
	 * @param {any[]} actions
	 */
	function row(entry, actions) {
		return make("div", {className: "content-entry"}, [
			make("div", {}, [make("strong", {}, entry.title), make("small", {}, "by " + entry.author +
				(entry.note ? " · " + entry.note : "")), make("p", {}, entry.text)]),
			make("div", {className: "content-actions"}, actions),
		]);
	}

	/** @param {string} label @param {string} id @param {() => unknown} act @param {string} [className] */
	function action(label, id, act, className) {
		const button = make("button", {type: "button", className: className || "secondary-button", "data-package": id}, label);
		button.addEventListener("click", act);
		return button;
	}

	/** Redraws the open tab. A slower answer to an older question is dropped. */
	async function refresh() {
		const mine = ++ticket;
		for (const entry of tabs) {
			entry.button.classList.toggle("is-active", entry.id === tab);
			entry.button.setAttribute("aria-selected", String(entry.id === tab));
		}
		searchField.disabled = tab === "installed";
		list.setAttribute("aria-busy", "true");
		let rows;
		try {
			rows = tab === "installed" ? await installedRows() : await searchRows(tab);
		} catch (error) {
			rows = [make("p", {className: "form-error"}, messageOf(error))];
		}
		if (mine !== ticket)
			return;
		list.setAttribute("aria-busy", "false");
		list.replaceChildren(...rows);
	}

	/** @param {"game" | "mod"} type */
	async function searchRows(type) {
		const [found, installed] = await Promise.all([library.search(type, searchField.value.trim()), library.installed()]);
		const here = new Set(installed.map((entry) => entry.id));
		if (!found.length)
			return [make("p", {}, "Nothing found.")];
		return found.map((entry) => row({title: entry.title, author: entry.author,
			note: here.has(entry.id) ? "installed" : "", text: entry.summary},
		[action("Details", entry.id, () => offer(entry.id, entry.title, type))]));
	}

	async function installedRows() {
		const installed = await library.installed();
		installed.sort((a, b) => Number(!a.gameId) - Number(!b.gameId) || a.title.localeCompare(b.title));
		if (!installed.length)
			return [make("p", {}, "Nothing is installed yet. The games that came with this site are always there.")];
		const check = action("Check for updates", "", async () => {
			check.disabled = true;
			say("Checking for updates…");
			try {
				newer = await library.updates();
				say(newer.length ? "" : "Everything is up to date.", "ready");
			} catch (error) {
				say(messageOf(error));
			}
			refresh();
		});
		return [make("div", {className: "content-entry"}, [make("p", {}, sizeText(installed.reduce((sum, entry) =>
			sum + entry.size, 0)) + " stored in this browser"), check])]
			.concat(installed.map((entry) => {
				const actions = [action("Remove", entry.id, () => removePackage(entry), "secondary-button is-remove")];
				const update = newer && newer.find((info) => info.id === entry.id);
				if (update)
					actions.unshift(action("Update", entry.id, () => offer(entry.id, entry.title, entry.gameId ? "game" : "mod"),
						"primary-button"));
				return row({title: entry.title, author: entry.author, note: (entry.gameId ? "game" : "mod") + " · " +
					sizeText(entry.size), text: entry.license + (entry.insecure ? " · Parts may not work: it can ask to leave Luanti's sandbox, which this page never allows." : "")},
				actions);
			}));
	}

	/** @param {InstallPlan} plan */
	function planDetails(plan) {
		const [main, ...needed] = plan.packages;
		const rows = [
			["By", main.author],
			["Licence", main.license || "Not stated"],
			["Content warnings", main.warnings.map(warningText).join(", ") || "None"],
			["Download", sizeText(plan.packages.reduce((sum, info) => sum + info.size, 0))],
			["Also installs", needed.map((info) => info.title + " by " + info.author + " (" + [sizeText(info.size),
				info.license || "licence not stated"].concat(info.warnings.map(warningText)).join(", ") + ")").join("; ") ||
				"Nothing else"],
		];
		if (main.type === "mod")
			rows.push(["Made for", main.anyGame ? "Any game" : main.games.slice(0, 8).join(", ") || "Not stated"]);
		const table = make("dl");
		for (const [term, value] of rows)
			table.append(make("dt", {}, term), make("dd", {}, value));
		return [make("p", {}, main.summary), table, make("p", {}, outside(main.page, "More on ContentDB"))];
	}

	/**
	 * Shows what a package is and what it needs, and installs it on confirm.
	 * @param {string} id @param {string} title @param {"game" | "mod"} type
	 */
	async function offer(id, title, type) {
		say("");
		const box = make("div", {id: "luanti-content-details"});
		const game = make("select", {id: "luanti-content-for"});
		for (const option of ui.game.options)
			game.append(make("option", {value: option.value}, option.textContent || ""));
		game.value = ui.game.value;
		const current = await library.installed();
		const known = current.find((entry) => entry.id === id);

		/** @type {Promise<InstallPlan>} */
		let planned;
		const ask = () => {
			box.replaceChildren(make("p", {}, "Asking ContentDB…"));
			const plan = planned = library.plan(id, game.value);
			plan.then((found) => {
				if (plan !== planned)
					return;
				box.replaceChildren(...planDetails(found));
				if (known && known.release === found.packages[0].release)
					box.append(make("p", {}, "This release is installed."));
			}, (error) => {
				if (plan === planned)
					box.replaceChildren(make("p", {className: "form-error"}, messageOf(error)));
			});
		};
		game.addEventListener("change", ask);
		ask();
		const staged = await launcher.dialog({
			title: title,
			body: (type === "mod" ? launcher.field("Check what it needs for", game) : []).concat(box),
			confirm: canInstall ? known ? "Install again" : "Install" : null,
			cancel: canInstall ? "Cancel" : "Close",
			accept: async () => {
				const plan = await planned;
				const checked = await library.stage(plan, (done, total) => {
					ui.dialogConfirm.textContent = "Downloading… " + (total ? Math.min(100, Math.floor(done / total * 100)) : 0) + "%";
				}).catch((error) => {
					ui.dialogConfirm.textContent = "Try again";
					throw error;
				});
				if (!checked.warnings.length)
					await library.commit(checked);
				return checked;
			},
		});
		if (!staged)
			return;
		if (staged.warnings.length && !await launcher.dialog({
			title: "Install " + title + " anyway?",
			body: staged.warnings.map((/** @type {string} */ text) => make("p", {}, text)),
			confirm: "Install anyway",
			accept: () => library.commit(staged),
		})) {
			say(title + " was not installed.");
			return;
		}
		newer = newer && newer.filter((info) => info.id !== id);
		await content.refreshGames();
		await launcher.refresh();
		say(type === "game" ? "Installed " + title + ". Choose it under Game to play." :
			"Installed " + title + ". Turn it on for a world: ••• beside the world, then Mods…", "ready");
		refresh();
	}

	/** @param {LuantiContentPackage} entry */
	async function removePackage(entry) {
		say("");
		let used;
		try {
			used = await library.usedBy(entry.id);
		} catch (error) {
			say(messageOf(error));
			return;
		}
		const body = [];
		if (entry.gameId && used.length)
			body.push(make("p", {}, "Its worlds stay in this browser, but can only be played after you install the game again: " +
				used.map((item) => item.world).join(", ") + "."));
		else if (used.length)
			body.push(make("p", {}, "It is turned off in the worlds that use it. Blocks and items it added there become unknown."),
				make("ul", {}, used.map((item) => make("li", {}, item.world +
					(item.also.length ? " (also turns off " + item.also.join(", ") + ", which needs it)" : "")))));
		else
			body.push(make("p", {}, "No world uses it."));
		const done = await launcher.dialog({title: "Remove " + entry.title + "?", body, confirm: "Remove", danger: true,
			accept: () => library.remove(entry.id).then(() => true)});
		if (!done)
			return;
		await content.refreshGames();
		await launcher.refresh();
		say("Removed " + entry.title + ".", "ready");
		refresh();
	}

	async function showRelay() {
		const relay = await library.relayStatus();
		canInstall = relay.ok;
		notice.textContent = relay.message;
		notice.hidden = relay.ok;
	}

	return {
		browse() {
			say("");
			panel.showModal();
			searchField.focus();
			showRelay();
			refresh();
		},

		/** @param {string} world */
		async worldMods(world) {
			let state;
			try {
				state = await library.worldState(world);
			} catch (error) {
				shell.showError("Could not read the mods of " + world + ": " + messageOf(error));
				return;
			}
			const {installed} = state;
			const error = make("p", {className: "form-error", hidden: true});
			const chosen = new Set(state.enabled);
			/** @type {Map<string, HTMLInputElement>} */
			const boxes = new Map();
			const show = () => boxes.forEach((box, id) => { box.checked = chosen.has(id); });
			const rows = installed.map((entry, i) => {
				const box = make("input", {type: "checkbox", id: "luanti-world-mod-" + i, "data-package": entry.id});
				boxes.set(entry.id, box);
				box.addEventListener("change", () => {
					error.hidden = true;
					if (!box.checked) {
						// Whatever cannot do without it goes, too.
						chosen.delete(entry.id);
						for (let grew = true; grew;) {
							grew = false;
							const without = {...state, installed: installed.filter((other) => chosen.has(other.id))};
							for (const lost of library.resolve(without, [...chosen]).missing)
								grew = chosen.delete(lost.id) || grew;
						}
					} else {
						const result = library.resolve(state, [...chosen, entry.id]);
						const lacking = result.missing.find((item) => item.id === entry.id);
						if (lacking) {
							error.textContent = entry.title + " needs the mod “" + lacking.needs +
								"”, which this world's game does not have.";
							error.hidden = false;
						} else {
							result.ids.forEach((id) => chosen.add(id));
						}
					}
					show();
				});
				return make("label", {className: "check-row", for: box.id}, [box, make("span", {}, entry.title + " by " + entry.author +
					(entry.mods.length > 1 ? " (" + entry.mods.length + " mods)" : ""))]);
			});
			show();
			const more = make("button", {type: "button", className: "text-button"}, "Get more mods");
			const saved = launcher.dialog({
				title: "Mods in " + world,
				body: (rows.length ? [make("p", {}, "Mods that a chosen one needs are chosen with it."), ...rows] :
					[make("p", {}, "No mods are installed yet.")]).concat(error, more),
				confirm: rows.length ? "Save" : null,
				cancel: rows.length ? "Cancel" : "Close",
				accept: () => library.setWorldMods(world, [...chosen]),
			});
			more.addEventListener("click", () => {
				ui.dialogCancel.click();
				tab = "mod";
				this.browse();
			});
			if (await saved)
				await launcher.refresh();
		},
	};
}
