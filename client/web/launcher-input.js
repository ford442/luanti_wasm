// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

// @ts-check

// Touch and input chrome of the launcher page: the pointer-lock resume panel,
// the user-gesture audio unlock (the engine's OpenAL contexts start
// suspended), the canvas backing-store size before the engine owns it, and
// the one-off pointer probe the engine reads before `callMain`. The engine
// itself handles the keys, mouse and touch events on the canvas.
//
// Loads after launcher.js; launcher-start.js uses `luantiShell.input`.

(function() {
	"use strict";

	var shell = window.luantiShell;
	if (!shell)
		throw new Error("launcher-input.js must load after launcher.js");
	var ui = shell.ui;
	var state = shell.state;
	var hadPointerLock = false;
	// A finger is the primary pointer: the engine's touch HUD turns the view,
	// so the page never asks for pointer lock (and never shows the resume
	// panel that would sit on top of the HUD).
	var coarsePointer = false;
	try {
		coarsePointer = !!(window.matchMedia && window.matchMedia("(pointer: coarse)").matches);
	} catch (_) {}
	var textFieldOpen = false;

	function syncCanvasBackingStore() {
		var canvas = Module.canvas;
		if (!canvas)
			return;
		// After the engine owns the WebGL context, only CIrrDeviceSDL may
		// change canvas.width/height. Direct assignment here would desync the
		// OFFSCREEN_FRAMEBUFFER backing store from the CSS box.
		if (state.started)
			return;
		var rect = canvas.getBoundingClientRect();
		var width = Math.max(1, Math.round(rect.width));
		var height = Math.max(1, Math.round(rect.height));
		if (canvas.width !== width || canvas.height !== height) {
			canvas.width = width;
			canvas.height = height;
		}
	}

	function unlockAudio() {
		// audio_unlock.js (a --pre-js) owns the OpenAL contexts and logs them.
		if (typeof Module !== "undefined" && typeof Module["luantiResumeAudio"] === "function") {
			try {
				Module["luantiResumeAudio"]("launcher");
			} catch (_) {}
		}
		try {
			if (typeof window.AudioContext !== "undefined" || typeof window.webkitAudioContext !== "undefined") {
				if (window.AL && window.AL.contexts) {
					for (var ctxId in window.AL.contexts) {
						var ctx = window.AL.contexts[ctxId];
						if (ctx && ctx.audioCtx && ctx.audioCtx.state === "suspended") {
							ctx.audioCtx.resume().catch(function() {});
						}
					}
				}
				if (typeof Module !== "undefined" && Module["SDL2"] && Module["SDL2"].audioContext && Module["SDL2"].audioContext.state === "suspended") {
					Module["SDL2"].audioContext.resume().catch(function() {});
				}
			}
		} catch (_) {}
	}

	// Tell the engine what kind of pointer the page has; read once from C++
	// (porting::emscripten_input_probe) to choose touch defaults.
	function probeInput() {
		return {
			maxTouchPoints: Math.max(0, navigator.maxTouchPoints | 0),
			coarsePointer: coarsePointer
		};
	}

	// Text without a hardware keyboard. The engine calls Module.luantiTextInput
	// when a text box (chat, a formspec field) gains or loses focus; on a
	// coarse pointer the page then shows a real <input> above the canvas, so
	// the browser opens its soft keyboard. Enter sends the line and presses
	// Enter in the engine; Cancel presses Escape. With a fine pointer the
	// hardware keyboard reaches SDL directly and the field never shows.
	var encoder = new TextEncoder();

	/** @param {number} action @param {string} text */
	function sendText(action, text) {
		var send = Module["_luanti_web_text_input"];
		var buffer = Module["_luanti_web_text_buffer"];
		var size = Module["_luanti_web_text_buffer_size"];
		if (typeof send !== "function" || typeof buffer !== "function" || typeof size !== "function")
			return;
		var length = 0;
		if (text) {
			var bytes = encoder.encode(text);
			length = Math.min(bytes.length, size());
			Module["HEAPU8"].set(bytes.subarray(0, length), buffer());
		}
		send(action, length);
	}

	/** @param {boolean} show */
	function setTextField(show) {
		if (show === textFieldOpen)
			return;
		textFieldOpen = show;
		ui.textField.hidden = !show;
		if (show) {
			ui.textInput.value = "";
			ui.textInput.focus();
			console.log("Web text field shown");
		} else {
			if (document.activeElement === ui.textInput)
				ui.textInput.blur();
			if (Module.canvas)
				Module.canvas.focus();
		}
	}

	Module["luantiTextInput"] = function(show) {
		if (!coarsePointer)
			return;
		setTextField(!!show);
	};

	ui.textField.addEventListener("submit", function(event) {
		event.preventDefault();
		var text = ui.textInput.value;
		ui.textInput.value = "";
		sendText(0, text);
		sendText(1, "");
		// The engine closes chat on Enter and then hides the field itself; a
		// formspec field may keep focus, in which case the field stays.
	});

	ui.textCancel.addEventListener("click", function() {
		ui.textInput.value = "";
		sendText(2, "");
		setTextField(false);
	});

	// Keys typed into the field are the field's: SDL listens on the window
	// and would otherwise also act on them (and prevent their default).
	["keydown", "keyup", "keypress"].forEach(function(type) {
		ui.textField.addEventListener(type, function(event) {
			event.stopPropagation();
			if (type === "keydown" && /** @type {KeyboardEvent} */ (event).key === "Escape") {
				event.preventDefault();
				ui.textCancel.click();
			}
		});
	});

	document.addEventListener("pointerlockchange", function() {
		if (document.pointerLockElement === Module.canvas) {
			hadPointerLock = true;
			ui.resume.hidden = true;
		} else if (hadPointerLock && !textFieldOpen && state.started && state.activePhase === "playing") {
			ui.resume.hidden = false;
		}
	});

	// A tap also produces "compatibility" mouse events after its touch events.
	// SDL would read those as a mouse button: a dig or a pointer-lock request
	// arriving on top of what the touch HUD already did with the same finger.
	// Their default action moves focus to the canvas, away from a text field
	// that the engine opened while the finger was still down, which closes the
	// soft keyboard. Drop mouse buttons that follow a touch and their default
	// action; a real mouse is unaffected.
	var lastTouchAt = -Infinity;
	document.addEventListener("touchstart", function() { lastTouchAt = performance.now(); },
		{capture: true, passive: true});
	document.addEventListener("touchend", function() { lastTouchAt = performance.now(); },
		{capture: true, passive: true});
	["mousedown", "mouseup"].forEach(function(type) {
		window.addEventListener(type, function(event) {
			var mouse = /** @type {MouseEvent & {sourceCapabilities?: {firesTouchEvents: boolean}}} */ (event);
			var fromTouch = (mouse.sourceCapabilities && mouse.sourceCapabilities.firesTouchEvents) ||
				performance.now() - lastTouchAt < 1000;
			if (fromTouch && event.target === Module.canvas) {
				event.preventDefault();
				event.stopImmediatePropagation();
			}
		}, {capture: true});
	});

	window.addEventListener("resize", syncCanvasBackingStore);

	Module.canvas.addEventListener("click", function() {
		unlockAudio();
		if (!coarsePointer && state.started && state.activePhase === "playing" && document.pointerLockElement !== Module.canvas) {
			Module.canvas.requestPointerLock();
			Module.canvas.focus();
		}
	});

	ui.resumeButton.addEventListener("click", function() {
		unlockAudio();
		Module.canvas.requestPointerLock();
		Module.canvas.focus();
	});

	document.addEventListener("click", unlockAudio, {capture: true, passive: true});
	document.addEventListener("keydown", unlockAudio, {capture: true, passive: true});
	document.addEventListener("touchstart", unlockAudio, {capture: true, passive: true});

	shell.input = {
		unlockAudio: unlockAudio,
		syncCanvasBackingStore: syncCanvasBackingStore,
		probe: probeInput,
		setTextField: setTextField
	};
})();
