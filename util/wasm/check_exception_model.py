#!/usr/bin/env python3
# Luanti
# SPDX-License-Identifier: LGPL-2.1-or-later
# Copyright (C) 2026 The Luanti Contributors
"""Check that a finished web build uses one exception model throughout.

-DWASM_EXCEPTIONS=js|native picks how C++ exceptions and C setjmp/longjmp work
(wasm_porting.md, "Exception model"). The two must not be mixed, and not every
mix fails the link: a C++ file compiled without the model's flag builds, and
its catch blocks are never reached. So, for the build directory given:

1. every compile command carries the model's flags and none of the other's;
2. no library named in the CMake cache (the ports and libzip, which the build
   did not compile itself) refers to the other model's runtime;
3. the linked client has the model's glue and none of the other's: JavaScript
   exceptions are invoke_* wrappers in luanti.js, native ones are a tag
   section in luanti.wasm;
4. native only, two things clang 23 (Emscripten 6.0.3) gets wrong without a
   warning, found by compiling every C++ source again, to LLVM IR:
   - a call in a catch handler or cleanup that the backend would discard. A
     call inside a Wasm funclet must say which funclet it is in; one that does
     not becomes `unreachable` and traps when reached. clang leaves that out of
     the call that initializes a thread_local;
   - destructors in a function that calls setjmp. A longjmp is a Wasm
     exception there, so the function's own cleanups run on the way past and
     again when it returns, which frees things twice.

Run after a build:

  python3 util/wasm/check_exception_model.py build-wasm

llvm-nm is taken from the SDK the build was configured with. An LTO build also
optimizes at link time, which step 4 cannot see.
"""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import sys
import tempfile

from memory_import import _leb

# What the compiler leaves in an object for each model (undefined symbols).
JS_ONLY = re.compile(r"^(invoke_[a-z]+|__invoke_\w+|__cxa_find_matching_catch\w*|"
	r"__resumeException|llvm_eh_typeid_for|emscripten_longjmp|getTempRet0)$")
NATIVE_ONLY = re.compile(r"^(__cpp_exception|__c_longjmp|__wasm_longjmp|"
	r"_Unwind_CallPersonality|__gxx_wasm_personality_v0)$")

NATIVE_FLAGS = ("-fwasm-exceptions", "-sSUPPORT_LONGJMP=wasm", "-sWASM_LEGACY_EXCEPTIONS=1")
JS_FLAGS = ("-fexceptions",)

TAG_SECTION = 13

# Textual LLVM IR.
IR_NAME = r'(?:"[^"]*"|[-a-zA-Z$._0-9]+)'
IR_LABEL = re.compile(rf"^({IR_NAME}):")
IR_SUCCESSOR = re.compile(rf"label %({IR_NAME})")
IR_TERMINATOR = re.compile(
	rf"^(?:%{IR_NAME} = )?(br|switch|invoke|catchswitch|catchret|cleanupret|callbr|indirectbr)\b")
IR_PAD = re.compile(rf"^(%{IR_NAME}) = (catchswitch|catchpad|cleanuppad) within (none|%{IR_NAME})")
IR_RETURN = re.compile(rf"^(?:catchret|cleanupret) from (%{IR_NAME})")
IR_CALL = re.compile(rf"^(?:%{IR_NAME} = )?(?:tail |musttail |notail )?(?:call|invoke)\b")
IR_CALLEE = re.compile(rf"([@%]{IR_NAME})\(")
IR_UNWIND = re.compile(rf"unwind label %({IR_NAME})")
IR_CONSTRUCTOR = re.compile(r'^@"?_ZN.*C[12]E')
IR_SETJMP = re.compile(r"\b(?:call|invoke)\b[^@]*@(?:_|sig|__sig)?setjmp\(")


def cache_entries(build: Path) -> dict[str, str]:
	entries = {}
	for line in (build / "CMakeCache.txt").read_text().splitlines():
		match = re.match(r"([A-Za-z0-9_\-]+):[A-Z]+=(.*)", line)
		if match:
			entries[match.group(1)] = match.group(2)
	return entries


def compile_commands(build: Path) -> list[tuple[str, list[str]]]:
	"""(source file, compiler argument list) of everything the build compiles."""
	database = build / "compile_commands.json"
	if not database.exists():
		raise SystemExit(f"check_exception_model: {database} is missing; configure the build again")
	return [(command["file"], command.get("arguments") or shlex.split(command["command"]))
		for command in json.loads(database.read_text())]


def check_commands(commands: list[tuple[str, list[str]]], model: str) -> list[str]:
	wanted, unwanted = (NATIVE_FLAGS, JS_FLAGS) if model == "native" else (JS_FLAGS, NATIVE_FLAGS)
	problems = []
	for source, arguments in commands:
		missing = [flag for flag in wanted if flag not in arguments]
		present = [flag for flag in unwanted if flag in arguments]
		if missing or present:
			problems.append(f"{source}: missing {missing}, has {present}")
	print(f"  {len(commands)} compile commands")
	return problems


