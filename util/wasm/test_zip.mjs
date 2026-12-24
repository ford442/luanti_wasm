// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

// Unit tests for client/web/zip.js, the world library's zip codec, against
// archives written by other tools (fixtures/zip/make_fixtures.py).
// Run: node --test util/wasm/test_zip.mjs

import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("../../client/web/zip.js", import.meta.url), "utf8");
const zip = new Function(source + "return LuantiZip;")();

const LIMITS = {archiveBytes: 16 << 20, uncompressedBytes: 16 << 20, entries: 100,
	pathDepth: 24, nameBytes: 255};

// What make_fixtures.py put into every archive of a world.
const WORLD = {
	"MyWorld/world.mt": Buffer.from("gameid = devtest\nbackend = sqlite3\n"),
	"MyWorld/map.sqlite": Buffer.from(Array.from({length: 4096}, (_, i) => (i * 7) % 251)),
	"MyWorld/worldmods/demo/init.lua": Buffer.from("-- demo mod\n"),
	"MyWorld/empty.txt": Buffer.alloc(0),
	"MyWorld/\u00dcn\u00efcode name.txt": Buffer.from("seed = 1\n"),
};

const fixture = async name => readFile(new URL("fixtures/zip/" + name, import.meta.url));

/** Path -> content of every file in the archive, through the whole reader. */
async function unpack(bytes, limits = LIMITS) {
	const blob = new Blob([bytes]);
	const files = {};
	for (const entry of await zip.readDirectory(blob, limits)) {
		if (entry.directory)
			continue;
		const parts = [];
		await zip.extractEntry(blob, entry, chunk => parts.push(chunk.slice()));
		files[zip.checkEntryPath(entry.name, limits)] = Buffer.concat(parts);
	}
	return files;
}

const refusal = (pattern, code = "invalid") => error => {
	// Anything else (a RangeError from a DataView) would be a reader bug.
	assert.equal(error.name, "LuantiWorldError", error.stack);
	assert.equal(error.code, code, error.message);
	assert.match(error.message, pattern);
	return true;
};

for (const name of ["info-zip.zip", "7-zip.zip", "libarchive.zip"]) {
	test(name + " unpacks to the files that went in", async () => {
		assert.deepEqual(await unpack(await fixture(name)), WORLD);
	});
}

test("a macOS Archive Utility layout unpacks, __MACOSX shadow tree included", async () => {
	const files = await unpack(await fixture("macos-layout.zip"));
	const shadow = "__MACOSX/MyWorld/._world.mt";
	assert.equal(files[shadow].readUInt32BE(0), 0x00051607, "AppleDouble");
	delete files[shadow];
	assert.deepEqual(files, WORLD);
});

test("zip64 records are fine when the classic ones are complete too", async () => {
	// `zip archive -` writes them for input of unknown size.
	assert.deepEqual(await unpack(await fixture("info-zip-stdin.zip")),
		{"-": WORLD["MyWorld/world.mt"]});
});

test("an archive that needs zip64 is refused", async () => {
	await assert.rejects(unpack(await fixture("refused-zip64.zip")), refusal(/zip64 .* not supported/));
});

test("encrypted archives are refused, ZipCrypto and AES", async () => {
	for (const name of ["refused-zipcrypto.zip", "refused-aes.zip"])
		await assert.rejects(unpack(await fixture(name)), refusal(/encrypted entries are not supported/), name);
});

test("a truncated archive is refused wherever it was cut", async () => {
	for (const name of ["info-zip.zip", "7-zip.zip", "libarchive.zip", "macos-layout.zip"]) {
		const bytes = await fixture(name);
		// The end missing (an interrupted download), then the start missing.
		for (let kept = 0; kept < bytes.length; kept++) {
			await assert.rejects(unpack(bytes.subarray(0, kept)), refusal(/./),
				`${name}: first ${kept} bytes`);
		}
		for (let dropped = 1; dropped < bytes.length; dropped++) {
			await assert.rejects(unpack(bytes.subarray(dropped)), refusal(/./),
				`${name}: without the first ${dropped} bytes`);
		}
	}
});

test("an archive with a hole in the middle is refused", async () => {
	const bytes = await fixture("info-zip.zip");
	const hole = Buffer.concat([bytes.subarray(0, 100), bytes.subarray(160)]);
	await assert.rejects(unpack(hole), refusal(/./));
});

test("the caller's limits apply before anything is unpacked", async () => {
	const bytes = await fixture("info-zip.zip");
	const blob = new Blob([bytes]);
	for (const [limit, value, pattern] of [
		["archiveBytes", bytes.length - 1, /the limit is/],
		["entries", 3, /entries; the limit is 3/],
		["uncompressedBytes", 100, /unpacks to more than/],
	])
		await assert.rejects(zip.readDirectory(blob, {...LIMITS, [limit]: value}),
			refusal(pattern, "too-large"), limit);
});

test("what ZipWriter writes, the reader reads back", async () => {
	const files = {
		...WORLD,
		// More than one CHUNK, so it is read and written in pieces.
		"big.bin": Buffer.from(new Uint8Array(3 * zip.CHUNK + 17).map((_, i) => (i * 7919) % 251)),
	};
	for (const store of [false, true]) {
		const sink = zip.memorySink();
		const writer = new zip.ZipWriter(sink, {store});
		for (const [name, data] of Object.entries(files)) {
			await writer.add(name, data.length,
				(position, length) => new Uint8Array(data.subarray(position, position + length)));
		}
		await writer.finish();
		const bytes = Buffer.from(await sink.blob().arrayBuffer());
		assert.equal(bytes.length, writer.offset);
		assert.equal(bytes.length < 3 * zip.CHUNK, !store, "deflate unless told to store");
		const read = await unpack(bytes);
		assert.deepEqual(Object.keys(read).sort(), Object.keys(files).sort());
		for (const [name, data] of Object.entries(files))
			assert.ok(read[name].equals(data), name);
	}
});
