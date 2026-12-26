#!/usr/bin/env python3
# Luanti
# SPDX-License-Identifier: LGPL-2.1-or-later
# Copyright (C) 2026 The Luanti Contributors
"""Lua microbenchmarks in the generated browser client.

What the web build's exception model (-DWASM_EXCEPTIONS) costs or saves in
Lua, which is compiled as C++ here: pcall and error are C++ try and throw.
Each run is a new browser profile with a new devtest world and a test-only
mod that times, in microseconds:

* pcall_ok    pcall of a function that returns (entering a try block);
* pcall_error pcall of a function that raises (a throw and a catch);
* pcall_cpp   pcall of an API call that throws a C++ exception;
* api_call    a plain API call (core.get_node_or_nil), no error;
* chunk_ms    one on_generated callback in the mapgen environment: VoxelManip
              data for a whole mapchunk, a noise value per column, an API
              call per 64th node and a pcall per column, written back.

Run after a WASM build::

	python3 util/wasm/bench_lua.py --label native --output lua-native.json

The numbers come from whatever CPU runs the browser and only compare builds
on the same machine.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import platform
import re
import shutil
import statistics
import threading
import time

from playwright.sync_api import sync_playwright

from serve import create_server
from test_first_playable import CONFIG, WORLDS, sync_filesystem, wait_for_launcher, wait_for_world

GAME = "devtest"
MOD_DIR = f"{WORLDS}/{GAME}/worldmods/lw_lua_bench"
CHUNKS = 8

INIT_LUA = r"""
-- written by util/wasm/bench_lua.py; not part of a game
local path = core.get_modpath(core.get_current_modname())
core.register_mapgen_script(path .. "/mapgen.lua")

local function timed(name, count, loop)
	local start = core.get_us_time()
	loop(count)
	core.log("action", ("[lua_bench] %%s %%.4f"):format(name, (core.get_us_time() - start) / count))
end

local function returns() return 1 end

local function microbench()
	timed("pcall_ok", 1000000, function(n)
		for _ = 1, n do
			pcall(returns)
		end
	end)
	timed("pcall_error", 100000, function(n)
		for i = 1, n do
			pcall(error, i)
		end
	end)
	timed("pcall_cpp", 20000, function(n)
		for _ = 1, n do
			pcall(core.decompress, "not zstd data", "zstd")
		end
	end)
	local pos = vector.new(0, 0, 0)
	timed("api_call", 200000, function(n)
		for i = 1, n do
			pos.x = i %% 16
			core.get_node_or_nil(pos)
		end
	end)
	core.log("action", "[lua_bench] done micro")
end

core.register_on_joinplayer(function()
	-- After the first chunks around the player are generated, so that the
	-- emerge thread is idle while the microbenchmarks run.
	core.after(8, function()
		microbench()
		-- A column of mapchunks far above the player, never generated before.
		core.emerge_area(vector.new(0, 400, 0), vector.new(0, 400 + 80 * %(chunks)d - 1, 0))
	end)
end)
"""

MAPGEN_LUA = r"""
-- the mapgen environment's part of util/wasm/bench_lua.py
local data = {}
local content_id = core.get_content_id