def check_libraries(cache: dict[str, str], compiler: str, model: str) -> list[str]:
	other = JS_ONLY if model == "native" else NATIVE_ONLY
	# <sdk>/upstream/emscripten/emcc -> <sdk>/upstream/bin/llvm-nm
	llvm_nm = Path(compiler).parent.parent / "bin" / "llvm-nm"
	# FindFreetype leaves FREETYPE_LIBRARY_RELEASE from an earlier configure
	# behind, unused, once FREETYPE_LIBRARY is set.
	libraries = sorted({value for key, value in cache.items()
		if re.search(r"_LIBRARY(_RELEASE)?$|^pkgcfg_lib_", key) and value.endswith(".a")
		and not (key.endswith("_RELEASE") and key.removesuffix("_RELEASE") in cache)
		and Path(value).is_file()})
	problems = []
	for library in libraries:
		listing = subprocess.run([str(llvm_nm), "--undefined-only", "--format=just-symbols", library],
			check=True, capture_output=True, text=True).stdout
		found = sorted({name for name in listing.split() if other.match(name)})
		if found:
			problems.append(f"{library} is built for the other model: {', '.join(found[:6])}")
	print(f"  {len(libraries)} prebuilt libraries: {', '.join(Path(name).name for name in libraries)}")
	if not libraries:
		problems.append("no prebuilt libraries found in CMakeCache.txt")
	return problems


def sections(data: bytes) -> list[int]:
	if data[:8] != b"\0asm\x01\0\0\0":
		raise ValueError("not a WebAssembly binary")
	found, position = [], 8
	while position < len(data):
		found.append(data[position])
		size, position = _leb(data, position + 1)
		position += size
	return found


def check_linked(build: Path, model: str) -> list[str]:
	glue = (build / "bin" / "luanti.js").read_text(errors="replace")
	wrappers = len(set(re.findall(r"\binvoke_[a-z]+\b", glue)))
	tags = TAG_SECTION in sections((build / "bin" / "luanti.wasm").read_bytes())
	print(f"  luanti.js has {wrappers} invoke_ wrappers, luanti.wasm "
		f"{'has' if tags else 'has no'} tag section")
	if model == "native":
		problems = []
		if wrappers:
			problems.append("luanti.js still has JavaScript exception or longjmp wrappers")
		if not tags:
			problems.append("luanti.wasm has no tag section: nothing was built with Wasm exceptions")
		return problems
	problems = []
	if not wrappers:
		problems.append("luanti.js has no invoke_ wrappers: nothing was built with -fexceptions")
	if tags:
		problems.append("luanti.wasm has a tag section: something was built with Wasm exceptions")
	return problems


def _discarded_in(blocks: dict[str, list[str]], entry: str) -> list[str]:
	"""Callees that LLVM's WinEHPrepare would remove from one function."""
	# token -> (kind, parent token) and block -> the funclet it starts
	pads: dict[str, tuple[str, str]] = {}
	starts: dict[str, str] = {}
	for label, instructions in blocks.items():
		for instruction in instructions:
			match = IR_PAD.match(instruction)
			if match:
				token, kind, parent = match.groups()
				pads[token] = (kind, parent)
				if kind != "catchswitch":
					starts[label] = token
	# colorEHFunclets: which funclets each block runs in ("none" is the body).
	colors: dict[str, set[str]] = {}
	pending = [(entry, "none")]
	while pending:
		label, color = pending.pop()
		color = starts.get(label, color)
		if color in colors.setdefault(label, set()):
			continue
		colors[label].add(color)
		terminator = blocks[label][-1] if blocks[label] else ""
		if not IR_TERMINATOR.match(terminator):
			continue
		returned = IR_RETURN.match(terminator)
		if returned:
			kind, parent = pads[returned.group(1)]
			color = pads[parent][1] if kind == "catchpad" else parent
		pending.extend((successor, color) for successor in IR_SUCCESSOR.findall(terminator))
	discarded = []
	for label, funclets in colors.items():
		for instruction in blocks[label]:
			if not IR_CALL.match(instruction) or " asm " in instruction:
				continue
			callee = IR_CALLEE.search(instruction)
			name = callee.group(1) if callee else "?"
			if name.startswith("@llvm."):
				continue
			if any(color != "none" and f'"funclet"(token {color})' not in instruction
					for color in funclets):
				discarded.append(name)
	return discarded


def functions(ir: str):
	"""(define line, name, instructions by block label, entry label) of each."""
	function = None
	blocks: dict[str, list[str]] = {}
	define = label = ""
	for line in ir.splitlines():
		if line.startswith("define "):
			name = IR_CALLEE.search(line)
			function = name.group(1) if name else None
			define, blocks, label = line, {"": []}, ""
		elif function is None:
			continue
		elif line == "}":
			# The entry block has a label only if it has a name.
			entry = "" if blocks[""] else next(name for name in blocks if name)
			yield define, function, blocks, entry
			function = None
		elif IR_LABEL.match(line):
			label = IR_LABEL.match(line).group(1)
			blocks[label] = []
		elif line.startswith(("    ", "  ]")) and blocks[label]:
			# The rest of a switch or an invoke.
			blocks[label][-1] += " " + line.strip()
		elif line.startswith("  ") and not line.startswith("  #"):
			blocks[label].append(line.strip())


