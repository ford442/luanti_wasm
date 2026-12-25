// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

// @ts-check

// The door to the mod workshop (client/web/workshop/). The workshop and its
// code editor are only downloaded once one of these happens: a Workshop button is
// pressed, the address has ?mod=, or this tab reloaded with the workshop open
// (which is how the workshop restarts a world).
//
// Loads after launcher-library.js and before launcher-start.js.

(function() {
	"use strict";

	var found = window.luantiShell;
	if (!found)
		throw new Error("launcher-workshop.js must load after launcher.js");
	var shell = found;
	var ui = shell.ui;
	/** @type {Promise<LuantiWorkshop> | null} */
	var loading = null;

	/** @param {(workshop: LuantiWorkshop) => unknown} then */
	function withWorkshop(then) {
		if (!loading)
			loading = import("./workshop/workshop.js").then(function(module) { return module.start(shell); });
		loading.then(then).catch(function(error) {
			loading = null;
			shell.showError("Could not open the mod workshop: " + String(error && error.message || error));
		});
	}

	/** @type {LuantiWorkshopState | null} */
	var saved = null;
	try {
		saved = JSON.parse(sessionStorage.getItem("luanti.workshop") || "null");
	} catch (_) {}

	// A shared mod waits for the player, and a restart has its own world.
	var shared = shell.query.get("world") ? null : shell.query.get("mod");
	shell.holdAutostart = !!shared || !!(saved && saved.run);
	if (shared || saved && saved.open)
		withWorkshop(function(workshop) { return workshop.resume(saved, shared); });

	ui.workshopButton.addEventListener("click", function() {
		withWorkshop(function(workshop) { workshop.toggle(true); });
	});
	ui.workshopGameButton.addEventListener("click", function() {
		withWorkshop(function(workshop) { workshop.toggle(); });
	});
	shell.on("playing", function() {
		ui.workshopGameButton.hidden = !shell.state.currentSession || shell.state.currentSession.mode !== "local";
	});
})();
