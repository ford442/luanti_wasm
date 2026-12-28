#!/usr/bin/env python3
# Luanti
# SPDX-License-Identifier: LGPL-2.1-or-later
# Copyright (C) 2026 The Luanti Contributors
"""Unit tests for the local server and deployment packager."""

from __future__ import annotations

import functools
import http.client
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest import mock

from build_packages import (
	PackageError, build_all, build_package, collect_media, load_config, read_index,
	stamp_service_worker)
import bench_startup
import check_exception_model
import memory_import
import size_report
from package_demo import package_demo
from serve import create_server
import web_files
import write_launcher_config

REPO = Path(__file__).resolve().parents[2]


@functools.lru_cache(maxsize=1)
def generated_web_files() -> str:
	"""web-files.json exactly as the build writes it: the real CMake function, run in script mode."""
	cmake = shutil.which("cmake")
	if not cmake:
		raise RuntimeError("cmake is needed: the tests generate web-files.json with the build's own function")
	with tempfile.TemporaryDirectory() as directory:
		script = Path(directory) / "generate.cmake"
		output = Path(directory) / "web-files.json"
		script.write_text(
			f'list(APPEND CMAKE_MODULE_PATH "{REPO / "cmake/Modules"}")\n'
			"include(WasmWebFiles)\nwasm_web_files_json(json)\n"
			f'file(WRITE "{output}" "${{json}}")\n', encoding="utf-8")
		subprocess.run([cmake, "-P", str(script)], check=True, capture_output=True)
		return output.read_text(encoding="utf-8")


def web_files_of_the_build() -> web_files.WebFiles:
	with tempfile.TemporaryDirectory() as directory:
		(Path(directory) / web_files.FILE_NAME).write_text(generated_web_files(), encoding="utf-8")
		return web_files.load(Path(directory))


MEDIA_CONFIG = {"songs": {"src": "media", "url": "media/songs", "dest": "/g/songs",
	"group": "^lw_([a-z0-9_]+)_[lr]\\.ogg$", "maxSetBytes": 100}}


def make_build(root: Path, media: bool = False) -> Path:
	"""A fake generated build: shell files, two asset packages, a manifest."""
	tree = root / "tree"
	(tree / "core").mkdir(parents=True)
	(tree / "game").mkdir()
	if media:
		(tree / "media").mkdir()
		(tree / "media/lw_one_l.ogg").write_bytes(b"OggS left")
		(tree / "media/lw_one_r.ogg").write_bytes(b"OggS right")
		(tree / "media/README.md").write_text("not media")
	(tree / "core/a.txt").write_text("core a")
	(tree / "game/b.txt").write_text("game b")
	(tree / "worker.js").write_text('var BUILD_ID = "__LUANTI_BUILD_ID__";\n')
	source = root / "bin"
	source.mkdir()
	(source / web_files.FILE_NAME).write_text(generated_web_files(), encoding="utf-8")
	for index, name in enumerate(web_files_of_the_build().required_outputs):
		(source / name).parent.mkdir(exist_ok=True)
		(source / name).write_bytes(f"artifact {index}\n".encode())
	config = {
		"schema": 1,
		"packages": {
			"core": {"eager": True, "mounts": [{"src": "core", "dest": "/core"}]},
			"game": {"mounts": [{"src": "game", "dest": "/game"}]},
		},
		"games": {"demo": {"packages": ["game"]}},
		"verified": ["luanti.wasm"],
		"serviceWorker": "worker.js",
	}
	if media:
		config["media"] = MEDIA_CONFIG
	build_all(tree, config, source, shell_dir=source)
	if media:
		# What the CMake build does: copy the media directory next to the page.
		(source / "media/songs").mkdir(parents=True)
		for path in (tree / "media").glob("*.ogg"):
			(source / "media/songs" / path.name).write_bytes(path.read_bytes())
	# The stamped worker replaces the placeholder copy in the fake build.
	return source


