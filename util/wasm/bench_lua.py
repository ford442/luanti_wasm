#!/usr/bin/env python3
# Luanti
# SPDX-License-Identifier: LGPL-2.1-or-later
# Copyright (C) 2026 The Luanti Contributors
"""Lua and exception microbenchmark for the generated browser client.

Lua is built as C++, so pcall and Lua errors are C++ exceptions and cost what
the build's exception model costs (-DWASM_EXCEPTIONS). A world mod dropped
into a fresh luanti_web world first checks that errors still behave (messages,
values, nesting, coroutines, stack overflow, errors raised by the engine), then
times, on the server thread:

* pcallOkNs        pcall of a function that returns
* pcallErrorUs     pcall of a function that calls error()
* engineCallNs     core.get_node(), a C++ function behind the exception wrapper
* engineErrorUs    pcall of an engine function that rejects its argument (a C++
                   exception converted to a Lua error)
* jsonUs           core.write_json + core.parse_json of a small table (C++
                   code with many objects to destroy)
* onGeneratedMs    one on_generated callback over a whole mapchunk: VoxelManip
                   read, a Lua loop with a pcall per column, write and lighting

Each is the median of several repeats; onGeneratedMs over several chunks::

	python3 util/wasm/bench_lua.py --build build-wasm --label js --output js.json

A failed check, or an error that escapes, fails the run.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import shutil
import statistics
import threading

from playwright.sync_api import sync_playwright

from bench_frame_time import (MOD_CONF, WORLD, format_page_error, wait_for_marker)
from serve import create_server

GAME = "luanti_web"
MOD_DIR = f"{WORLD}/worldmods/lw_bench"

MOD_LUA = r"""
-- written by util/wasm/bench_lua.py; not part of the game
local REPEATS = %(repeats)d
local CHUNKS = %(chunks)d

local function report(name, value)
	core.log("action", string.format("[lw_lua] result %%s %%.3f", name, value))
end

local function check(what, ok)
	if not ok then
		error("lw_lua check failed: " .. what, 0)
	end
end

local function checks()
	local ok, err = pcall(error, "plain", 0)
	check("error message", not ok and err == "plain")
	local value = {}
	ok, err = pcall(error, value)
	check("error value", not ok and err == value)
	ok, err = pcall(function() local nothing; return nothing.field end)
	check("runtime error position", not ok and err:match(":%%d+: attempt to index"))
	ok, err = pcall(function()
		check("inner", not pcall(error, "inner"))
		error("outer", 0)
	end)
	check("nested pcall", not ok and err == "outer")
	local chunk, message = loadstring("local x = = 1")
	check("syntax error", chunk == nil and message:match("unexpected symbol"))
	local co = coroutine.create(function() coroutine.yield(1); error("in coroutine", 0) end)
	check("coroutine yield", select(2, coroutine.resume(co)) == 1)
	ok, err = coroutine.resume(co)
	check("coroutine error", not ok and err == "in coroutine")
	local function deeper() return 1 + deeper() end
	ok, err = pcall(deeper)
	check("Lua stack overflow", not ok and tostring(err):match("stack overflow"))
	local function through_pcall()
		local inner_ok, inner_err = pcall(through_pcall)
		if not inner_ok then
			error(inner_err, 0)
		end
	end
	ok, err = pcall(through_pcall)
	check("C stack overflow", not ok and tostring(err):match("stack overflow"))
	ok = pcall(string.gsub, "abc", ".", function() error("in gsub") end)
	check("error through a C function", not ok)
	ok, err = pcall(core.get_node, "not a position")
	check("engine error", not ok and type(err) == "string")
	ok = pcall(core.parse_json, "{", nil, true)
	check("parse_json of bad input", ok)
	core.log("action", "[lw_lua] checks passed")
end

