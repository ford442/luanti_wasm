#!/usr/bin/env python3
# Luanti
# SPDX-License-Identifier: LGPL-2.1-or-later
# Copyright (C) 2026 The Luanti Contributors
"""Check that a generated client uses one exception model throughout.

A library compiled for the other model than the link (JavaScript trampolines
against Wasm exception instructions, -DWASM_EXCEPTIONS) does not always fail
the link; it can leave calls that only break when something is thrown. Every
such object pulls the glue of its model into luanti.js, so the glue is what is
checked, against the model the build says it was configured with::

	python3 util/wasm/check_exception_model.py build-wasm/bin/luanti.js
"""

from __future__ import annotations

import argparse
from pathlib import Path
import re
import sys

# What only JavaScript exception handling or JavaScript setjmp/longjmp puts in
# the glue: the call trampolines, the catch matcher and the longjmp throw.
JS_MODEL = {
	"invoke_ trampoline": r"\bfunction invoke_\w+\(",
	"C++ catch matcher": r"\b___cxa_find_matching_catch",
	"longjmp through JavaScript": r"\b__emscripten_throw_longjmp\b",
}


def declared_model(glue: str) -> str | None:
	"""The value client/web/build-info.js.in recorded in the glue."""
	match = re.search(r'["\']?exceptions["\']?\s*:\s*["\'](js|native)["\']', glue)
	return match.group(1) if match else None


def problems(glue: str) -> list[str]:
	model = declared_model(glue)
	if model is None:
		return ["the glue does not say which exception model it was built with"]
	found = [name for name, pattern in JS_MODEL.items() if re.search(pattern, glue)]
	if model == "native" and found:
		return [f"built for native exceptions, but the glue has: {', '.join(found)}"]
	if model == "js" and "invoke_ trampoline" not in found:
		return ["built for JavaScript exceptions, but the glue has no invoke_ trampolines"]
	return []


def main() -> int:
	parser = argparse.ArgumentParser(description=__doc__,
		formatter_class=argparse.RawDescriptionHelpFormatter)
	parser.add_argument("glue", type=Path, help="the generated luanti.js")
	args = parser.parse_args()
	glue = args.glue.read_text(encoding="utf-8")
	failed = problems(glue)
	for problem in failed:
		print(f"{args.glue}: {problem}", file=sys.stderr)
	if not failed:
		print(f"{args.glue}: {declared_model(glue)} exceptions throughout")
	return 1 if failed else 0


if __name__ == "__main__":
	raise SystemExit(main())