def discarded_calls(ir: str) -> list[tuple[str, str]]:
	"""(function, callee) of every call that would become `unreachable`."""
	return [(function, callee)
		for define, function, blocks, entry in functions(ir)
		if "__gxx_wasm_personality_v0" in define
		for callee in _discarded_in(blocks, entry)]


def _unwinds_into_cleanup(blocks: dict[str, list[str]]) -> bool:
	"""Whether a call that could longjmp has a destructor run on its way out."""
	cleanups: set[str] = set()
	# catchswitch block -> where an exception that it does not catch goes next
	passed_on: dict[str, str] = {}
	invokes: list[tuple[str, str]] = []
	for label, instructions in blocks.items():
		for instruction in instructions:
			pad = IR_PAD.match(instruction)
			unwind = IR_UNWIND.search(instruction)
			if pad and pad.group(2) == "cleanuppad":
				cleanups.add(label)
			elif pad and pad.group(2) == "catchswitch" and unwind:
				passed_on[label] = unwind.group(1)
			elif unwind and IR_CALL.match(instruction):
				callee = IR_CALLEE.search(instruction)
				invokes.append((callee.group(1) if callee else "?", unwind.group(1)))
	for callee, label in invokes:
		while label in passed_on:
			label = passed_on[label]
		# A constructor cannot longjmp; its cleanup only undoes a `new`.
		if label in cleanups and not IR_CONSTRUCTOR.match(callee):
			return True
	return False


def setjmp_with_cleanups(ir: str) -> list[str]:
	"""Functions that call setjmp and run destructors when it returns by longjmp."""
	return [function for _, function, blocks, _ in functions(ir)
		if any(IR_SETJMP.search(instruction) for block in blocks.values() for instruction in block)
		and _unwinds_into_cleanup(blocks)]


def check_ir(build: Path) -> list[str]:
	jobs = []
	for command in json.loads((build / "compile_commands.json").read_text()):
		arguments = command.get("arguments") or shlex.split(command["command"])
		if arguments[0].endswith("++"):
			jobs.append((command["file"], command["directory"], arguments))

	def scan(job: tuple[str, str, list[str]]) -> tuple[list[str], list[str]]:
		source, directory, arguments = job
		arguments = [argument for argument in arguments if argument != "-c"]
		with tempfile.TemporaryDirectory() as temporary:
			output = Path(temporary) / "out.ll"
			arguments[arguments.index("-o") + 1] = str(output)
			run = subprocess.run(arguments + ["-emit-llvm", "-S"], cwd=directory,
				capture_output=True, text=True, errors="replace")
			if run.returncode != 0:
				raise SystemExit(f"check_exception_model: cannot compile {source} again. Run "
					f"this with the environment of the build (emsdk_env.sh).\n{run.stderr[-3000:]}")
			ir = output.read_text(errors="replace")
		return (
			[f"{source}: {function} calls {callee} inside a handler without its funclet"
				for function, callee in discarded_calls(ir)],
			[f"{source}: {function} calls setjmp and has destructors, which would run twice"
				for function in setjmp_with_cleanups(ir)])

	with ThreadPoolExecutor(os.cpu_count()) as pool:
		results = list(pool.map(scan, jobs))
	discarded = [problem for result in results for problem in result[0]]
	twice = [problem for result in results for problem in result[1]]
	print(f"  {len(jobs)} C++ sources compiled to IR: {len(discarded)} calls in a handler would be "
		f"discarded, {len(twice)} setjmp functions have destructors")
	return discarded + twice


def main() -> int:
	parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
	parser.add_argument("build", nargs="?", default="build-wasm", type=Path)
	args = parser.parse_args()
	cache = cache_entries(args.build)
	model = cache.get("WASM_EXCEPTIONS", "")
	if model not in ("js", "native"):
		print(f"check_exception_model: {args.build} has no WASM_EXCEPTIONS setting", file=sys.stderr)
		return 1
	print(f"exception model of {args.build}: {model}")
	commands = compile_commands(args.build)
	problems = check_commands(commands, model) \
		+ check_libraries(cache, commands[0][1][0], model) \
		+ check_linked(args.build, model)
	if model == "native":
		problems += check_ir(args.build)
	for problem in problems[:20]:
		print(f"check_exception_model: {problem}", file=sys.stderr)
	if problems:
		print(f"check_exception_model: {len(problems)} problem(s)", file=sys.stderr)
		return 1
	print("  one exception model throughout")
	return 0


if __name__ == "__main__":
	raise SystemExit(main())
