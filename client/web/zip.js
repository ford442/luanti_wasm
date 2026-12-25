// @ts-check
// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

// The zip codec of the world library (worlds.js): a streaming writer and a
// reader that treats the archive as hostile. It uses
// CompressionStream/DecompressionStream ("deflate-raw"). Only stored and
// deflated entries without zip64 or encryption are read; anything else is
// refused before a byte of it is unpacked.
//
// Pure: it reads nothing from Module, FS or the page; the caller passes its
// limits in. An Emscripten --pre-js that must come before worlds.js.
// Tests: node --test util/wasm/test_zip.mjs
/* exported LuantiZip */

/** @typedef {"archiveBytes" | "uncompressedBytes" | "entries" | "pathDepth" | "nameBytes"} LimitKey */
/** @typedef {Record<LimitKey, number>} Limits */

/** @typedef {Error & {code?: string}} WorldError Name "LuantiWorldError" plus a `code` (see LuantiWorldLibrary). */

/**
 * One central-directory entry. `path` is the checked, normalised name that
 * inspect() adds.
 * @typedef {{name: string, method: number, flags: number, crc: number, compressed: number,
 *   size: number, offset: number, directory: boolean, symlink: boolean, path?: string}} ZipEntry
 */

/**
 * An entry the ZipWriter has written, kept for the central directory.
 * @typedef {{name: Uint8Array, method: number, flags: number, stamp: {time: number, date: number},
 *   crc: number, compressed: number, size: number, offset: number}} ZipRecord
 */

/** @typedef {{write: (bytes: Uint8Array) => Promise<unknown>, close: () => Promise<unknown>}} ZipSink */
/** @typedef {(position: number, length: number) => Uint8Array<ArrayBuffer> | Promise<Uint8Array<ArrayBuffer>>} ChunkReader */

/**
 * ZipWriter is an ES5 constructor function, which TypeScript 7 does not
 * model, so its instance shape is declared here and given to the constructor
 * and the prototype methods through their `this` tags.
 * @typedef {object} ZipWriterInstance
 * @property {ZipSink} sink
 * @property {number} offset Bytes written so far.
 * @property {ZipRecord[]} central
 * @property {boolean} deflate
 * @property {(bytes: Uint8Array) => Promise<unknown>} write
 * @property {(name: string, size: number, readChunk: ChunkReader, mtime?: number) => Promise<void>} add
 * @property {(name: string, bytes: Uint8Array<ArrayBuffer>, mtime?: number) => Promise<void>} addBytes
 * @property {() => Promise<void>} finish
 */
/** @typedef {ZipSink & {blob: () => Blob}} MemorySink */

/** @typedef {WritableStream & {write?: (data: Blob) => Promise<void>}} WorldWritable A FileSystemWritableFileStream or a WritableStream. */

