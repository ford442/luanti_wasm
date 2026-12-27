// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

// @ts-check

// Photo mode. The engine takes the photo (src/client/game.cpp): it draws one
// frame without the HUD, reads it back and hands the PNG to Module.luantiPhoto,
// which works the same in both render modes. This file names the file, shares
// it (navigator.share) or downloads it, and records short clips of the canvas,
// for which the engine leaves the HUD out as long as the recording runs.
//
// Loads after launcher.js.

(function() {
	"use strict";

	var found = window.luantiShell;
	if (!found)
		throw new Error("capture.js must load after launcher.js");
	// Typed without undefined, so that the functions below need no check.
	var shell = found;
	var ui = shell.ui;

	var CLIP_LIMIT_MS = 15000;
	var CLIP_TYPES = ["video/mp4", "video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"];
	var canRecord = typeof window.MediaRecorder === "function" &&
		typeof HTMLCanvasElement.prototype.captureStream === "function";

	/** @type {MediaRecorder | null} */
	var recorder = null;
	var clipTimer = 0;
	var statusTimer = 0;
	var clipCaption = "";

	/** @param {string} text */
	function say(text) {
		ui.captureStatus.textContent = text;
		ui.captureStatus.hidden = false;
		clearTimeout(statusTimer);
		statusTimer = window.setTimeout(function() { ui.captureStatus.hidden = true; }, 5000);
	}

	/**
	 * "luanti-mirror-hall-20260102-153000.png"
	 * @param {string} caption
	 * @param {string} extension
	 */
	function fileName(caption, extension) {
		var slug = caption.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
		var now = new Date();
		/** @param {number} value */
		var two = function(value) { return (value < 10 ? "0" : "") + value; };
		var stamp = "" + now.getFullYear() + two(now.getMonth() + 1) + two(now.getDate()) +
			"-" + two(now.getHours()) + two(now.getMinutes()) + two(now.getSeconds());
		return "luanti-" + (slug ? slug + "-" : "") + stamp + "." + extension;
	}

	/** @param {File} file */
	function download(file) {
		var url = URL.createObjectURL(file);
		var link = document.createElement("a");
		link.href = url;
		link.download = file.name;
		document.body.appendChild(link);
		link.click();
		link.remove();
		setTimeout(function() { URL.revokeObjectURL(url); }, 60000);
		say("Saved " + file.name);
	}

	/**
	 * The system share sheet where the browser has one that takes files, and
	 * a download otherwise, or when sharing is refused (a clip that ends at
	 * the time limit has no click behind it).
	 * @param {File} file
	 * @param {string} caption
	 */
	function deliver(file, caption) {
		var files = [file];
		if (typeof navigator.share !== "function" || typeof navigator.canShare !== "function" ||
				!navigator.canShare({files: files})) {
			download(file);
			return;
		}
		navigator.share({files: files, title: caption || "Luanti",
				text: caption ? caption + " — Luanti" : "Luanti"}).then(function() {
			say("Shared " + file.name);
		}, function(error) {
			// The player closed the sheet: nothing to save.
			if (!error || error.name !== "AbortError")
				download(file);
		});
	}

	Module["luantiPhoto"] = function(png, caption) {
		if (!png.length) {
			say("The photo could not be taken");
			return;
		}
		deliver(new File([/** @type {BlobPart} */ (png)], fileName(caption, "png"),
				{type: "image/png"}), caption);
	};

	Module["luantiClipCaption"] = function(caption) {
		clipCaption = caption;
	};

	/** @param {boolean} on */
	function setRecording(on) {
		var set = Module["_luanti_set_recording"];
		if (typeof set === "function")
			set(on ? 1 : 0);
		ui.clip.textContent = on ? "Stop recording" : "Record clip";
		ui.clip.setAttribute("aria-pressed", on ? "true" : "false");
	}

	function stopClip() {
		clearTimeout(clipTimer);
		if (recorder && recorder.state !== "inactive")
			recorder.stop();
	}

	function startClip() {
		var type = CLIP_TYPES.find(function(candidate) { return MediaRecorder.isTypeSupported(candidate); });
		/** @type {BlobPart[]} */
		var chunks = [];
		/** @type {MediaStream} */
		var stream;
		/** @type {MediaRecorder} */
		var active;
		clipCaption = "";
		try {
			stream = Module.canvas.captureStream(30);
			active = new MediaRecorder(stream, type ? {mimeType: type, videoBitsPerSecond: 6000000} : {});
		} catch (error) {
			console.error("Luanti: recording is not possible", error);
			say("This browser cannot record the game");
			return;
		}
		active.ondataavailable = function(event) {
			if (event.data.size)
				chunks.push(event.data);
		};
		active.onstop = function() {
			recorder = null;
			setRecording(false);
			stream.getTracks().forEach(function(track) { track.stop(); });
			var recorded = (active.mimeType || type || "video/webm").split(";")[0] || "video/webm";
			if (!chunks.length) {
				say("The clip is empty");
				return;
			}
			var extension = recorded === "video/mp4" ? "mp4" : "webm";
			deliver(new File(chunks, fileName(clipCaption, extension), {type: recorded}), clipCaption);
		};
		recorder = active;
		setRecording(true);
		active.start(1000);
		clipTimer = window.setTimeout(stopClip, CLIP_LIMIT_MS);
	}

	// Keys go to the canvas again after a button was used.
	ui.photo.addEventListener("click", function() {
		var request = Module["_luanti_request_photo"];
		if (typeof request === "function")
			request();
		Module.canvas.focus();
	});
	ui.clip.addEventListener("click", function() {
		if (recorder)
			stopClip();
		else
			startClip();
		Module.canvas.focus();
	});

	shell.on("playing", function() {
		ui.photo.hidden = false;
		ui.clip.hidden = !canRecord;
	});
	shell.on("stopped", function() {
		stopClip();
		ui.photo.hidden = true;
		ui.clip.hidden = true;
	});
})();
