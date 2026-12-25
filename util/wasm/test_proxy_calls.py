#!/usr/bin/env python3
# Luanti
# SPDX-License-Identifier: LGPL-2.1-or-later
# Copyright (C) 2026 The Luanti Contributors
"""Check that a synchronous proxied call has run by the time it returns.

Emscripten 6.0.0 to 6.0.10 return early on a stray futex wake-up, which
corrupted memory in the proxied render mode (wasm_porting.md, "Proxied calls
that returned early"). This builds util/wasm/proxy_calls_probe.c with the
module that corrects it, cmake/Modules/WasmProxyWaitFix.cmake, and runs it in
Chrome. It needs an active Emscripten SDK but no engine build, and takes a few
seconds::

	python3 util/wasm/test_proxy_calls.py --browser "$(command -v google-chrome)"

``--without-fix`` builds the probe with the SDK as it is and prints what
happens, to see whether a new SDK still needs the module.
"""

from __future__ import annotations

import argparse
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import threading

from playwright.sync_api import sync_playwright

from serve import create_server

PROJECT = """cmake_minimum_required(VERSION 3.12)
project(proxy_calls_probe C)
add_executable(probe {repo}/util/wasm/proxy_calls_probe.c)
target_compile_options(probe PRIVATE -pthread)
target_link_options(probe PRIVATE -pthread -sPROXY_TO_PTHREAD=1
	-sPTHREAD_POOL_SIZE=3 -sEXIT_RUNTIME=0 -sENVIRONMENT=web,worker)
set_target_properties(probe PROPERTIES SUFFIX ".html")
if(WITH_FIX)
	include({repo}/cmake/Modules/WasmProxyWaitFix.cmake)
	wasm_fix_proxy_wait(probe)
endif()
"""


def main() -> int:
	parser = argparse.ArgumentParser(description=__doc__,
		formatter_class=argparse.RawDescriptionHelpFormatter)
	parser.add_argument("--browser", default=shutil.which("google-chrome"))
	parser.add_argument("--without-fix", action="store_true",
		help="use the SDK as it is, and only report")
	args = parser.parse_args()
	if not shutil.which("emcmake"):
		parser.error("activate the Emscripten SDK first (emsdk_env.sh)")
	if not args.browser:
		parser.error("Google Chrome was not found")

	repo = Path(__file__).resolve().parents[2]
	with tempfile.TemporaryDirectory(prefix="luanti-proxy-calls-") as directory:
		source = Path(directory)
		build = source / "build"
		(source / "CMakeLists.txt").write_text(PROJECT.format(repo=repo.as_posix()))
		subprocess.run(["emcmake", "cmake", "-S", str(source), "-B", str(build),
			"-DCMAKE_BUILD_TYPE=Release",
			f"-DWITH_FIX={'OFF' if args.without_fix else 'ON'}"],
			check=True, stdout=subprocess.DEVNULL)
		subprocess.run(["cmake", "--build", str(build)],
			check=True, stdout=subprocess.DEVNULL)

		with create_server(build, "127.0.0.1", 0, quiet=True) as server:
			threading.Thread(target=server.serve_forever, daemon=True).start()
			try:
				with sync_playwright() as playwright:
					browser = playwright.chromium.launch(
						executable_path=args.browser, args=["--no-sandbox"])
					page = browser.new_page()
					with page.expect_console_message(
							lambda message: message.text.startswith("probe: "),
							timeout=60_000) as result:
						page.goto(f"http://127.0.0.1:{server.server_address[1]}/probe.html")
					calls, early = map(int, re.findall(r"\d+", result.value.text))
					browser.close()
			finally:
				server.shutdown()

	print(f"{calls} synchronous proxied calls, {early} returned before they had run")
	assert calls > 100
	assert early == 0 or args.without_fix
	return 0


if __name__ == "__main__":
	raise SystemExit(main())
