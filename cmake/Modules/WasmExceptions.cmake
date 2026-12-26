# Luanti
# SPDX-License-Identifier: LGPL-2.1-or-later
# Copyright (C) 2026 The Luanti Contributors

# The C++ exception and setjmp/longjmp model of the WebAssembly build. Every
# object and the link have to agree, so this is the only place the flags are
# written. Lua is built as C++, so pcall and Lua errors use the model too.
#
# "js" is Emscripten's JavaScript trampolines. "native" is Wasm exception
# instructions in their legacy encoding, which more browsers have than the
# standard one and which is the only one the SDK's libpng and freetype ports
# come in (wasm_porting.md, "Exception model").
#
# util/wasm/test_wasm_exceptions.py builds a probe with this module and runs it.

include_guard(GLOBAL)

# Off only to see whether an SDK still needs the workaround below.
option(WASM_CATCH_BLOCK_FIX "Work around the SDK's miscompiled catch blocks" ON)

# wasm_use_exception_model(js|native): for every target of the calling directory
# and below.
function(wasm_use_exception_model model)
	if(model STREQUAL "js")
		add_compile_options(-fexceptions)
		add_link_options(-fexceptions)
		return()
	endif()
	if(NOT model STREQUAL "native")
		message(FATAL_ERROR "WASM_EXCEPTIONS must be js or native, not '${model}'")
	endif()

	set(flags -fwasm-exceptions -sSUPPORT_LONGJMP=wasm -sWASM_LEGACY_EXCEPTIONS=1)
	add_compile_options(${flags})
	add_link_options(${flags})

	# The clang of Emscripten 6.0.3 replaces the call that initialises an extern
	# thread_local with "unreachable" when it sits in a catch block or in a
	# destructor run by unwinding. Luanti's log streams are such variables, so
	# the engine trapped in the first catch block that logged. 7.0.5 does not do
	# this. The option keeps LLVM's WinEHPrepare pass (which also prepares Wasm
	# exceptions) from removing calls it takes to be implausible there; the
	# second line is for code that LTO generates at link time.
	if(WASM_CATCH_BLOCK_FIX AND EMSCRIPTEN_VERSION VERSION_LESS "7.0.5")
		add_compile_options("SHELL:-mllvm -disable-cleanups")
		add_link_options("SHELL:-Wl,-mllvm,-disable-cleanups")
	endif()
endfunction()