class DemoToolsTest(unittest.TestCase):
	def test_package_is_versioned_and_content_addressed(self) -> None:
		with tempfile.TemporaryDirectory() as temporary:
			root = Path(temporary)
			source = make_build(root)
			destination = root / "site"
			manifest = package_demo(source, destination, "abc123")
			stored = json.loads((destination / "version.json").read_text())
			self.assertEqual(stored, manifest)
			self.assertEqual(stored["entrypoint"], "releases/abc123/luanti.html")
			headers = (destination / "_headers").read_text()
			self.assertIn("immutable", headers)
			self.assertIn("/releases/:version/service-worker.js\n  Cache-Control: no-cache", headers)
			self.assertIn("/assets/*\n  Cache-Control: public, max-age=31536000, immutable", headers)
			self.assertIn(
				"/releases/:version/asset-manifest.json\n  Cache-Control: no-cache", headers)
			self.assertNotIn("luanti.data", headers)
			for name in web_files_of_the_build().required_outputs:
				self.assertEqual(
					(source / name).read_bytes(),
					(destination / "releases" / "abc123" / name).read_bytes())

			# Packages are shared between releases, so their urls point at /assets/.
			release = json.loads(
				(destination / "releases/abc123/asset-manifest.json").read_text())
			for package in release["packages"].values():
				self.assertTrue(package["url"].startswith("../../assets/"), package["url"])
				stored_file = destination / "assets" / Path(package["url"]).name
				self.assertEqual(stored_file.stat().st_size, package["bytes"])

	def test_runtime_media_is_listed_hashed_and_published(self) -> None:
		with tempfile.TemporaryDirectory() as temporary:
			root = Path(temporary)
			source = make_build(root, media=True)
			built = json.loads((source / "asset-manifest.json").read_text())
			self.assertEqual(list(built["media"]), ["songs/one"])
			entry = built["media"]["songs/one"]
			self.assertEqual(entry["dest"], "/g/songs")
			self.assertEqual([f["name"] for f in entry["files"]], ["lw_one_l.ogg", "lw_one_r.ogg"])
			self.assertEqual(entry["bytes"], len(b"OggS left") + len(b"OggS right"))
			self.assertEqual(entry["files"][0]["url"], "media/songs/lw_one_l.ogg")

			package_demo(source, root / "site", "abc123")
			release = json.loads((root / "site/releases/abc123/asset-manifest.json").read_text())
			for item in release["media"]["songs/one"]["files"]:
				self.assertRegex(item["url"], r"^\.\./\.\./assets/lw_one_[lr]\.[0-9a-f]{12}\.ogg$")
				published = root / "site/assets" / Path(item["url"]).name
				self.assertEqual(published.stat().st_size, item["bytes"])
			stored = json.loads((root / "site/version.json").read_text())
			self.assertIn(Path(release["media"]["songs/one"]["files"][0]["url"]).name, stored["assets"])

			# A file that changed after the manifest was written is refused.
			(source / "media/songs/lw_one_l.ogg").write_bytes(b"OggS tampered")
			with self.assertRaises(ValueError):
				package_demo(source, root / "site2", "abc123")

	def test_runtime_media_is_checked_when_the_manifest_is_built(self) -> None:
		with tempfile.TemporaryDirectory() as temporary:
			root = Path(temporary)
			make_build(root, media=True)
			tree = root / "tree"
			config = {"media": MEDIA_CONFIG}
			(tree / "media/lw_two_l.ogg").write_bytes(b"x" * 200)
			with self.assertRaises(PackageError):  # larger than maxSetBytes
				collect_media(tree, config)
			(tree / "media/lw_two_l.ogg").unlink()
			(tree / "media/stray.ogg").write_bytes(b"x")
			with self.assertRaises(PackageError):  # not part of any set
				collect_media(tree, config)
			(tree / "media/stray.ogg").unlink()
			# The config itself: an id needs exactly one capture group.
			base = {"schema": 1, "packages": {}, "games": {}}
			path = root / "packages.json"
			path.write_text(json.dumps(dict(base, media={"songs": dict(
				MEDIA_CONFIG["songs"], group="^(a)(b)$")})))
			with self.assertRaises(PackageError):
				load_config(path)
			path.write_text(json.dumps(dict(base, media=MEDIA_CONFIG)))
			self.assertIn("songs", load_config(path)["media"])

	def test_size_report_counts_the_release_and_the_core_package(self) -> None:
		with tempfile.TemporaryDirectory() as temporary:
			root = Path(temporary)
			source = make_build(root)
			(source / "luanti.wasm").write_bytes(b"\0asm" + b"A" * 50_000)
			package_demo(source, root / "site", "abc123")
			report = size_report.collect(root / "site/releases/abc123", root / "site/assets",
				quality=4)
			wasm = report["files"]["luanti.wasm"]
			self.assertEqual(wasm["raw"], 50_004)
			self.assertLess(wasm["gzip"], wasm["raw"])
			if size_report.brotli:
				self.assertLess(wasm["brotli"], wasm["raw"])
			self.assertEqual(set(report["packages"]), {"core", "game"})
			self.assertTrue(report["packages"]["core"]["eager"])
			self.assertFalse(report["packages"]["game"]["eager"])
			# First visit = every shell file but the manifest, plus core.
			expected = sum(v["raw"] for k, v in report["files"].items()
				if k != "asset-manifest.json") + report["packages"]["core"]["raw"]
			self.assertEqual(report["firstVisit"]["raw"], expected)
			table = size_report.render(report)
			self.assertIn("luanti.wasm", table)
			self.assertIn("package core (core)", table)
			self.assertIn("first visit", table)
			json.dumps(report)  # the CI artifact is this, serialised

	def test_on_demand_files_ship_but_are_no_part_of_a_first_visit(self) -> None:
		web = web_files_of_the_build()
		self.assertTrue(web.on_demand)
		self.assertFalse(set(web.on_demand) & set(web.shell), "the service worker precaches the shell")
		with tempfile.TemporaryDirectory() as temporary:
			root = Path(temporary)
			source = make_build(root)
			self.assertFalse(set(web.on_demand) & set(json.loads(
				(source / "asset-manifest.json").read_text())["shell"]))
			sizes = []
			for scale in (1, 1000):
				for name in web.on_demand:
					(source / name).write_bytes(b"x" * scale)
				site = root / f"site{scale}"
				package_demo(source, site, "abc123")
				report = size_report.collect(site / "releases/abc123", site / "assets", quality=1)
				self.assertEqual({name.split("/")[0] for name in web.on_demand}, set(size_report.ON_DEMAND))
				self.assertEqual(sum(report[name]["raw"] for name in size_report.ON_DEMAND), scale * len(web.on_demand))
				sizes.append(report["firstVisit"])
			self.assertEqual(sizes[0], sizes[1], "the size of on-demand files changed the first visit")
			self.assertIn("mod workshop (when opened)", size_report.render(report))
			self.assertIn("get more games (when opened)", size_report.render(report))
			headers = (site / "_headers").read_text()
			for name in web.on_demand:
				self.assertTrue((site / "releases/abc123" / name).is_file(), name)
				self.assertIn(f"/releases/:version/{name}\n  Cache-Control: public, max-age=31536000, immutable", headers)
		# Every file one of their modules imports is on the list.
		for name in web.on_demand:
			path = REPO / "client/web" / name
			if name.endswith(".js") and not name.endswith("codemirror.js"):
				text = path.read_text()
				for used in re.findall(r'(?:from |new URL\()"(?:\./)?([\w.-]+)"', text):
					self.assertIn(name.split("/")[0] + "/" + used, web.on_demand, f"{name} needs {used}")

	def test_lua_api_index_covers_the_core_functions(self) -> None:
		with tempfile.TemporaryDirectory() as temporary:
			output = Path(temporary) / "lua-api.json"
			subprocess.run([sys.executable, str(REPO / "util/wasm/build_lua_api.py"), "--output", str(output)],
				check=True, capture_output=True)
			functions = {entry["name"]: entry for entry in json.loads(output.read_text())["functions"]}
		self.assertGreater(len(functions), 300)
		self.assertEqual(functions["core.set_node"]["signature"], "core.set_node(pos, node)")
		for name in ("core.register_node", "core.register_abm", "core.chat_send_player", "vector.new"):
			self.assertIn(name, functions)

	def test_size_report_reads_the_exception_model_from_the_glue(self) -> None:
		self.assertEqual(size_report.declared_model('x={exceptions:"native",lto:false}'), "native")
		self.assertEqual(size_report.declared_model('"exceptions": "js",'), "js")
		# The startup check's object of the same name says nothing about it.
		self.assertIsNone(size_report.declared_model('exceptions:{required:!!build}'))

	def test_size_report_skips_only_large_optional_packages(self) -> None:
		with tempfile.TemporaryDirectory() as temporary:
			root = Path(temporary)
			source = make_build(root)
			package_demo(source, root / "site", "abc123")
			limit = size_report.COMPRESS_PACKAGE_LIMIT
			try:
				size_report.COMPRESS_PACKAGE_LIMIT = 1
				report = size_report.collect(root / "site/releases/abc123", root / "site/assets",
					quality=1)
			finally:
				size_report.COMPRESS_PACKAGE_LIMIT = limit
			self.assertIsNone(report["packages"]["game"]["gzip"])
			self.assertGreater(report["packages"]["game"]["raw"], 0)
			# core is what every visitor downloads: measured however large it is,
			# so the first-visit total stays a real number.
			self.assertIsNotNone(report["packages"]["core"]["gzip"])
			self.assertIsNotNone(report["firstVisit"]["gzip"])
			self.assertIn("n/a", size_report.render(report))

	def test_size_report_without_brotli_has_no_brotli_totals(self) -> None:
		with tempfile.TemporaryDirectory() as temporary:
			root = Path(temporary)
			package_demo(make_build(root), root / "site", "abc123")
			original = size_report.brotli
			size_report.brotli = None
			try:
				report = size_report.collect(root / "site/releases/abc123", root / "site/assets")
			finally:
				size_report.brotli = original
			# A column with a missing entry has no total rather than a wrong one.
			self.assertIsNone(report["firstVisit"]["brotli"])
			self.assertIsNotNone(report["firstVisit"]["gzip"])
			self.assertIsNone(report["brotliQuality"])
			self.assertIn("brotli column unavailable", size_report.render(report))

	def test_wasm_opt_trial_reports_a_missing_tool_instead_of_failing(self) -> None:
		with tempfile.TemporaryDirectory() as temporary:
			root = Path(temporary)
			source = make_build(root)
			package_demo(source, root / "site", "abc123")
			original = size_report.find_wasm_opt
			size_report.find_wasm_opt = lambda: None
			try:
				report = size_report.collect(root / "site/releases/abc123",
					root / "site/assets", quality=1, trial=True)
			finally:
				size_report.find_wasm_opt = original
			self.assertIn("not found", report["wasmOpt"]["error"])
			self.assertIn("wasm-opt trial: wasm-opt not found", size_report.render(report))

	def test_wasm_opt_trial_runs_the_tool_on_a_copy(self) -> None:
		with tempfile.TemporaryDirectory() as temporary:
			root = Path(temporary)
			wasm = root / "luanti.wasm"
			wasm.write_bytes(b"\0asm" + b"B" * 1000)
			tool = root / "fake-wasm-opt"
			# Stands in for Binaryen: writes a smaller module to the -o target.
			tool.write_text("#!/bin/sh\n"
				"while [ $# -gt 0 ]; do\n"
				"  if [ \"$1\" = -o ]; then out=$2; fi\n"
				"  shift\n"
				"done\n"
				"exec python3 -c 'import sys; open(sys.argv[1], \"wb\").write(bytes([0, 97, 115, 109]) + b\"C\" * 400)' \"$out\"\n")
			tool.chmod(0o755)
			results = size_report.wasm_opt_trial(wasm, str(tool), ("-O3",), False, 1)
			self.assertEqual(len(results), 1)
			self.assertTrue(results[0]["ok"], results)
			self.assertEqual(results[0]["raw"], 404)
			self.assertEqual(wasm.stat().st_size, 1004)  # the input is never touched
			failing = root / "failing-wasm-opt"
			failing.write_text("#!/bin/sh\necho 'Fatal: error validating input' >&2\nexit 1\n")
			failing.chmod(0o755)
			results = size_report.wasm_opt_trial(wasm, str(failing), ("-O3",), False, 1)
			self.assertFalse(results[0]["ok"])
			self.assertIn("error validating input", results[0]["error"])

	def test_wasm_opt_is_told_about_the_features_of_the_binary(self) -> None:
		with tempfile.TemporaryDirectory() as temporary:
			wasm = Path(temporary) / "luanti.wasm"
			header = b"\0asm\x01\0\0\0"
			wasm.write_bytes(header)
			plain = size_report.wasm_opt_features(wasm, False)
			self.assertNotIn("--enable-exception-handling", plain)
			self.assertNotIn("--enable-simd", plain)
			# A tag section (id 13): one tag of type 0.
			wasm.write_bytes(header + bytes([13, 3, 1, 0, 0]))
			native = size_report.wasm_opt_features(wasm, True)
			self.assertIn("--enable-exception-handling", native)
			self.assertIn("--enable-simd", native)

	def test_startup_comparison_adopts_only_on_size_and_startup(self) -> None:
		def report(label: str, wasm: int, totals: list[float]) -> dict:
			summary = {name: bench_startup.median_and_spread(totals)
				for name in bench_startup.METRICS}
			return {"label": label, "wasmBytes": wasm, "jsBytes": 400_000, "summary": summary}

		base = report("default", 10_000_000, [4000, 4200, 4100])
		# Smaller and clearly faster (-2 s against a 200 ms spread): adopt.
		table, adopt = bench_startup.compare(base, report("candidate", 9_000_000, [2000, 2100, 2050]))
		self.assertTrue(adopt, table)
		self.assertIn("adopt candidate", table)
		# Smaller, but the startup change is inside the spread: noise, reject.
		table, adopt = bench_startup.compare(base, report("candidate", 9_000_000, [4050, 4150, 4000]))
		self.assertFalse(adopt, table)
		# Faster, but the binary grew: reject.
		table, adopt = bench_startup.compare(base, report("candidate", 11_000_000, [2000, 2100, 2050]))
		self.assertFalse(adopt, table)
		self.assertIn("reject candidate, keep default", table)

	def test_memory_import_is_read_from_the_binary(self) -> None:
		def leb(value: int) -> bytes:
			out = bytearray()
			while True:
				byte = value & 0x7F
				value >>= 7
				out.append(byte | (0x80 if value else 0))
				if not value:
					return bytes(out)

		def name(text: str) -> bytes:
			return leb(len(text)) + text.encode()

		imports = (
			name("env") + name("f") + b"\x00" + leb(0)                  # function, type 0
			+ name("env") + name("g") + b"\x03\x7f\x01"                 # mutable i32 global
			+ name("a") + name("a") + b"\x02\x03" + leb(4096) + leb(32769)  # shared memory
		)
		section = leb(3) + imports
		module = b"\0asm\x01\0\0\0" + b"\x02" + leb(len(section)) + section
		self.assertEqual(memory_import.memory_imports(module), [
			{"module": "a", "name": "a", "min": 4096, "max": 32769, "shared": True,
				"memory64": False}])
		# The rule startup.js relies on: provided.max <= declared max and
		# provided.min >= declared min. 1 GiB and 512 MiB (in pages) fit.
		declared = memory_import.memory_imports(module)[0]
		for ceiling in (16384, 8192):
			self.assertTrue(declared["min"] <= 4096 and ceiling <= declared["max"])
		with self.assertRaises(memory_import.WasmError):
			memory_import.memory_imports(b"not wasm at all")
		# A module that creates its own memory has nothing to report.
		self.assertEqual(memory_import.memory_imports(b"\0asm\x01\0\0\0"), [])

	def test_package_refuses_a_tampered_asset(self) -> None:
		with tempfile.TemporaryDirectory() as temporary:
			root = Path(temporary)
			source = make_build(root)
			victim = next((source / "assets").glob("core.*.data"))
			victim.write_bytes(victim.read_bytes()[:-1] + b"X")
			with self.assertRaises(ValueError):
				package_demo(source, root / "site", "abc123")

	def test_packages_are_deterministic_and_round_trip(self) -> None:
		config = load_config(REPO / "util/wasm/packages.json")
		first, count = build_package(REPO, config["packages"]["flower_island"])
		second, _ = build_package(REPO, config["packages"]["flower_island"])
		self.assertEqual(first, second)
		index = read_index(first)
		self.assertEqual(len(index), count)
		for entry in index:
			source = REPO / "games/flower_island" / entry["p"].removeprefix("/games/flower_island/")
			self.assertEqual(first[entry["s"]:entry["e"]], source.read_bytes())

	def test_package_config_covers_every_game_and_shell_file(self) -> None:
		config = load_config(REPO / "util/wasm/packages.json")
		# The launcher's game list is made from this file, by its labels.
		for game, spec in config["games"].items():
			self.assertTrue(config["packages"][spec["packages"][0]]["label"], game)
		self.assertIn("luanti_web", config["games"], "the launcher's default")
		# Songs are in no package at all: they are runtime media, fetched when
		# a listener first needs them (client/web/runtime_media.js).
		for name, spec in config["packages"].items():
			data, _ = build_package(REPO, spec)
			self.assertFalse(any("/lw_amps/songs/" in e["p"] and e["p"].endswith(".ogg")
				for e in read_index(data)), f"package {name} carries a song")
		self.assertEqual(config["games"]["luanti_web"].get("background", []), [])
		media = collect_media(REPO, config)
		songs = {name.split("/", 1)[1] for name in media if name.startswith("songs/")}
		on_disk = {p.name.removeprefix("lw_amps_").rsplit("_", 1)[0]
			for p in (REPO / "client/web/media/songs").glob("*.ogg")}
		self.assertEqual(songs, on_disk, "every song file is in the runtime media manifest")
		self.assertEqual({f["name"] for n, m in media.items() if n.startswith("songs/")
			for f in m["files"]}, {p.name for p in (REPO / "client/web/media/songs").glob("*.ogg")})
		# core is what every visitor downloads before the first frame.
		core, _ = build_package(REPO, config["packages"]["core"])
		self.assertLessEqual(len(core), 12 * 1024 * 1024, "first-visit budget (wasm_porting.md)")

	def test_every_script_the_shell_loads_ships_in_the_documented_order(self) -> None:
		# The launcher is several classic scripts whose order matters
		# (launcher.js creates window.luantiShell; launcher-start.js needs the
		# three before it). A script that shell.html loads but the build does
		# not ship is a 404 and a dead launcher. The lists live in one place,
		# cmake/Modules/WasmWebFiles.cmake; this checks what shell.html and the
		# docs say against what the build generates from it.
		web = web_files_of_the_build()
		shell = (REPO / "client/web/shell.html").read_text()
		scripts = re.findall(r'<script src="([^"]+)"', shell)
		launcher = [name for name in scripts if name.startswith("launcher") and name != "launcher-config.js"]
		self.assertEqual(launcher, list(web.launcher_scripts), "shell.html order vs WasmWebFiles.cmake")
		for name in scripts:
			self.assertIn(name, web.shell, f"{name} is loaded by shell.html but not shipped")
		for name in web.launcher_scripts:
			self.assertTrue((REPO / "client/web" / name).is_file(), name)
		self.assertEqual(web.service_worker, "service-worker.js")
		self.assertTrue((REPO / "client/web/service-worker.js").is_file())
		# The build links and copies from those lists and writes the file.
		cmake = (REPO / "src/CMakeLists.txt").read_text()
		self.assertIn("include(WasmWebFiles)", cmake)
		self.assertRegex(cmake, r"file\(GENERATE OUTPUT \"\$<TARGET_FILE_DIR:\$\{PROJECT_NAME\}>/web-files\.json\"")
		# Nothing else keeps a list of them.
		packages = load_config(REPO / "util/wasm/packages.json")
		self.assertNotIn("shell", packages)
		self.assertNotIn("shellOptional", packages)
		for script in ("package_demo.py", "deploy_1ink.py", "build_packages.py"):
			text = (REPO / "util/wasm" / script).read_text()
			self.assertNotIn("launcher-connect.js", text, f"{script} keeps its own file list")
			self.assertNotIn("videotexture.js", text, f"{script} keeps its own file list")
		# The embedding guide states the order.
		guide = (REPO / "doc/compiling/wasm-embedding.md").read_text()
		section = guide.split("## Launcher scripts", 1)[1].split("\n## ", 1)[0]
		positions = [section.index(name) for name in web.launcher_scripts]
		self.assertEqual(positions, sorted(positions), "doc/compiling/wasm-embedding.md lists a different order")
		# And the page-side contract (the only thing C++ may reach) is checked
		# by util/wasm/check_module_contract.mjs, run by `npm run typecheck`.

	def test_pre_js_list_is_written_once_and_documented_in_order(self) -> None:
		cmake = (REPO / "src/CMakeLists.txt").read_text()
		# One definition, turned into the link options and the relink dependencies.
		self.assertEqual(cmake.count("SHELL:--pre-js"), 1, "the pre-js order is written once, as WASM_PRE_JS")
		block = cmake.split("set(WASM_PRE_JS\n", 1)[1].split("\t\t)", 1)[0]
		names = re.findall(r"client/web/([A-Za-z0-9_.-]+)\n", block)
		self.assertEqual(len(names), len(set(names)), "a pre-js file is listed twice")
		self.assertTrue(block.lstrip().startswith("${WASM_BUILD_INFO}"), "the build info comes first")
		self.assertEqual(names[0], "startup.js", "startup.js is the first hand-written pre-js")
		for name in names:
			self.assertTrue((REPO / "client/web" / name).is_file(), name)
		self.assertIn("${WASM_PRE_JS_OPTIONS}", cmake)
		self.assertRegex(cmake, r"LINK_DEPENDS\s+\$\{WASM_PRE_JS\}")
		# The flag matrix names them in the same order.
		porting = (REPO / "wasm_porting.md").read_text()
		row = next(line for line in porting.splitlines() if line.startswith("| `--pre-js <file>`"))
		positions = [row.index(f"`{name}`") for name in names]
		self.assertEqual(positions, sorted(positions), "wasm_porting.md lists another pre-js order")

	def test_web_files_json_is_read_and_checked(self) -> None:
		web = web_files_of_the_build()
		self.assertEqual(web.shell[:3], ("luanti.html", "luanti.js", "luanti.wasm"))
		self.assertEqual(web.required_outputs[-1], "service-worker.js")
		self.assertNotIn("luanti.worker.js", web.shell)
		self.assertEqual(web.shell_optional, ("luanti.worker.js",))
		with tempfile.TemporaryDirectory() as temporary:
			directory = Path(temporary)
			with self.assertRaisesRegex(web_files.WebFilesError, "web-files.json is missing"):
				web_files.load(directory)
			(directory / "web-files.json").write_text("{", encoding="utf-8")
			with self.assertRaisesRegex(web_files.WebFilesError, "not valid JSON"):
				web_files.load(directory)
			(directory / "web-files.json").write_text('{"schema": 99}', encoding="utf-8")
			with self.assertRaisesRegex(web_files.WebFilesError, "schema"):
				web_files.load(directory)
			# The packaging steps refuse a build that did not write it.
			with self.assertRaises(PackageError):
				build_all(REPO, load_config(REPO / "util/wasm/packages.json"),
					directory / "out", shell_dir=directory)
			with self.assertRaises(web_files.WebFilesError):
				package_demo(directory, directory / "site", "abc123")

	def test_repository_launcher_config_names_no_proxy(self) -> None:
		# No proxy address belongs in the client source: a deployment supplies its own.
		text = (REPO / "client/web/launcher-config.js").read_text(encoding="utf-8")
		code = "\n".join(line for line in text.splitlines() if not line.lstrip().startswith("//"))
		self.assertIn('defaultProxy: ""', code)
		self.assertRegex(code, r"proxies:\s*\[\s*\]")
		self.assertNotIn("wss://", code)

	def test_deployment_launcher_config_reaches_the_release_through_the_build(self) -> None:
		# The file is a shell file the service worker verifies by size and hash,
		# so it has to come from the build, not be rewritten after it.
		cmake = (REPO / "src/CMakeLists.txt").read_text(encoding="utf-8")
		self.assertIn("LUANTI_WEB_LAUNCHER_CONFIG", cmake)
		self.assertRegex(cmake, r"copy_if_different\s+\$\{LUANTI_WEB_LAUNCHER_CONFIG\}\s+"
			r"\$<TARGET_FILE_DIR:\$\{PROJECT_NAME\}>/launcher-config\.js")
		self.assertNotRegex(cmake, r"\$\{CMAKE_SOURCE_DIR\}/client/web/launcher-config\.js\s*\n\s*\$\{CMAKE_SOURCE_DIR\}/client/web/theater")

	@staticmethod
	def read_generated_config(path: Path) -> dict:
		text = path.read_text(encoding="utf-8")
		return json.loads(text.split("window.LUANTI_WEB_CONFIG = ", 1)[1].rsplit(";", 1)[0])

	def test_launcher_config_generator_writes_regions(self) -> None:
		with tempfile.TemporaryDirectory() as directory:
			output = Path(directory) / "nested/launcher-config.js"
			self.assertEqual(write_launcher_config.main([
				"--output", str(output),
				"--proxy", "eu=Europe=wss://eu.example.org/",
				"--proxy", "na=North America=wss://na.example.org:8443/=2027-06-30",
				"--default", "eu"]), 0)
			config = self.read_generated_config(output)
			self.assertEqual(config["defaultProxy"], "wss://eu.example.org/")
			self.assertEqual(config["serverListUrl"], write_launcher_config.DEFAULT_SERVER_LIST)
			self.assertEqual(config["proxies"], [
				{"id": "eu", "label": "Europe", "url": "wss://eu.example.org/"},
				{"id": "na", "label": "North America", "url": "wss://na.example.org:8443/",
					"expires": "2027-06-30"}])
			self.assertTrue(output.read_text(encoding="utf-8").startswith("// Luanti\n"))

	def test_launcher_config_generator_reads_the_environment(self) -> None:
		with tempfile.TemporaryDirectory() as directory:
			output = Path(directory) / "launcher-config.js"
			environment = {"LUANTI_WEB_PROXY_URL": "wss://proxy.example.org/",
				"LUANTI_WEB_PROXY_LABEL": "Europe", "LUANTI_WEB_PROXY_EXPIRES": "2027-01-01T00:00:00Z"}
			with mock.patch.dict("os.environ", environment, clear=False):
				self.assertEqual(write_launcher_config.main(["--output", str(output), "--from-env"]), 0)
			config = self.read_generated_config(output)
			self.assertEqual(config["defaultProxy"], "wss://proxy.example.org/")
			self.assertEqual(config["proxies"], [{"id": "default", "label": "Europe",
				"url": "wss://proxy.example.org/", "expires": "2027-01-01T00:00:00Z"}])
			# No URL in the environment: a valid config with no hosted proxy.
			with mock.patch.dict("os.environ", {"LUANTI_WEB_PROXY_URL": ""}, clear=False):
				self.assertEqual(write_launcher_config.main(["--output", str(output), "--from-env"]), 0)
			config = self.read_generated_config(output)
			self.assertEqual((config["defaultProxy"], config["proxies"]), ("", []))

	def test_launcher_config_generator_refuses_unsafe_or_malformed_input(self) -> None:
		parse = write_launcher_config.parse_proxy
		for spec in (
				"eu=Europe=ws://eu.example.org/",                 # an HTTPS page cannot open ws://
				"eu=Europe=https://eu.example.org/",
				"eu=Europe=wss://user:secret@eu.example.org/",   # no credentials in a public file
				"eu=Europe=wss://eu.example.org/?token=abc",
				"eu=Europe=wss://eu.example.org/#x",
				"EU=Europe=wss://eu.example.org/",               # id: lowercase only
				"eu=wss://eu.example.org/",                      # missing label
				"eu=Europe=wss://eu.example.org/=next week",     # expiry must parse
				"eu==wss://eu.example.org/"):
			with self.assertRaises(write_launcher_config.ConfigError, msg=spec):
				parse(spec)
		self.assertEqual(parse("lo=Local=ws://127.0.0.1:8080/", allow_insecure=True)["url"],
			"ws://127.0.0.1:8080/")
		with self.assertRaises(write_launcher_config.ConfigError):
			write_launcher_config.render([], "eu", "")                      # default not listed
		duplicate = [parse("eu=A=wss://a.example.org/"), parse("eu=B=wss://b.example.org/")]
		with self.assertRaises(write_launcher_config.ConfigError):
			write_launcher_config.render(duplicate, "", "")
		with tempfile.TemporaryDirectory() as directory:
			self.assertEqual(write_launcher_config.main([
				"--output", str(Path(directory) / "x.js"), "--proxy", "bad"]), 2)

	def test_service_worker_stamping(self) -> None:
		source = (REPO / "client/web/service-worker.js").read_text()
		stamped = stamp_service_worker(source, "abc")
		self.assertIn('var BUILD_ID = "abc";', stamped)
		self.assertNotIn("__LUANTI_BUILD_ID__", stamped)
		with self.assertRaises(PackageError):
			stamp_service_worker("no placeholder", "abc")

	def test_missing_asset_manifest_is_reported(self) -> None:
		with tempfile.TemporaryDirectory() as temporary:
			root = Path(temporary)
			source = make_build(root)
			(source / "asset-manifest.json").unlink()
			with self.assertRaises(FileNotFoundError):
				package_demo(source, root / "site", "abc123")

	def test_server_sends_isolation_headers_and_wasm_type(self) -> None:
		with tempfile.TemporaryDirectory() as temporary:
			root = Path(temporary)
			(root / "probe.wasm").write_bytes(b"\0asm")
			(root / "assets").mkdir()
			(root / "assets/core.0123456789ab.data").write_bytes(b"x")
			with create_server(root, "127.0.0.1", 0, quiet=True) as server:
				thread = threading.Thread(target=server.serve_forever, daemon=True)
				thread.start()
				try:
					connection = http.client.HTTPConnection(
						"127.0.0.1", server.server_address[1], timeout=5)
					connection.request("GET", "/probe.wasm")
					response = connection.getresponse()
					self.assertEqual(response.status, 200)
					self.assertEqual(response.getheader("Content-Type"), "application/wasm")
					self.assertEqual(
						response.getheader("Cross-Origin-Opener-Policy"), "same-origin")
					self.assertEqual(
						response.getheader("Cross-Origin-Embedder-Policy"), "require-corp")
					self.assertEqual(
						response.getheader("Cross-Origin-Resource-Policy"), "cross-origin")
					response.read()
					connection.request("GET", "/assets/core.0123456789ab.data")
					response = connection.getresponse()
					self.assertEqual(
						response.getheader("Cache-Control"),
						"public, max-age=31536000, immutable")
					response.read()
					connection.request("GET", "/probe.wasm")
					response = connection.getresponse()
					self.assertEqual(response.getheader("Cache-Control"), "no-store")
					response.read()
					connection.close()
				finally:
					server.shutdown()