local function median(values)
	table.sort(values)
	return values[math.ceil(#values / 2)]
end

-- Microseconds per iteration of body(n), the median over the repeats.
local function per_iteration(n, body)
	local times = {}
	for i = 1, REPEATS do
		local start = core.get_us_time()
		body(n)
		times[i] = (core.get_us_time() - start) / n
	end
	return median(times)
end

local function micro()
	local function nothing() end
	local function fail() error("expected") end
	local pos = {x = 0, y = 0, z = 0}
	local data = {name = "benchmark", list = {1, 2, 3, 4, 5, 6, 7, 8}, flag = true}
	report("pcallOkNs", 1000 * per_iteration(300000, function(n)
		for _ = 1, n do pcall(nothing) end
	end))
	report("pcallErrorUs", per_iteration(10000, function(n)
		for _ = 1, n do pcall(fail) end
	end))
	report("engineCallNs", 1000 * per_iteration(100000, function(n)
		for _ = 1, n do core.get_node(pos) end
	end))
	report("engineErrorUs", per_iteration(5000, function(n)
		for _ = 1, n do pcall(core.get_node, "x") end
	end))
	report("jsonUs", per_iteration(2000, function(n)
		for _ = 1, n do core.parse_json(core.write_json(data)) end
	end))
end

-- Chunks far above the showcase, generated only when this mod asks.
local BASE_Y = 2000
local generated = {}
local c_stone

core.register_on_generated(function(minp, maxp)
	if minp.y < BASE_Y - 200 then
		return
	end
	local start = core.get_us_time()
	local vm, emin, emax = core.get_mapgen_object("voxelmanip")
	local area = VoxelArea(emin, emax)
	local data = vm:get_data()
	local function column(x, z)
		local height = minp.y + 20 + math.floor(10 * math.sin(x / 9) * math.cos(z / 13))
		for y = minp.y, math.min(height, maxp.y) do
			data[area:index(x, y, z)] = c_stone
		end
	end
	for z = minp.z, maxp.z do
		for x = minp.x, maxp.x do
			assert(pcall(column, x, z))
		end
	end
	vm:set_data(data)
	vm:calc_lighting()
	vm:write_to_map()
	generated[#generated + 1] = (core.get_us_time() - start) / 1000
end)

local function chunks(index)
	if index > CHUNKS then
		assert(#generated >= CHUNKS, "on_generated did not run for every chunk")
		report("onGeneratedMs", median(generated))
		core.log("action", "[lw_lua] done")
		return
	end
	local p = vector.new(index * 320, BASE_Y, 0)
	core.emerge_area(p, p, function(_, _, remaining)
		if remaining == 0 then
			core.after(0, chunks, index + 1)
		end
	end)
end

local started = false
core.register_on_joinplayer(function()
	if started then
		return
	end
	started = true
	core.after(%(warmup)f, function()
		c_stone = core.get_content_id("mapgen_stone")
		checks()
		micro()
		chunks(1)
	end)
end)
"""


def results(console: list[str]) -> dict[str, float]:
	found = {}
	for line in console:
		if "[lw_lua] result " in line:
			name, value = line.split("[lw_lua] result ", 1)[1].split()[:2]
			found[name] = float(value.split("\x1b")[0])
	return found


def run_once(browser, url: str, args) -> dict[str, float]:
	console: list[str] = []
	errors: list[str] = []
	context = browser.new_context(viewport={"width": 640, "height": 360})
	page = context.new_page()
	page.on("console", lambda message: console.append(message.text))
	page.on("pageerror", lambda error: errors.append(format_page_error(error)))
	try:
		page.goto(url, wait_until="domcontentloaded", timeout=120_000)
		page.wait_for_function(
			"Module.luantiPersistence?.getState().state === 'ready'", timeout=120_000)
		page.wait_for_function(
			"Module.luantiLauncher?.getState().runtimeReady === true", timeout=120_000)
		page.evaluate("""([dir, lua, conf]) => {
			FS.mkdirTree(dir);
			FS.writeFile(dir + "/init.lua", lua);
			FS.writeFile(dir + "/mod.conf", conf);
		}""", [MOD_DIR, MOD_LUA % {"repeats": args.repeats, "chunks": args.chunks,
			"warmup": args.warmup}, MOD_CONF])
		page.click("#luanti-play-button")
		page.wait_for_function(
			"Module.luantiLauncher?.getState().phase === 'playing'", timeout=300_000)
		wait_for_marker(page, console, "[lw_lua] done", args.timeout)
		assert any("[lw_lua] checks passed" in line for line in console), "checks did not report"
		assert not errors, errors
		return results(console)
	except BaseException:
		print("console tail at failure:\n" + "\n".join(line[:300] for line in console[-30:]))
		print("page errors:\n" + "\n".join(errors))
		raise
	finally:
		context.close()


def main() -> int:
	parser = argparse.ArgumentParser(description=__doc__,
		formatter_class=argparse.RawDescriptionHelpFormatter)
	parser.add_argument("--browser", default=shutil.which("google-chrome"))
	parser.add_argument("--build", default="build-wasm", help="build directory (holds bin/)")
	parser.add_argument("--label", default="build")
	parser.add_argument("--runs", type=int, default=3, help="fresh browser profiles")
	parser.add_argument("--repeats", type=int, default=5, help="repeats of each loop per run")
	parser.add_argument("--chunks", type=int, default=4, help="mapchunks to generate per run")
	parser.add_argument("--warmup", type=float, default=8.0,
		help="seconds between joining and the first measurement")
	parser.add_argument("--timeout", type=float, default=600.0)
	parser.add_argument("--output", help="write the report here")
	args = parser.parse_args()
	if not args.browser:
		parser.error("no browser executable was found; pass --browser")
	output = (Path(__file__).resolve().parents[2] / args.build / "bin").resolve()
	if not (output / "luanti.html").exists():
		parser.error(f"generated client not found under {output}")

	runs = []
	with create_server(output, "127.0.0.1", 0, quiet=True) as server:
		threading.Thread(target=server.serve_forever, daemon=True).start()
		try:
			with sync_playwright() as playwright:
				browser = playwright.chromium.launch(executable_path=args.browser,
					args=["--no-sandbox", "--use-gl=angle", "--use-angle=swiftshader",
						"--enable-unsafe-swiftshader"])
				url = f"http://127.0.0.1:{server.server_address[1]}/luanti.html?game={GAME}&view=60"
				for _ in range(args.runs):
					runs.append(run_once(browser, url, args))
				browser.close()
		finally:
			server.shutdown()

	medians = {name: round(statistics.median(run[name] for run in runs), 3) for name in runs[0]}
	report = {"label": args.label, "medians": medians, "runs": runs}
	if args.output:
		Path(args.output).parent.mkdir(parents=True, exist_ok=True)
		Path(args.output).write_text(json.dumps(report, indent=1) + "\n")
	print(f"{args.label}: " + ", ".join(f"{name} {value}" for name, value in medians.items()))
	return 0


if __name__ == "__main__":
	raise SystemExit(main())
