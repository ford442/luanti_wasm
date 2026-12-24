// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

// Theater Tier B: the browser video overlay.
//
// Luanti cannot bind an MP4 to a node tile, and teaching IrrlichtMt to demux
// one would be a large detour. The web client does not have to: the page owns
// a real HTML <video>, so the engine asks for a clip by name and this file
// raises the element over the canvas.
//
// Contract with the engine (src/porting_emscripten.cpp):
//
//   Module.luantiTheater.show({clip, title, loop, muted}) -> boolean
//   Module.luantiTheater.hide()
//
// show() returns false when it cannot play — no overlay in this shell, no such
// clip, a decoder the browser refuses. A false return is a normal outcome, not
// an error: the theater falls back to its animated-tile screen, which needs no
// JavaScript at all.
//
// Clips live in media/ next to luanti.html and are fetched at runtime. They are
// deliberately NOT baked into an asset package — see client/web/media/README.md and
// the content budget in wasm_porting.md.

(function () {
	"use strict";

	var MEDIA_DIR = "media/";
	// Anything the engine sends has already been checked there, but this file
	// is also reachable from the page, so re-check rather than trust.
	var SAFE_CLIP = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

	/**
	 * The overlay's elements, made together by build().
	 * @typedef {Object} TheaterElements
	 * @property {HTMLDivElement} root
	 * @property {HTMLVideoElement} video
	 * @property {HTMLSpanElement} caption
	 * @property {HTMLButtonElement} sound
	 * @property {HTMLParagraphElement} message
	 */

	/** @type {{elements: TheaterElements | null, visible: boolean, relockOnHide: boolean}} */
	var state = {
		elements: null,
		visible: false,
		relockOnHide: false
	};

	/** @param {string} id */
	function byId(id) {
		return document.getElementById(id);
	}

	/** @returns {TheaterElements | null} */
	function build() {
		if (state.elements)
			return state.elements;
		var shell = byId("luanti-game-shell");
		if (!shell)
			return null;

		var root = document.createElement("div");
		root.id = "luanti-theater";
		root.className = "theater-overlay";
		root.hidden = true;

		var stage = document.createElement("div");
		stage.className = "theater-stage";

		var video = document.createElement("video");
		video.id = "luanti-theater-video";
		video.playsInline = true;
		video.setAttribute("playsinline", "");
		video.preload = "none";
		video.controls = false;
		stage.appendChild(video);

		var message = document.createElement("p");
		message.className = "theater-message";
		message.hidden = true;
		stage.appendChild(message);

		var bar = document.createElement("div");
		bar.className = "theater-bar";

		var caption = document.createElement("span");
		caption.className = "theater-caption";
		bar.appendChild(caption);

		var sound = document.createElement("button");
		sound.type = "button";
		sound.textContent = "Unmute";
		bar.appendChild(sound);

		var close = document.createElement("button");
		close.type = "button";
		close.textContent = "Close";
		bar.appendChild(close);

		root.appendChild(stage);
		root.appendChild(bar);
		shell.appendChild(root);

		sound.addEventListener("click", function () {
			video.muted = !video.muted;
			sound.textContent = video.muted ? "Unmute" : "Mute";
			if (!video.muted)
				play(video);
		});
		close.addEventListener("click", function () {
			hide();
		});
		// Escape is the same "put me back in the game" gesture the engine uses.
		root.addEventListener("keydown", function (event) {
			if (event.key === "Escape") {
				event.preventDefault();
				hide();
			}
		});
		video.addEventListener("error", function () {
			showMessage("That clip could not be played in this browser. " +
				"The in-world screen is still running.");
		});

		state.elements = {root: root, video: video, caption: caption, sound: sound, message: message};
		return state.elements;
	}

	/** @param {string} text */
	function showMessage(text) {
		var ui = state.elements;
		if (!ui)
			return;
		ui.message.textContent = text;
		ui.message.hidden = false;
		ui.video.hidden = true;
	}

	/** @param {HTMLVideoElement} video */
	function play(video) {
		var promise = video.play();
		if (promise && typeof promise.catch === "function") {
			promise.catch(function () {
				// Autoplay policy, or a decode failure. Either way the visitor
				// still has the animated screen behind the overlay.
				showMessage("Press Unmute to start the clip.");
			});
		}
	}

	/** @param {Partial<Parameters<LuantiTheater["show"]>[0]>} [options] */
	function show(options) {
		options = options || {};
		var clip = String(options.clip || "");
		if (!SAFE_CLIP.test(clip) || clip.indexOf("..") !== -1)
			return false;
		var ui = build();
		if (!ui)
			return false;

		ui.message.hidden = true;
		ui.video.hidden = false;
		ui.video.loop = options.loop !== false;
		// Start muted whatever the caller asked for: a browser will refuse to
		// autoplay audible media without a user gesture, and refusing is worse
		// than starting silent with an Unmute button.
		ui.video.muted = true;
		ui.sound.textContent = "Unmute";
		ui.caption.textContent = options.title || "Now playing";

		var src = MEDIA_DIR + clip;
		if (ui.video.getAttribute("src") !== src) {
			ui.video.setAttribute("src", src);
			ui.video.load();
		}

		ui.root.hidden = false;
		state.visible = true;
		// The engine keeps pointer lock while the visitor plays. Release it so
		// the overlay's own controls are clickable, and remember to hand it
		// back on the way out.
		state.relockOnHide = document.pointerLockElement === Module.canvas;
		if (state.relockOnHide && document.exitPointerLock)
			document.exitPointerLock();
		ui.root.tabIndex = -1;
		ui.root.focus();
		play(ui.video);
		return true;
	}

	function hide() {
		var ui = state.elements;
		if (!ui || !state.visible)
			return;
		state.visible = false;
		ui.root.hidden = true;
		try {
			ui.video.pause();
		} catch (error) {
			// A video that never loaded cannot be paused; nothing to undo.
		}
		if (state.relockOnHide && Module.canvas && Module.canvas.requestPointerLock)
			Module.canvas.requestPointerLock();
		state.relockOnHide = false;
		if (Module.canvas && Module.canvas.focus)
			Module.canvas.focus();
	}

	if (typeof Module === "undefined")
		window.Module = /** @type {LuantiModule} */ ({});
	Module["luantiTheater"] = {
		"show": show,
		"hide": hide,
		"isVisible": function () {
			return state.visible;
		}
	};
})();
