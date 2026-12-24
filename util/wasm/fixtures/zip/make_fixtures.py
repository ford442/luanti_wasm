#!/usr/bin/env python3
# Luanti
# SPDX-License-Identifier: LGPL-2.1-or-later
# Copyright (C) 2026 The Luanti Contributors

"""Regenerates the archives util/wasm/test_zip.mjs reads, next to this file.

Needs Info-ZIP (`zip`), 7-Zip (`7z`) and libarchive (`bsdtar`); the archives are
committed, so the tests need none of them. macos-layout.zip is the exception to
"written by the tool it names": macOS Archive Utility only runs on macOS, so the
layout it is known to write (deflated entries with data descriptors, "UX" extra
fields, a __MACOSX/ shadow tree) is reconstructed here byte by byte.
"""

import os
import shutil
import struct
import subprocess
import tempfile
import zlib
from pathlib import Path

HERE = Path(__file__).resolve().parent
# The world every archive holds; test_zip.mjs expects exactly these bytes.
FILES = {
	"MyWorld/world.mt": b"gameid = devtest\nbackend = sqlite3\n",
	"MyWorld/map.sqlite": bytes((i * 7) % 251 for i in range(4096)),
	"MyWorld/worldmods/demo/init.lua": b"-- demo mod\n",
	"MyWorld/empty.txt": b"",
	"MyWorld/\u00dcn\u00efcode name.txt": b"seed = 1\n",
}
MTIME = 1_700_000_000


def run(cwd, *command, **kwargs):
	subprocess.run(command, cwd=cwd, check=True,
		env={**os.environ, "TZ": "UTC"}, **kwargs)


def macos_layout():
	"""An archive shaped like Archive Utility's "Compress MyWorld"."""
	time, date = (12 << 11) | (30 << 5), ((2023 - 1980) << 9) | (11 << 5) | 14
	apple_double = struct.pack(">II16sH", 0x00051607, 0x00020000, b"Mac OS X        ", 0)

	def parents(name):
		parts = name.rstrip("/").split("/")[:-1]
		return ["/".join(parts[:i + 1]) + "/" for i in range(len(parts))]

	members = []
	for name, data in FILES.items():
		for folder in parents(name):
			if folder not in [m[0] for m in members]:
				members.append((folder, None))
		members.append((name, data))
		if name.endswith("world.mt"):
			members += [("__MACOSX/", None), ("__MACOSX/MyWorld/", None),
				("__MACOSX/MyWorld/._world.mt", apple_double)]

	out, central = bytearray(), bytearray()
	for name, data in members:
		directory = data is None
		encoded = name.encode()
		version, flags, method = (10, 0, 0) if directory else (20, 0x0008, 8)
		payload, crc = b"", 0
		if not directory:
			deflate = zlib.compressobj(9, zlib.DEFLATED, -15)
			payload = deflate.compress(data) + deflate.flush()
			crc = zlib.crc32(data)
		size = 0 if directory else len(data)
		offset = len(out)
		local_extra = struct.pack("<HHIIHH", 0x5855, 12, MTIME, MTIME, 501, 20)
		out += struct.pack("<IHHHHHIIIHH", 0x04034b50, version, flags, method, time, date,
			0, 0, 0, len(encoded), len(local_extra))
		out += encoded + local_extra + payload
		if not directory:
			out += struct.pack("<IIII", 0x08074b50, crc, len(payload), size)
		extra = struct.pack("<HHII", 0x5855, 8, MTIME, MTIME)
		mode = 0o040755 if directory else 0o100644
		central += struct.pack("<IHHHHHHIIIHHHHHII", 0x02014b50, 0x0315, version, flags, method,
			time, date, crc, len(payload), size, len(encoded), len(extra), 0, 0, 0,
			(mode << 16) | 0x4000, offset)
		central += encoded + extra
	end = struct.pack("<IHHHHIIH", 0x06054b50, 0, 0, len(members), len(members),
		len(central), len(out), 0)
	return bytes(out + central + end)


def main():
	seven_zip = shutil.which("7z") or shutil.which("7zz")
	for tool, found in (("zip", shutil.which("zip")), ("7z", seven_zip),
			("bsdtar", shutil.which("bsdtar"))):
		if not found:
			raise SystemExit(tool + " is not installed")
	for old in HERE.glob("*.zip"):
		old.unlink()
	with tempfile.TemporaryDirectory() as temporary:
		tree = Path(temporary)
		for name, data in FILES.items():
			path = tree / name
			path.parent.mkdir(parents=True, exist_ok=True)
			path.write_bytes(data)
		for path in sorted(tree.rglob("*"), reverse=True):
			os.utime(path, (MTIME, MTIME))

		run(tree, "zip", "-q", "-r", str(HERE / "info-zip.zip"), "MyWorld")
		# Reading stdin, Info-ZIP cannot know the size up front, so it writes
		# zip64 records although every value still fits the classic ones.
		run(tree, "zip", "-q", str(HERE / "info-zip-stdin.zip"), "-",
			input=FILES["MyWorld/world.mt"])
		run(tree, seven_zip, "a", "-tzip", "-bso0", "-bsp0", str(HERE / "7-zip.zip"), "MyWorld")
		run(tree, "bsdtar", "--format", "zip", "-cf", str(HERE / "libarchive.zip"), "MyWorld")
		# Refused on import.
		run(tree, "zip", "-q", "-r", "-fz", str(HERE / "refused-zip64.zip"), "MyWorld")
		run(tree, "zip", "-q", "-r", "-P", "secret",
			str(HERE / "refused-zipcrypto.zip"), "MyWorld")
		run(tree, seven_zip, "a", "-tzip", "-psecret", "-mem=AES256", "-bso0", "-bsp0",
			str(HERE / "refused-aes.zip"), "MyWorld")
	(HERE / "macos-layout.zip").write_bytes(macos_layout())
	for path in sorted(HERE.glob("*.zip")):
		print(path.name, path.stat().st_size)


if __name__ == "__main__":
	main()
