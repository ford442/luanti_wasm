#!/usr/bin/env python3
# Luanti
# SPDX-License-Identifier: LGPL-2.1-or-later
# Copyright (C) 2026 The Luanti Contributors
"""Generate the mod workshop's autocompletion index from doc/lua_api.md.

Every documented function (`core.*`, `vector.*` and the additions to Lua's own
tables) is a list item whose first code span is its signature. This writes
them as `{"schema": 1, "functions": [{"name", "signature", "info"}]}`, which
client/web/workshop/editor.js loads when the workshop opens. The WASM build
runs it (src/CMakeLists.txt, target luanti_packages) into
<build>/bin/workshop/lua-api.json; nothing generated is committed.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import re

ITEM = re.compile(r"^(\s*)[*-]\s+(.*)$")
SPAN = re.compile(r"`([^`]+)`")
FUNCTION = re.compile(r"^([a-zA-Z_]\w*(?:\.\w+)+)\s*\(")
INFO_LIMIT = 280


def list_items(markdown: str) -> list[str]:
	"""Each list item with its wrapped lines and nested items joined by newlines."""
	lines = markdown.splitlines()
	items = []
	fenced = False
	for index, line in enumerate(lines):
		if line.lstrip().startswith("```"):
			fenced = not fenced
		match = None if fenced else ITEM.match(line)
		if not match:
			continue
		indent = len(match.group(1))
		text = [match.group(2)]
		for following in lines[index + 1:]:
			if not following.strip() or len(following) - len(following.lstrip()) <= indent:
				break
			text.append(following.strip())
		items.append("\n".join(text))
	return items


def summary(text: str) -> str:
	"""The item's prose after the signature, as one plain, capped line."""
	text = re.sub(r"\n[*-]\s+", "\n", text).replace("`", "")
	text = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", text)
	text = re.sub(r"\s+", " ", text).lstrip(" :").strip()
	if len(text) <= INFO_LIMIT:
		return text
	return text[:INFO_LIMIT].rsplit(" ", 1)[0].rstrip(" ,.;:") + "…"


def parse(markdown: str) -> list[dict[str, str]]:
	functions: dict[str, dict[str, str]] = {}
	for item in list_items(markdown):
		span = SPAN.match(item)
		if not span:
			continue
		signature = re.sub(r"\s+", " ", span.group(1)).strip()
		match = FUNCTION.match(signature)
		# The first description wins; later mentions are cross references.
		if match and match.group(1) not in functions:
			functions[match.group(1)] = {"name": match.group(1), "signature": signature,
				"info": summary(item[span.end():])}
	return [functions[name] for name in sorted(functions)]


def main() -> int:
	parser = argparse.ArgumentParser(description=__doc__,
		formatter_class=argparse.RawDescriptionHelpFormatter)
	parser.add_argument("--source", type=Path,
		default=Path(__file__).resolve().parents[2] / "doc/lua_api.md")
	parser.add_argument("--output", type=Path, required=True)
	args = parser.parse_args()
	functions = parse(args.source.read_text(encoding="utf-8"))
	if not functions:
		parser.error(f"no functions found in {args.source}")
	text = json.dumps({"schema": 1, "functions": functions}, ensure_ascii=False,
		separators=(",", ":")) + "\n"
	args.output.parent.mkdir(parents=True, exist_ok=True)
	if not args.output.is_file() or args.output.read_text(encoding="utf-8") != text:
		args.output.write_text(text, encoding="utf-8")
	print(f"  {args.output.name}: {len(functions)} functions from {args.source.name}")
	return 0


if __name__ == "__main__":
	raise SystemExit(main())