# A catch handler as clang writes it: one call says which funclet it is in, one
# does not and would become `unreachable`. The calls outside need not say.
HANDLER_IR = """
define hidden void @_Z1fv() personality ptr @__gxx_wasm_personality_v0 {
ENTRY  invoke void @_Z7throwerv()
          to label %4 unwind label %1

1:                                                ; preds = %0
  %2 = catchswitch within none [label %3] unwind to caller

3:                                                ; preds = %1
  %5 = catchpad within %2 [ptr null]
  br label %6

6:                                                ; preds = %3
  call void @_Z4saidv() #3 [ "funclet"(token %5) ]
  tail call void @_ZTH11errorstream()
  call void @llvm.lifetime.end.p0(ptr null)
  catchret from %5 to label %4

4:                                                ; preds = %6, %0
  call void @_Z5afterv()
  ret void
}
"""


# What clang makes of three functions that call setjmp, cut down to the lines
# that matter: one with a local std::string, one that only has a `new` to undo,
# and one where a handler for something else stands before the destructor.
SETJMP_IR = """
define hidden noundef ptr @_Z4copyv() {
  %call9 = invoke i32 @setjmp(ptr noundef nonnull %env) #9
          to label %invoke.cont unwind label %ehcleanup
ehcleanup:
  %1 = cleanuppad within none []
  cleanupret from %1 unwind to caller
}

define hidden noundef ptr @_Z4makev() {
entry:
  %call = call i32 @setjmp(ptr noundef nonnull %env) #9
  %image = invoke noundef ptr @_ZN5video6CImageC1Ev(ptr noundef nonnull %call1)
          to label %invoke.cont unwind label %lpad
lpad:
  %1 = cleanuppad within none []
  cleanupret from %1 unwind to caller
}

define hidden void @_Z6guardsv() {
entry:
  %call = call i32 @_setjmp(ptr noundef nonnull %env) #9
  invoke void @png_read_image(ptr noundef %png, ptr noundef %rows)
          to label %invoke.cont unwind label %catch.dispatch
catch.dispatch:
  %0 = catchswitch within none [label %catch.start] unwind label %ehcleanup
ehcleanup:
  %1 = cleanuppad within none []
  cleanupret from %1 unwind to caller
}

define hidden void @_Z7no_jumpv() {
  invoke void @log()
          to label %invoke.cont unwind label %ehcleanup
ehcleanup:
  %1 = cleanuppad within none []
  cleanupret from %1 unwind to caller
}
"""


class ExceptionModelTest(unittest.TestCase):
	def test_call_without_a_funclet_is_found(self) -> None:
		for entry in ("", "entry:\n"):
			with self.subTest(entry=entry):
				found = check_exception_model.discarded_calls(HANDLER_IR.replace("ENTRY", entry))
				self.assertEqual(found, [("@_Z1fv", "@_ZTH11errorstream")])

	def test_functions_without_wasm_exceptions_are_left_alone(self) -> None:
		ir = HANDLER_IR.replace("ENTRY", "").replace("__gxx_wasm_personality_v0", "__gxx_personality_v0")
		self.assertEqual(check_exception_model.discarded_calls(ir), [])

	def test_setjmp_next_to_destructors_is_found(self) -> None:
		self.assertEqual(check_exception_model.setjmp_with_cleanups(SETJMP_IR),
			["@_Z4copyv", "@_Z6guardsv"])


if __name__ == "__main__":
	unittest.main()
