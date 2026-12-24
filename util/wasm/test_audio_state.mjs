// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

// node --test util/wasm/test_audio_state.mjs
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const source = await readFile(new URL("../../client/web/audio_unlock.js", import.meta.url), "utf8");
const library = await readFile(new URL("../../client/web/library_luanti.js", import.meta.url), "utf8");
const header = await readFile(new URL("../../irr/include/BrowserPageState.h", import.meta.url), "utf8");
const states = Object.fromEntries([...header.matchAll(/BROWSER_AUDIO_(\w+) = (\d+)/g)]
	.map(([, name, value]) => [name, Number(value)]));
// Address of the page state the engine would pass in.
const STATE = 16;

class AudioContext extends EventTarget {
	constructor(state = "suspended") {
		super();
		this.state = state;
		this.sampleRate = 48000;
		this.rejectResume = false;
	}
	change(state) {
		this.state = state;
		this.dispatchEvent(new Event("statechange"));
	}
	async resume() {
		if (this.rejectResume)
			throw new Error("gesture required");
		this.change("running");
	}
	async suspend() {
		this.change("suspended");
	}
}

function run({worker = false, helper = true} = {}) {
	const document = Object.assign(new EventTarget(), {
		hidden: false, visibilityState: "visible",
		getElementById: () => null,
	});
	const intervals = [];
	const context = vm.createContext({
		Module: {}, AL: {contexts: {}}, document: worker ? undefined : document,
		window: new EventTarget(), console: {info() {}, warn() {}},
		setInterval: fn => intervals.push(fn),
		HEAP32: new Int32Array(new SharedArrayBuffer(128)),
		LibraryManager: {library: {}}, mergeInto: Object.assign,
	});
	// Exercise the actual shared-memory publisher, including its heap lookup
	// after memory growth, rather than a second implementation in the test.
	vm.runInContext(library, context);
	if (helper)
		vm.runInContext(source, context);
	return {
		context, document, module: context.Module,
		install: () => context.LibraryManager.library.luanti_js_install_page_state(STATE),
		discover: () => intervals.forEach(fn => fn()),
		state: () => Atomics.load(context.HEAP32, (STATE >> 2) + 7),
		add: (id, state) => {
			const audio = new AudioContext(state);
			context.AL.contexts[id] = {audioCtx: audio};
			return audio;
		},
	};
}

test("the page publisher initializes even when no audio helper is shipped", () => {
	const env = run({helper: false});
	env.install();
	assert.equal(Atomics.load(env.context.HEAP32, STATE >> 2), 1);
});

test("workers do not install audio listeners or a discovery timer", () => {
	const env = run({worker: true});
	env.discover();
	assert.equal(env.module.luantiAudioState, undefined);
});

test("discovery publishes creation, mixed states and removal without an engine query", () => {
	const env = run();
	env.install();
	assert.equal(env.state(), states.NONE);
	const first = env.add(1, "suspended");
	env.discover();
	assert.equal(env.state(), states.SUSPENDED);
	first.change("running");
	assert.equal(env.state(), states.RUNNING);
	const second = env.add(2, "interrupted");
	env.discover();
	assert.equal(env.state(), states.RUNNING | states.INTERRUPTED);
	second.change("closed");
	assert.equal(env.state(), states.RUNNING | states.CLOSED);
	second.change("future-state");
	assert.equal(env.state(), states.RUNNING | states.UNKNOWN);
	delete env.context.AL.contexts[1];
	delete env.context.AL.contexts[2];
	env.discover();
	assert.equal(env.state(), states.NONE);
});

test("late installation takes a snapshot and heap growth does not stale the publisher", () => {
	const env = run();
	const audio = env.add(1, "running");
	env.discover(); // no shared page state yet
	env.install();
	assert.equal(env.state(), states.RUNNING);
	const old = env.context.HEAP32;
	env.context.HEAP32 = new Int32Array(new SharedArrayBuffer(256));
	audio.change("suspended");
	assert.equal(env.state(), states.SUSPENDED);
	assert.equal(Atomics.load(old, (STATE >> 2) + 7), states.RUNNING);
});

test("unlock retries after a rejected resume, with event-driven state updates", async () => {
	const env = run();
	env.install();
	const audio = env.add(1);
	audio.rejectResume = true;
	env.document.dispatchEvent(new Event("click"));
	await Promise.resolve();
	assert.equal(env.state(), states.SUSPENDED);
	audio.rejectResume = false;
	env.document.dispatchEvent(new Event("click"));
	await Promise.resolve();
	assert.equal(env.state(), states.RUNNING);
});

test("browser suspension while hidden is published and visibility resumes audio", () => {
	const env = run();
	env.install();
	const audio = env.add(1, "running");
	env.discover();
	env.document.hidden = true;
	env.document.visibilityState = "hidden";
	env.document.dispatchEvent(new Event("visibilitychange"));
	audio.change("suspended"); // browser autoplay/background policy
	assert.equal(env.state(), states.SUSPENDED);
	env.document.hidden = false;
	env.document.visibilityState = "visible";
	env.document.dispatchEvent(new Event("visibilitychange"));
	assert.equal(env.state(), states.RUNNING);
});

test("embedder pause survives gestures and unsolicited resumes until unpause", () => {
	const env = run();
	env.install();
	const audio = env.add(1, "running");
	env.module.luantiSuspendAudio("pause");
	assert.equal(env.state(), states.SUSPENDED);
	env.document.dispatchEvent(new Event("click"));
	env.document.dispatchEvent(new Event("visibilitychange"));
	assert.equal(env.state(), states.SUSPENDED);
	audio.change("running"); // Emscripten's own autoplay helper
	assert.equal(env.state(), states.SUSPENDED);
	env.module.luantiUnpauseAudio("unpause");
	assert.equal(env.state(), states.RUNNING);
});