var LuantiZip = (function() {
	"use strict";

	var CHUNK = 1 << 20;
	var encoder = new TextEncoder();
	var decoder = new TextDecoder();

	/**
	 * @param {string} message
	 * @param {string} [code]
	 * @returns {WorldError}
	 */
	function archiveError(message, code) {
		/** @type {WorldError} */
		var error = new Error(message);
		error.name = "LuantiWorldError";
		error["code"] = code || "invalid";
		return error;
	}

	/**
	 * @param {number} bytes
	 * @returns {string}
	 */
	function megabytes(bytes) {
		return (bytes / 1048576).toFixed(bytes < 10485760 ? 1 : 0) + " MB";
	}

	// ---------------------------------------------------------------- CRC-32

	var CRC_TABLE = (function() {
		var table = new Uint32Array(256);
		for (var n = 0; n < 256; n++) {
			var c = n;
			for (var k = 0; k < 8; k++)
				c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
			table[n] = c >>> 0;
		}
		return table;
	})();

	/**
	 * @param {number} crc
	 * @param {Uint8Array} bytes
	 * @returns {number}
	 */
	function crc32(crc, bytes) {
		crc = ~crc >>> 0;
		for (var i = 0; i < bytes.length; i++)
			crc = CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
		return ~crc >>> 0;
	}

	// ------------------------------------------------------------ zip writer

	/**
	 * @param {number} ms
	 * @returns {{time: number, date: number}}
	 */
	function dosDateTime(ms) {
		var date = new Date(ms);
		var year = Math.max(1980, date.getFullYear());
		return {
			"time": (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
			"date": ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()
		};
	}

	/** @returns {boolean} */
	function canDeflate() {
		return typeof CompressionStream === "function";
	}

	// sink: {write(Uint8Array) -> Promise, close() -> Promise}
	/**
	 * @this {ZipWriterInstance}
	 * @param {ZipSink} sink
	 * @param {{store?: boolean}} [options]
	 */
	function ZipWriter(sink, options) {
		this.sink = sink;
		this.offset = 0;
		this.central = [];
		this.deflate = canDeflate() && !(options && options["store"]);
	}

	/**
	 * @this {ZipWriterInstance}
	 * @param {Uint8Array} bytes
	 * @returns {Promise<unknown>}
	 */
	ZipWriter.prototype.write = function(bytes) {
		this.offset += bytes.length;
		if (this.offset > 0xFFFFFFFF)
			throw archiveError("The world is too large to export (over 4 GB).", "too-large");
		return this.sink.write(bytes);
	};

	// readChunk(position, length) -> Uint8Array
	/**
	 * @this {ZipWriterInstance}
	 * @param {string} name
	 * @param {number} size
	 * @param {ChunkReader} readChunk
	 * @param {number} [mtime]
	 * @returns {Promise<void>}
	 */
	ZipWriter.prototype.add = async function(name, size, readChunk, mtime) {
		if (this.central.length >= 0xFFFF)
			throw archiveError("The world has too many files to export.", "too-large");
		var nameBytes = encoder.encode(name);
		var method = this.deflate && size > 0 ? 8 : 0;
		var stamp = dosDateTime(mtime || Date.now());
		var flags = 0x0808; // UTF-8 names, sizes in the data descriptor
		var headerOffset = this.offset;

		var header = new DataView(new ArrayBuffer(30));
		header.setUint32(0, 0x04034b50, true);
		header.setUint16(4, 20, true);
		header.setUint16(6, flags, true);
		header.setUint16(8, method, true);
		header.setUint16(10, stamp["time"], true);
		header.setUint16(12, stamp["date"], true);
		header.setUint16(26, nameBytes.length, true);
		await this.write(new Uint8Array(header.buffer));
		await this.write(nameBytes);

		var crc = 0;
		var compressed = 0;
		var self = this;
		if (method === 8) {
			var stream = new CompressionStream("deflate-raw");
			var input = stream.writable.getWriter();
			var output = stream.readable.getReader();
			var pump = (async function() {
				for (;;) {
					var next = await output.read();
					if (next.done)
						return;
					compressed += next.value.length;
					await self.write(next.value);
				}
			})();
			try {
				for (var position = 0; position < size; position += CHUNK) {
					var chunk = await readChunk(position, Math.min(CHUNK, size - position));
					crc = crc32(crc, chunk);
					await input.write(chunk);
				}
				await input.close();
			} catch (error) {
				input.abort(error).catch(function() {});
				throw error;
			}
			await pump;
		} else {
			for (var at = 0; at < size; at += CHUNK) {
				var piece = await readChunk(at, Math.min(CHUNK, size - at));
				crc = crc32(crc, piece);
				compressed += piece.length;
				await this.write(piece);
			}
		}

		var descriptor = new DataView(new ArrayBuffer(16));
		descriptor.setUint32(0, 0x08074b50, true);
		descriptor.setUint32(4, crc, true);
		descriptor.setUint32(8, compressed, true);
		descriptor.setUint32(12, size, true);
		await this.write(new Uint8Array(descriptor.buffer));

		this.central.push({"name": nameBytes, "method": method, "flags": flags, "stamp": stamp,
			"crc": crc, "compressed": compressed, "size": size, "offset": headerOffset});
	};

	/**
	 * @this {ZipWriterInstance}
	 * @param {string} name
	 * @param {Uint8Array<ArrayBuffer>} bytes
	 * @param {number} [mtime]
	 * @returns {Promise<void>}
	 */
	ZipWriter.prototype.addBytes = function(name, bytes, mtime) {
		return this.add(name, bytes.length, function(position, length) {
			return bytes.subarray(position, position + length);
		}, mtime);
	};

	/**
	 * @this {ZipWriterInstance}
	 * @returns {Promise<void>}
	 */
	ZipWriter.prototype.finish = async function() {
		var start = this.offset;
		for (var i = 0; i < this.central.length; i++) {
			var entry = this.central[i];
			var record = new DataView(new ArrayBuffer(46));
			record.setUint32(0, 0x02014b50, true);
			record.setUint16(4, (3 << 8) | 20, true); // made by Unix, zip 2.0
			record.setUint16(6, 20, true);
			record.setUint16(8, entry["flags"], true);
			record.setUint16(10, entry["method"], true);
			record.setUint16(12, entry["stamp"]["time"], true);
			record.setUint16(14, entry["stamp"]["date"], true);
			record.setUint32(16, entry["crc"], true);
			record.setUint32(20, entry["compressed"], true);
			record.setUint32(24, entry["size"], true);
			record.setUint16(28, entry["name"].length, true);
			record.setUint32(38, (0o100644 << 16) >>> 0, true); // regular file, rw-r--r--
			record.setUint32(42, entry["offset"], true);
			await this.write(new Uint8Array(record.buffer));
			await this.write(entry["name"]);
		}
		var end = new DataView(new ArrayBuffer(22));
		end.setUint32(0, 0x06054b50, true);
		end.setUint16(8, this.central.length, true);
		end.setUint16(10, this.central.length, true);
		end.setUint32(12, this.offset - start, true);
		end.setUint32(16, start, true);
		await this.write(new Uint8Array(end.buffer));
		await this.sink.close();
	};

	/** @returns {MemorySink} */
	function memorySink() {
		/** @type {Uint8Array<ArrayBuffer>[]} */
		var parts = [];
		var sink = {
			/** @param {Uint8Array} bytes */
			"write": function(bytes) {
				// The writer may reuse nothing, but copy anyway: a subarray of a
				// caller's buffer must not be retained.
				parts.push(bytes.slice());
				return Promise.resolve();
			},
			"close": function() { return Promise.resolve(); },
			"blob": function() { return new Blob(parts, {"type": "application/zip"}); }
		};
		return sink;
	}

	// A FileSystemWritableFileStream (File System Access API) or a WHATWG
	// WritableStream. Writes are batched so a world of small files does not
	// turn into thousands of tiny disk writes.
	/**
	 * @param {WorldWritable} writable
	 * @returns {ZipSink}
	 */
	function streamSink(writable) {
		var writer = typeof writable.getWriter === "function" ? writable.getWriter() : null;
		/** @type {Uint8Array<ArrayBuffer>[]} */
		var pending = [];
		var pendingBytes = 0;
		function flush() {
			if (!pendingBytes)
				return Promise.resolve();
			var blob = new Blob(pending);
			pending = [];
			pendingBytes = 0;
			if (writer)
				return writer.write(blob);
			if (!writable.write)
				return Promise.reject(new TypeError("the target has neither getWriter() nor write()"));
			return writable.write(blob);
		}
		return {
			/** @param {Uint8Array} bytes */
			"write": function(bytes) {
				pending.push(bytes.slice());
				pendingBytes += bytes.length;
				return pendingBytes >= 4 * CHUNK ? flush() : Promise.resolve();
			},
			"close": function() {
				return flush().then(function() { return writer ? writer.close() : writable.close(); });
			}
		};
	}

	// ------------------------------------------------------------ zip reader

	/**
	 * @param {Blob} blob
	 * @param {number} start
	 * @param {number} end
	 * @returns {Promise<Uint8Array>}
	 */
	async function blobBytes(blob, start, end) {
		return new Uint8Array(await blob.slice(start, end).arrayBuffer());
	}

	/**
	 * @param {string} message
	 * @returns {WorldError}
	 */
	function readError(message) {
		return archiveError("This file is not a usable world archive: " + message, "invalid");
	}

	// Returns the central directory as [{name, method, flags, crc, compressed,
	// size, offset, directory, symlink}], enforcing the size and entry caps
	// before any entry is decompressed.
	/**
	 * @param {Blob} blob
	 * @param {Limits} limits
	 * @returns {Promise<ZipEntry[]>}
	 */
	async function readDirectory(blob, limits) {
		var size = blob.size;
		if (size > limits["archiveBytes"])
			throw archiveError("The archive is " + megabytes(size) + "; the limit is " +
				megabytes(limits["archiveBytes"]) + ".", "too-large");
		if (size < 22)
			throw readError("it is too small to be a zip file.");
		var tailStart = Math.max(0, size - 22 - 0xFFFF);
		var tail = await blobBytes(blob, tailStart, size);
		var view = new DataView(tail.buffer);
		var eocd = -1;
		for (var i = tail.length - 22; i >= 0; i--) {
			if (view.getUint32(i, true) === 0x06054b50) {
				eocd = i;
				break;
			}
		}
		if (eocd < 0)
			throw readError("it is not a zip file.");
		var disk = view.getUint16(eocd + 4, true);
		var cdDisk = view.getUint16(eocd + 6, true);
		var count = view.getUint16(eocd + 10, true);
		var cdSize = view.getUint32(eocd + 12, true);
		var cdOffset = view.getUint32(eocd + 16, true);
		if (disk !== 0 || cdDisk !== 0)
			throw readError("split archives are not supported.");
		if (count === 0xFFFF || cdSize === 0xFFFFFFFF || cdOffset === 0xFFFFFFFF)
			throw readError("zip64 archives are not supported.");
		if (count > limits["entries"])
			throw archiveError("The archive has " + count + " entries; the limit is " +
				limits["entries"] + ".", "too-large");
		if (cdOffset + cdSize > tailStart + eocd)
			throw readError("its directory is damaged.");

		var cd = await blobBytes(blob, cdOffset, cdOffset + cdSize);
		var cdView = new DataView(cd.buffer);
		var entries = [];
		var total = 0;
		var position = 0;
		for (var n = 0; n < count; n++) {
			if (position + 46 > cd.length || cdView.getUint32(position, true) !== 0x02014b50)
				throw readError("its directory is damaged.");
			var madeBy = cdView.getUint16(position + 4, true) >> 8;
			var flags = cdView.getUint16(position + 8, true);
			var method = cdView.getUint16(position + 10, true);
			var crc = cdView.getUint32(position + 16, true);
			var compressed = cdView.getUint32(position + 20, true);
			var uncompressed = cdView.getUint32(position + 24, true);
			var nameLength = cdView.getUint16(position + 28, true);
			var extraLength = cdView.getUint16(position + 30, true);
			var commentLength = cdView.getUint16(position + 32, true);
			var external = cdView.getUint32(position + 38, true);
			var offset = cdView.getUint32(position + 42, true);
			if (position + 46 + nameLength > cd.length)
				throw readError("its directory is damaged.");
			if (nameLength > limits["nameBytes"] * limits["pathDepth"])
				throw readError("an entry name is too long.");
			var name = decoder.decode(cd.subarray(position + 46, position + 46 + nameLength));
			position += 46 + nameLength + extraLength + commentLength;

			if (compressed === 0xFFFFFFFF || uncompressed === 0xFFFFFFFF || offset === 0xFFFFFFFF)
				throw readError("zip64 entries are not supported.");
			if (flags & 0x41)
				throw readError("encrypted entries are not supported.");
			var directory = name.endsWith("/");
			var unixMode = madeBy === 3 ? external >>> 16 : 0;
			var symlink = (unixMode & 0o170000) === 0o120000;
			if (!directory && method !== 0 && method !== 8)
				throw readError("\"" + name + "\" uses an unsupported compression method.");
			total += uncompressed;
			if (total > limits["uncompressedBytes"])
				throw archiveError("The archive unpacks to more than " +
					megabytes(limits["uncompressedBytes"]) + ", the import limit.", "too-large");
			entries.push({"name": name, "method": method, "flags": flags, "crc": crc,
				"compressed": compressed, "size": uncompressed, "offset": offset,
				"directory": directory, "symlink": symlink});
		}
		return entries;
	}

	// Streams one entry's bytes to onChunk, checking the declared size and the
	// CRC. A deflate stream that inflates past its declared size (a zip bomb
	// with a lying directory) is cut off as soon as it does.
	/**
	 * @param {Blob} blob
	 * @param {ZipEntry} entry
	 * @param {(chunk: Uint8Array) => unknown} onChunk
	 * @returns {Promise<void>}
	 */
	async function extractEntry(blob, entry, onChunk) {
		var header = await blobBytes(blob, entry["offset"], entry["offset"] + 30);
		var view = new DataView(header.buffer);
		if (header.length < 30 || view.getUint32(0, true) !== 0x04034b50)
			throw readError("\"" + entry["name"] + "\" is damaged.");
		var start = entry["offset"] + 30 + view.getUint16(26, true) + view.getUint16(28, true);
		if (start + entry["compressed"] > blob.size)
			throw readError("\"" + entry["name"] + "\" is truncated.");
		var stream = blob.slice(start, start + entry["compressed"]).stream();
		if (entry["method"] === 8) {
			if (typeof DecompressionStream !== "function")
				throw archiveError("This browser cannot unpack compressed archives.", "unsupported");
			stream = stream.pipeThrough(new DecompressionStream("deflate-raw"));
		}
		var reader = stream.getReader();
		var produced = 0;
		var crc = 0;
		try {
			for (;;) {
				var next = await reader.read();
				if (next.done)
					break;
				produced += next.value.length;
				if (produced > entry["size"])
					throw readError("\"" + entry["name"] + "\" is larger than its directory says.");
				crc = crc32(crc, next.value);
				await onChunk(next.value);
			}
		} catch (error) {
			reader.cancel().catch(function() {});
			if (error && error.name === "LuantiWorldError")
				throw error;
			throw readError("\"" + entry["name"] + "\" could not be decompressed.");
		}
		if (produced !== entry["size"] || crc !== entry["crc"])
			throw readError("\"" + entry["name"] + "\" is corrupt (checksum mismatch).");
	}

	/**
	 * @param {Blob} blob
	 * @param {ZipEntry} entry
	 * @param {number} maxBytes
	 * @returns {Promise<string>}
	 */
	async function entryText(blob, entry, maxBytes) {
		if (entry["size"] > maxBytes)
			throw readError(entry["name"] + " is too large.");
		/** @type {Uint8Array<ArrayBuffer>[]} */
		var parts = [];
		await extractEntry(blob, entry, function(chunk) { parts.push(chunk.slice()); });
		return decoder.decode(await new Blob(parts).arrayBuffer());
	}

	// Archive paths are untrusted. Reject anything that is absolute, climbs
	// out with "..", uses backslashes or drive letters, or contains control
	// characters, instead of trying to repair it.
	/**
	 * @param {string} name
	 * @param {Limits} limits
	 * @returns {string}
	 */
	function checkEntryPath(name, limits) {
		var display = JSON.stringify(name.length > 80 ? name.slice(0, 80) + "…" : name);
		/** @param {string} reason */
		var unsafe = function(reason) {
			return archiveError("Archive entry " + display + " " + reason + "; the archive was not imported.", "unsafe-path");
		};
		// eslint-disable-next-line no-control-regex
		if (/[\u0000-\u001f\u007f\\]/.test(name))
			throw unsafe("contains a backslash or control character");
		if (name.startsWith("/") || /^[A-Za-z]:/.test(name))
			throw unsafe("is an absolute path");
		var parts = name.replace(/\/$/, "").split("/");
		if (parts.length > limits["pathDepth"])
			throw unsafe("is nested too deeply");
		parts.forEach(function(part) {
			if (part === "" || part === "." || part === "..")
				throw unsafe("points outside the world folder");
			if (encoder.encode(part).length > limits["nameBytes"])
				throw unsafe("has a file name that is too long");
		});
		return parts.join("/");
	}

	return {
		CHUNK: CHUNK,
		error: archiveError,
		megabytes: megabytes,
		readError: readError,
		crc32: crc32,
		ZipWriter: ZipWriter,
		memorySink: memorySink,
		streamSink: streamSink,
		readDirectory: readDirectory,
		extractEntry: extractEntry,
		entryText: entryText,
		checkEntryPath: checkEntryPath
	};
})();
