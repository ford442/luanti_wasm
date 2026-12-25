# Luanti
# SPDX-License-Identifier: LGPL-2.1-or-later
# Copyright (C) 2026 The Luanti Contributors

# Backport of https://github.com/emscripten-core/emscripten/pull/27755 for the
# Emscripten releases that need it: 6.0.0 to 6.0.10. The pinned SDK is one.
#
# emscripten_sync_run_in_main_runtime_thread(), which every synchronous GL call
# goes through when the context is on the browser main thread, puts its call
# record on the caller's stack and waits on a futex in it. In those releases
# the wait ends at the first wake-up, whether or not the call has run. A late
# wake for the previous call, whose record was at the same address, is enough.
# The caller then goes on without its result (glGenBuffers() leaves the name
# 0) and reuses the stack that the main thread is still going to read a
# function pointer and arguments from. wasm_porting.md, "Proxied calls that
# returned early", has the evidence.
#
# The fix is the SDK's own source with the wait loop corrected, linked as an
# object, so the linker never takes the archive's copy. Remove this module once
# the pinned SDK is 6.0.11 or later.
#
# util/wasm/test_proxy_calls.py builds a probe with this module and runs it.

include_guard(GLOBAL)

# wasm_fix_proxy_wait(<target>)
function(wasm_fix_proxy_wait target)
	if(EMSCRIPTEN_VERSION VERSION_LESS "6.0.0" OR
			EMSCRIPTEN_VERSION VERSION_GREATER_EQUAL "6.0.11")
		return()
	endif()

	set(system_lib "${EMSCRIPTEN_ROOT_PATH}/system/lib")
	set(musl "${system_lib}/libc/musl")
	set(original "${system_lib}/pthread/proxying_legacy.c")
	set(fixed "${CMAKE_CURRENT_BINARY_DIR}/emscripten_proxying_legacy.c")

	file(READ "${original}" source)
	set(loop_old "while (r == EINTR && timeoutMSecs > 0)")
	set(loop_new "while (!call->operationDone && r != ETIMEDOUT && timeoutMSecs > 0)")
	set(return_old "return r == ETIMEDOUT ? EMSCRIPTEN_RESULT_TIMED_OUT : EMSCRIPTEN_RESULT_SUCCESS")
	set(return_new "return call->operationDone ? EMSCRIPTEN_RESULT_SUCCESS : EMSCRIPTEN_RESULT_TIMED_OUT")
	foreach(part loop return)
		string(FIND "${source}" "${${part}_old}" position)
		if(position EQUAL -1)
			message(FATAL_ERROR "Emscripten ${EMSCRIPTEN_VERSION}: ${original} is not "
				"the source that cmake/Modules/WasmProxyWaitFix.cmake corrects")
		endif()
		string(REPLACE "${${part}_old}" "${${part}_new}" source "${source}")
	endforeach()
	# Only written when it changes, so configuring again does not rebuild it.
	file(CONFIGURE OUTPUT "${fixed}" CONTENT "${source}" @ONLY)

	# The include path and flags of the SDK's own libc (tools/system_libs.py).
	add_library(emscripten_proxy_fix OBJECT "${fixed}")
	target_include_directories(emscripten_proxy_fix PRIVATE
		${musl}/arch/emscripten
		${musl}/arch/generic
		${musl}/src/internal
		${musl}/src/include
		${musl}/include
		${system_lib}/libc
		${system_lib}/pthread
	)
	target_compile_definitions(emscripten_proxy_fix PRIVATE NDEBUG)
	target_compile_options(emscripten_proxy_fix PRIVATE -std=gnu99 -Os -pthread -fno-lto -w)
	target_sources(${target} PRIVATE $<TARGET_OBJECTS:emscripten_proxy_fix>)
endfunction()
