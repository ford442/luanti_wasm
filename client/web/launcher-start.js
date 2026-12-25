// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

// @ts-check

// The launch form: fills it from the query string and local storage,
// validates it into a session, downloads the chosen game's asset package, and
// calls the engine's `main` once (`Module.callMain`). It is the last launcher
// script because it is the one that needs the others: the proxy
// (launcher-connect.js), the selected world (launcher-library.js), and the
// audio unlock, canvas size and pointer probe (launcher-input.js).

(function() {
	"use strict";

	var found = window.luantiShell;
	if (!found)
		throw new Error("launcher-start.js must load after launcher.js");
	if (!found.connect || !found.library || !found.input)
		throw new Error("launcher-start.js must load after launcher-connect.js, launcher-library.js and launcher-input.js");
	// Typed without undefined, so that the functions below need no check.
	var shell = found;
	var connect = found.connect;
	var library = found.library;
	var input = found.input;
	var ui = shell.ui;
	var state = shell.state;
	var query = shell.query;

	/**
	 * @param {string} name
	 * @param {string} fallback
	 */
	function valueFromQuery(name, fallback) {
		var value = query.get(name);
		return value === null ? fallback : value;
	}

	ui.address.value = valueFromQuery("address", "");
	ui.port.value = valueFromQuery("port", "30000");
	ui.name.value = valueFromQuery("name", shell.safeStorageGet("luanti.playerName"));
	ui.game.value = valueFromQuery("game", "luanti_web");
	ui.language.value = valueFromQuery("language", shell.safeStorageGet("luanti.language"));
	var queryView = query.get("view") || "";
	if (["60", "100", "160"].indexOf(queryView) !== -1)
		ui.quality.value = queryView;
	else if (["60", "100", "160"].indexOf(shell.safeStorageGet("luanti.viewDistance")) !== -1)
		ui.quality.value = shell.safeStorageGet("luanti.viewDistance");
	// Whether the player (or the page address, or an earlier visit) picked the
	// view distance; only an unchosen one is lowered for a software renderer.
	var viewChosen = ["60", "100", "160"].indexOf(queryView) !== -1 ||
		["60", "100", "160"].indexOf(shell.safeStorageGet("luanti.viewDistance")) !== -1;
	ui.quality.addEventListener("change", function() {
		viewChosen = true;
		showGraphicsNotices();
	});

	// "Play with a friend" (util/wasm/proxy/README.md, "Rooms"). The host runs
	// its library world with the engine's own server and opens a room on the
	// proxy; a guest's engine joins ROOM_ADDRESS, which the proxy never dials:
	// it only stamps the host's replies with it.
	var ROOM_ADDRESS = "10.77.0.1";
	var roomQuery = String(query.get("room") || "").trim().toLowerCase();
	var guestRoom = /^[0-9a-f]{32}$/.test(roomQuery) ? roomQuery : "";
	var hostRequested = false;
	if (roomQuery && !guestRoom)
		shell.showError("That room link is not valid. Ask your friend for a new one.");
	if (guestRoom) {
		ui.address.value = ROOM_ADDRESS;
		ui.port.value = "30000";
		ui.address.readOnly = true;
		ui.port.readOnly = true;
		var invite = document.createElement("p");
		invite.className = "luanti-room-invite";
		var worldName = String(query.get("roomworld") || "").slice(0, 64);
		invite.textContent = "A friend invited you to " +
			(worldName ? "\u201c" + worldName + "\u201d" : "their world") +
			" (game: " + String(query.get("game") || "unknown").slice(0, 64) + "). " +
			"Choose a player name, then press Join server.";
		ui.form.insertBefore(invite, ui.form.firstChild);
	}

	/** @type {HTMLElement|null} */
	var roomPanel = null;
	/** @type {HTMLInputElement|null} */
	var roomLink = null;
	/** @type {HTMLElement|null} */
	var roomText = null;

	function ensureRoomPanel() {
		if (roomPanel)
			return;
		roomPanel = document.createElement("div");
		roomPanel.className = "luanti-room";
		roomPanel.setAttribute("role", "status");
		roomText = document.createElement("span");
		roomLink = document.createElement("input");
		roomLink.type = "text";
		roomLink.readOnly = true;
		roomLink.setAttribute("aria-label", "Link for your friend");
		var copy = document.createElement("button");
		copy.type = "button";
		copy.textContent = "Copy link";
		copy.addEventListener("click", function() {
			if (!roomLink)
				return;
			roomLink.select();
			if (navigator.clipboard)
				navigator.clipboard.writeText(roomLink.value).catch(function() {});
		});
		roomPanel.append(roomText, roomLink, copy);
		roomPanel.hidden = true;
		document.body.appendChild(roomPanel);
	}

	/** network.js is part of luanti.js, so it is there once a join can start. */
	function requireNetwork() {
		var network = Module["luantiNetwork"];
		if (!network)
			throw new Error("The proxy transport is not available.");
		return network;
	}

	/**
	 * The link a guest opens: the room id, never the host token, plus what
	 * the guest needs to see before confirming (world, game) and the proxy.
	 * @param {string} id
	 * @param {LuantiSession} session
	 */
	function guestLink(id, session) {
		var link = new URL(location.pathname, location.href);
		link.searchParams.set("room", id);
		link.searchParams.set("roomworld", session.world || session.game);
		link.searchParams.set("game", session.game);
		var proxy = requireNetwork()["getState"]()["url"];
		if (proxy)
			link.searchParams.set("proxy", proxy);
		return link.href;
	}

	window.addEventListener("luanti:room", function(event) {
		/** @type {LuantiNetworkRoom|null} */
		var room = /** @type {CustomEvent} */ (event).detail;
		if (!room) {
			if (roomPanel)
				roomPanel.hidden = true;
			return;
		}
		ensureRoomPanel();
		var panel = /** @type {HTMLElement} */ (roomPanel);
		var text = /** @type {HTMLElement} */ (roomText);
		var link = /** @type {HTMLInputElement} */ (roomLink);
		link.hidden = room.role !== "host";
		/** @type {HTMLElement} */ (link.nextElementSibling).hidden = room.role !== "host";
		panel.classList.toggle("is-error", room.state === "error" || room.state === "closed");
		if (room.role === "host") {
			panel.hidden = false;
			if (room.state === "open")
				text.textContent = "Room open \u00b7 " + room.guests + (room.guests === 1 ? " guest" : " guests");
			else if (room.state === "error")
				text.textContent = (room.error || "Lost the room.") + " Reopening\u2026";
			else if (room.state === "closed")
				text.textContent = room.error || "The room is closed.";
			else
				text.textContent = "Opening room\u2026";
		} else {
			// A guest needs the panel only when something went wrong: the
			// engine shows its own connect progress.
			panel.hidden = room.state !== "error" && room.state !== "closed";
			text.textContent = room.error || "";
		}
	});

	/** @param {string} world */
	shell.playWithFriend = function(world) {
		if (state.started || state.launchInFlight || !world)
			return;
		hostRequested = true;
		if (state.activeMode === "remote")
			ui.localTab.click();
		ui.form.requestSubmit();
	};

	function reducedRange() {
		var memory = Module["luantiStartup"] && Module["luantiStartup"]["memory"];
		if (!memory || !memory["reduced"] || !memory["maximum"])
			return 0;
		return memory["maximum"] <= 512 * 1048576 ? 20 : 40;
	}

	// The browser handed out a CPU rasterizer (SwiftShader, llvmpipe, WARP: see
	// webgl_info.js), which is far slower than any GPU at the same settings. Until
	// the player picks a view distance, start at the lowest one; the engine also
	// starts the render scale at 2 (perf.js). Choosing a distance wins.
	var softwareDefaultApplied = false;
	function applySoftwareDefault() {
		var probe = Module["luantiWebGLProbe"];
		if (softwareDefaultApplied || viewChosen || !probe || !probe["softwareRenderer"])
			return;
		softwareDefaultApplied = true;
		ui.quality.value = "60";
		showGraphicsNotices();
	}

	/**
	 * @param {string} id
	 * @param {string} text  empty hides the notice
	 */
	function showNotice(id, text) {
		var notice = document.getElementById(id);
		if (!notice)
			throw new Error("The page has no #" + id + " element.");
		notice.hidden = !text;
		notice.textContent = text;
	}

	// Two reasons for lighter graphics, each with its own element: both can hold
	// at once, and neither explanation replaces the other.
	function showGraphicsNotices() {
		var range = reducedRange();
		showNotice("luanti-memory-graphics",
			range ? "Graphics reduced to fit this device (view distance " + range + ")." : "");
		var software = softwareDefaultApplied && !viewChosen && ui.quality.value === "60";
		// A memory limit caps the distance below 60; its notice gives that number.
		showNotice("luanti-software-graphics", !software ? "" :
			range ? "This browser is drawing in software, which is slow." :
				"This browser is drawing in software, which is slow, so the view distance starts at 60. " +
					"Choose a larger one if the game runs well.");
	}
	window.addEventListener("luanti:memory-ready", showGraphicsNotices);
	window.addEventListener("luanti:webgl-probed", applySoftwareDefault);
	showGraphicsNotices();
	applySoftwareDefault();

	/** @returns {LuantiSession} */
	function validatedSession() {
		var remote = state.activeMode === "remote";
		var name = ui.name.value.trim();
		if (name && !/^[A-Za-z0-9_-]{1,19}$/.test(name))
			throw new Error("Player names may contain up to 19 letters, numbers, dashes, or underscores.");
		if (remote && !name)
			throw new Error("Choose a player name before joining a server.");
		if (!remote && hostRequested && !name)
			throw new Error("Choose a player name before playing with a friend.");

		var port = Number(ui.port.value);
		var address = ui.address.value.trim();
		if (remote && !/^[A-Za-z0-9.-]+$/.test(address))
			throw new Error("Enter a hostname or IPv4 address without a URL scheme or path.");
		if (remote && (!Number.isInteger(port) || port < 1 || port > 65535))
			throw new Error("The server port must be between 1 and 65535.");

		return {
			mode: remote ? "remote" : "local",
			address: address,
			port: port,
			name: name,
			game: ui.game.value || "luanti_web",
			world: remote ? null : library.selectedWorld(),
			view: ui.quality.value,
			language: ui.language.value,
			host: !remote && hostRequested,
			room: remote && guestRoom ? guestRoom : undefined
		};
	}

	/** @param {LuantiSession} session */
	function argumentsForSession(session) {
		var range = reducedRange();
		var view = range ? String(Math.min(Number(session.view), range)) : session.view;
		var args = ["--go", "--viewing-range", view];
		if (session.language)
			args.push("--language", session.language);
		if (session.mode === "remote")
			args.push("--address", session.address, "--port", String(session.port), "--name", session.name);
		else
			args.push("--gameid", session.game,
				"--world", "/home/web_user/.luanti/worlds/" + session.world);
		// A name turns the singleplayer start into host-and-join: the engine's
		// server accepts other players (singleplayer refuses a second client).
		if (session.mode === "local" && session.host)
			args.push("--name", session.name);
		return args;
	}

	/** @param {any} error */
	function abortLaunch(error) {
		hostRequested = false;
		if (Module["luantiNetwork"] && Module["luantiNetwork"]["getRoom"]())
			Module["luantiNetwork"]["leaveRoom"]();
		state.started = false;
		state.launchInFlight = false;
		ui.play.disabled = !(state.runtimeReady && state.coreReady);
		ui.launcher.hidden = false;
		ui.gameShell.hidden = true;
		shell.showError(String(error && error.message || error));
		// prepareWorld may have created the world before the launch failed.
		library.refresh();
	}

	/** @param {number} bytes */
	function megabytes(bytes) {
		return (bytes / 1048576).toFixed(1);
	}

	/**
	 * @param {string} label
	 * @param {number} loaded
	 * @param {number} total
	 */
	function reportDownload(label, loaded, total) {
		var percent = total > 0 ? loaded / total * 100 : null;
		shell.reportStatus("Downloading " + label + " (" + megabytes(loaded) + " / " + megabytes(total) + " MB)",
			percent, "assets");
	}

	/** @param {LuantiSession} session */
	function begin(session) {
		try {
			state.currentSession = session;
			shell.safeStorageSet("luanti.playerName", session.name);
			shell.safeStorageSet("luanti.language", session.language);
			shell.safeStorageSet("luanti.viewDistance", session.view);
			ui.play.disabled = true;
			ui.launcher.hidden = true;
			ui.gameShell.hidden = false;
			state.launchInFlight = true;
			state.backgroundStarted = false;
			var launchArgs = session.mode === "local" ? undefined : argumentsForSession(session);
			var label = ui.game.selectedOptions && ui.game.selectedOptions[0] ?
				ui.game.selectedOptions[0].textContent : session.game;
			// A local world needs its game's files in the filesystem; a
			// remote server brings its own content.
			var gameReady = session.mode === "local" ?
				library.prepareWorld(session).then(function() {
					launchArgs = argumentsForSession(session);
					shell.reportStatus("Downloading " + label + "…", 0, "assets");
					var packages = Module["luantiPackages"];
					if (!packages)
						throw new Error("the asset loader is not available");
					return packages["loadGame"](session.game, function(loaded, total) {
						reportDownload(label, loaded, total);
					});
				}) :
				Promise.resolve();
			gameReady.then(function() {
				shell.reportStatus("Starting Luanti…", 4, "engine");
				requestAnimationFrame(function() {
					input.syncCanvasBackingStore();
					requestAnimationFrame(function() {
						input.syncCanvasBackingStore();
						try {
							if (typeof Module["callMain"] !== "function")
								throw new Error("The engine is still preparing. Try again in a moment.");
							state.started = true;
							Module["luantiInput"] = input.probe();
							Module["callMain"](launchArgs);
						} catch (error) {
							abortLaunch(error);
						}
					});
				});
			}, function(error) {
				if (error && error.name === "LuantiWorldError") {
					abortLaunch(error);
					return;
				}
				abortLaunch(new Error("Could not download " + label + " (" +
					String(error && error.message || error) +
					"). Check your connection and try again."));
			});
		} catch (error) {
			abortLaunch(error);
		}
	}

	ui.form.addEventListener("submit", function(event) {
		event.preventDefault();
		if (state.started || state.launchInFlight)
			return;
		input.unlockAudio();
		/** @type {LuantiSession} */
		var session;
		try {
			if (!state.runtimeReady || typeof Module["callMain"] !== "function")
				throw new Error("The engine is still preparing. Try again in a moment.");
			// With no proxy the server fields are disabled and empty, so the missing
			// proxy is the reason to give, not the missing address.
			var blocked = state.activeMode === "remote" || hostRequested ? connect.blocker() : "";
			if (blocked)
				throw new Error(blocked);
			session = validatedSession();
			connect.validateProxy(session.mode === "remote" || !!session.host);
		} catch (error) {
			abortLaunch(error);
			return;
		}
		if (session.mode !== "remote" && !session.host) {
			begin(session);
			return;
		}
		// A remote join first checks that the proxy will take the page. The
		// launcher stays on screen meanwhile; a failure ends here with the
		// proxy's own reason (see launcher-connect.js, preflight).
		shell.showError("");
		state.launchInFlight = true;
		ui.play.disabled = true;
		ui.playLabel.textContent = "Checking proxy…";
		connect.preflight().then(function() {
			if (session.host) {
				// Opened now, before the engine exists: the room link is made
				// when the engine's server binds its port (socket.cpp).
				var id = requireNetwork()["hostRoom"]();
				ensureRoomPanel();
				/** @type {HTMLInputElement} */ (roomLink).value = guestLink(id, session);
			} else if (session.room) {
				requireNetwork()["joinRoom"](session.room);
			}
			begin(session);
		}, function(/** @type {any} */ error) {
			ui.playLabel.textContent = session.mode === "remote" ? "Join server" : "Start world";
			abortLaunch(error);
		});
	});
})();
