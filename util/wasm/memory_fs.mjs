// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

// The part of Emscripten's FS that worlds.js uses, in memory, for unit tests.

import assert from "node:assert/strict";

const DIR = 0o040000;
const FILE = 0o100000;

export function memoryFS() {
	const nodes = new Map([["/", {mode: DIR}]]);
	const parent = path => path.slice(0, path.lastIndexOf("/")) || "/";
	const need = path => {
		if (!nodes.has(path))
			throw Object.assign(new Error("ENOENT: " + path), {code: "ENOENT"});
		return nodes.get(path);
	};
	const names = path => [...nodes.keys()].filter(key => key !== "/" && parent(key) === path)
		.map(key => key.slice(key.lastIndexOf("/") + 1));
	return {
		nodes,
		isDir: mode => (mode & 0o170000) === DIR,
		isFile: mode => (mode & 0o170000) === FILE,
		stat: path => ({mode: need(path).mode, size: need(path).data?.length || 0, mtime: new Date(0)}),
		mkdir(path) {
			assert.ok(!nodes.has(path) && need(parent(path)));
			nodes.set(path, {mode: DIR});
		},
		rmdir(path) {
			assert.equal(names(path).length, 0);
			nodes.delete(path);
		},
		unlink(path) {
			need(path);
			nodes.delete(path);
		},
		readdir: path => (need(path), [".", "..", ...names(path)]),
		rename(from, to) {
			assert.ok(need(from) && need(parent(to)) && !nodes.has(to));
			for (const [key, value] of [...nodes])
				if (key === from || key.startsWith(from + "/")) {
					nodes.delete(key);
					nodes.set(to + key.slice(from.length), value);
				}
		},
		writeFile(path, value) {
			need(parent(path));
			nodes.set(path, {mode: FILE, data: typeof value === "string" ? new TextEncoder().encode(value) : new Uint8Array(value)});
		},
		readFile: (path, options) => options?.encoding === "utf8" ?
			new TextDecoder().decode(need(path).data) : need(path).data.slice(),
		open: path => need(path),
		read(stream, buffer, offset, length, position) {
			const slice = stream.data.subarray(position, position + length);
			buffer.set(slice, offset);
			return slice.length;
		},
		close() {}
	};
}