core.register_on_generated(function(vmanip, minp, maxp)
	if minp.y < 300 then
		return
	end
	local start = core.get_us_time()
	local emin, emax = vmanip:get_emerged_area()
	local area = VoxelArea(emin, emax)
	vmanip:get_data(data)
	local stone = content_id("basenodes:stone")
	local air = content_id("air")
	local noise = core.get_value_noise({offset = 0, scale = 8, spread = vector.new(32, 32, 32),
		seed = 42, octaves = 3, persistence = 0.5})
	local probe = vector.new(0, 0, 0)
	for z = minp.z, maxp.z do
		for x = minp.x, maxp.x do
			local ok, height = pcall(noise.get_2d, noise, {x = x, y = z})
			assert(ok)
			local index = area:index(x, minp.y, z)
			for y = minp.y, maxp.y do
				data[index] = (y - minp.y < 40 + height) and stone or air
				if index %% 64 == 0 then
					probe.x, probe.y, probe.z = x, y, z
					vmanip:get_node_at(probe)
				end
				index = index + area.ystride
			end
		end
	end
	vmanip:set_data(data)
	core.log("action", ("[lua_bench] chunk_ms %%.3f"):format((core.get_us_time() - start) / 1000))
end)
"""

METRICS = ("pcall_ok", "pcall_error", "pcall_cpp", "api_call", "chunk_ms")


def run_once(playwright, args, url: str) -> dict:
	browser = playwright.chromium.launch(headless=True, executable_path=args.browser,
		args=["--no-sandbox", "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"])
	try:
		page = browser.new_page(viewport={"width": 640, "height": 360})
		console: list[str] = []
		page.on("console", lambda message: console.append(message.text))
		page.goto(url, wait_until="domcontentloaded", timeout=120_000)
		wait_for_launcher(page)
		# The same terrain in every run and every build.
		page.evaluate("([path, text]) => FS.writeFile(path, text)",
			[CONFIG, "fixed_map_seed = 1234\nname = \n"])
		sync_filesystem(page)
		page.reload(wait_until="domcontentloaded", timeout=120_000)
		wait_for_launcher(page)
		page.evaluate("""([dir, files]) => {
			FS.mkdirTree(dir);
			for (const [name, text] of files)
				FS.writeFile(dir + "/" + name, text);
		}""", [MOD_DIR, [["mod.conf", "name = lw_lua_bench\n"],
			["init.lua", INIT_LUA % {"chunks": CHUNKS}], ["mapgen.lua", MAPGEN_LUA % {}]]])
		page.click("#luanti-play-button")
		wait_for_world(page, console)

		def values(name: str) -> list[float]:
			return [float(match.group(1)) for line in console
				if (match := re.search(rf"\[lua_bench\] {name} ([\d.]+)", line))]

		deadline = time.monotonic() + 600
		while len(values("chunk_ms")) < CHUNKS:
			failed = [line[:300] for line in console if "Aborted(" in line or "ERROR[" in line]
			assert not failed, failed[:5]
			assert time.monotonic() < deadline, f"only {len(values('chunk_ms'))} chunks in 600 s"
			page.wait_for_timeout(500)
		result = {name: values(name)[0] for name in METRICS if name != "chunk_ms"}
		result["chunk_ms"] = round(statistics.median(values("chunk_ms")), 3)
		return result
	finally:
		browser.close()


def main() -> int:
	parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
	parser.add_argument("--browser", default=shutil.which("google-chrome"))
	parser.add_argument("--build", default="build-wasm", help="build directory (holds bin/)")
	parser.add_argument("--label", default="build")
	parser.add_argument("--runs", type=int, default=5)
	parser.add_argument("--output", help="write the report here")
	args = parser.parse_args()

	output = (Path(__file__).resolve().parents[2] / args.build / "bin").resolve()
	if not (output / "luanti.html").exists():
		parser.error(f"generated client not found under {output}")

	runs = []
	with create_server(output, "127.0.0.1", 0, quiet=True) as server:
		threading.Thread(target=server.serve_forever, daemon=True).start()
		url = f"http://127.0.0.1:{server.server_address[1]}/luanti.html?game={GAME}&view=40"
		try:
			with sync_playwright() as playwright:
				for number in range(args.runs):
					runs.append(run_once(playwright, args, url))
					print(f"{args.label} run {number + 1}: {runs[-1]}", flush=True)
		finally:
			server.shutdown()

	report = {"label": args.label, "host": platform.platform(), "runs": runs,
		"median": {name: statistics.median(run[name] for run in runs) for name in METRICS}}
	print(f"{args.label} median (us per call; chunk_ms in ms): {report['median']}")
	if args.output:
		Path(args.output).write_text(json.dumps(report, indent=1) + "\n")
	return 0


if __name__ == "__main__":
	raise SystemExit(main())
