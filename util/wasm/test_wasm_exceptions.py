#!/usr/bin/env python3
# Luanti
# SPDX-License-Identifier: LGPL-2.1-or-later
# Copyright (C) 2026 The Luanti Contributors
"""Check that both exception models of the web build behave.

Builds util/wasm/wasm_exceptions_probe.cpp with the flags the engine uses
(cmake/Modules/WasmExceptions.cmake), once for each WASM_EXCEPTIONS model, and
runs it in Node: catch blocks and unwinding that touch an extern thread_local,
rethrow, longjmp past catch (...), and an exception carried between threads. It
needs an active Emscripten SDK but no engine build, and takes a few seconds::

	python3 util/wasm/test_wasm_exceptions.py

Emscripten 6.0.3 miscompiles the first of those with native exceptions
(wasm_porting.md, "Exception model"). ``--without-fix`` leaves out the module's
workaround and only reports, to see whether a new SDK still needs it.
"""

from __future__ import annotations

import argparse
from pathlib import Path
import shutil
import subprocess
import tempfile

PROJECT = """cmake_minimum_required(VERSION 3.13)
project(wasm_exceptions_probe CXX)
set(CMAKE_CXX_STANDARD 17)
include({repo}/cmake/Modules/WasmExceptions.cmake)
add_compile_options(-pthread)
wasm_use_exception_model(${{MODEL}})
add_executable(probe {repo}/util/wasm/wasm_exceptions_probe.cpp
	{repo}/util/wasm/wasm_exceptions_probe_def.cpp)
target_link_options(probe PRIVATE -pthread -sPTHREAD_POOL_SIZE=1
	-sEXIT_RUNTIME=1 -sENVIRONMENT=node,worker)
"""


def run_model(node: str, directory: Path, model: str, fix: bool) -> bool:
	build = directory / model
	subprocess.run(["emcmake", "cmake", "-S", str(directory), "-B", str(build),
		"-DCMAKE_BUILD_TYPE=Release", f"-DMODEL={model}",
		f"-DWASM_CATCH_BLOCK_FIX={'ON' if fix else 'OFF'}"],
		check=True, stdout=subprocess.DEVNULL)
	subprocess.run(["cmake", "--build", str(build)], check=True, stdout=subprocess.DEVNULL)
	run = subprocess.run([node, str(build / "probe.js")], capture_output=True,
		text=True, timeout=120)
	lines = [line for line in run.stdout.splitlines() if line.startswith("probe: ")]
	passed = run.returncode == 0 and lines[-1:] == ["probe: passed"]
	if passed:
		print(f"{model}: passed ({len(lines) - 1} cases)")
	else:
		last = lines[-1].removeprefix("probe: ") if lines else "none"
		trap = next((line for line in run.stderr.splitlines() if "Error" in line), "")
		print(f"{model}: FAILED after the case '{last}' (exit {run.returncode}) {trap.strip()}")
	return passed


def main() -> int:
	parser = argparse.ArgumentParser(description=__doc__,
		formatter_class=argparse.RawDescriptionHelpFormatter)
	parser.add_argument("--node", default=shutil.which("node"))
	parser.add_argument("--without-fix", action="store_true",
		help="leave out the workaround, and only report")
	args = parser.parse_args()
	if not shutil.which("emcmake"):
		parser.error("activate the Emscripten SDK first (emsdk_env.sh)")
	if not args.node:
		parser.error("node was not found")

	repo = Path(__file__).resolve().parents[2]
	with tempfile.TemporaryDirectory(prefix="luanti-wasm-exceptions-") as temporary:
		directory = Path(temporary)
		(directory / "CMakeLists.txt").write_text(PROJECT.format(repo=repo.as_posix()))
		results = [run_model(args.node, directory, model, not args.without_fix)
			for model in ("js", "native")]
	return 0 if all(results) or args.without_fix else 1


if __name__ == "__main__":
	raise SystemExit(main())
