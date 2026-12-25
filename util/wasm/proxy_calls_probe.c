// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

// Does a synchronous proxied call always run before it returns? Built and run
// by util/wasm/test_proxy_calls.py; see cmake/Modules/WasmProxyWaitFix.cmake.

#include <emscripten.h>
#include <emscripten/stack.h>
#include <emscripten/threading.h>
#include <limits.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>

static _Atomic int last_run;
static _Atomic int stop;
static uintptr_t stack_top;

static void run_on_main_thread(int call)
{
	// Long enough that the caller is already asleep.
	double start = emscripten_get_now();
	while (emscripten_get_now() - start < 0.05) {
	}
	atomic_store(&last_run, call);
}

// A futex may be woken at any time by a waker that is late for an earlier wait
// on the same address. In the engine that is rare enough to need minutes of
// play; here every address the call record can be at is woken all the time.
static void *wake_stack(void *arg)
{
	(void)arg;
	while (!atomic_load(&stop)) {
		for (uintptr_t offset = 0; offset < 1024; offset += 4)
			emscripten_futex_wake((void *)(stack_top - offset), INT_MAX);
	}
	return NULL;
}

int main(void)
{
	stack_top = emscripten_stack_get_current() & ~(uintptr_t)3;
	pthread_t waker;
	pthread_create(&waker, NULL, wake_stack, NULL);

	int calls = 0, early = 0;
	double end = emscripten_get_now() + 1500;
	while (emscripten_get_now() < end) {
		++calls;
		emscripten_sync_run_in_main_runtime_thread(
			EM_FUNC_SIG_VI, &run_on_main_thread, calls);
		if (atomic_load(&last_run) != calls) {
			++early;
			// Let it finish before this stack is used again.
			while (atomic_load(&last_run) != calls) {
			}
		}
	}
	atomic_store(&stop, 1);
	pthread_join(waker, NULL);

	printf("probe: calls=%d early=%d\n", calls, early);
	return 0;
}
