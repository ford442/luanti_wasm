// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

// Run by util/wasm/test_wasm_exceptions.py: what the engine needs from the
// exception model, on the main thread and on a pthread. Each case prints its
// name when it has passed; a miscompiled one traps.

#include "wasm_exceptions_probe.h"
#include <csetjmp>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <exception>
#include <string>
#include <thread>

namespace {

void expect(bool ok, const char *what)
{
	if (!ok) {
		std::printf("probe: FAILED %s\n", what);
		std::fflush(stdout);
		std::abort();
	}
}

// A destructor that logs, as one run by unwinding may.
struct LogsOnDestruction {
	~LogsOnDestruction() { stream.lines++; }
};

__attribute__((noinline)) void unwind_through_destructor()
{
	LogsOnDestruction logs;
	thrower("through a destructor");
}

jmp_buf jump;

__attribute__((noinline)) void jump_back()
{
	std::longjmp(jump, 1);
}

void cases(const char *where)
{
	try {
		thrower("in a catch block");
	} catch (const std::runtime_error &e) {
		stream.lines++;
		expect(!std::strcmp(e.what(), "in a catch block"), "message");
	}
	std::printf("probe: %s thread_local in catch\n", where);

	try {
		unwind_through_destructor();
	} catch (const std::exception &) {
	}
	expect(stream.lines == 42, "destructor ran once");
	std::printf("probe: %s thread_local in unwinding\n", where);

	// Lua's pcall and error are exactly this: catch (...) and a thrown pointer.
	static int payload = 7;
	try {
		try {
			throw &payload;
		} catch (...) {
			stream.lines++;
			throw;
		}
	} catch (int *value) {
		expect(*value == 7, "payload");
	}
	std::printf("probe: %s rethrow\n", where);

	if (setjmp(jump) == 0) {
		try {
			jump_back();
		} catch (...) {
			expect(false, "catch (...) must not catch longjmp");
		}
	}
	std::printf("probe: %s longjmp\n", where);
}

} // namespace

int main()
{
	cases("main");
	std::exception_ptr carried;
	std::thread([&] {
		cases("thread");
		try {
			thrower("carried across");
		} catch (...) {
			carried = std::current_exception();
		}
	}).join();
	try {
		std::rethrow_exception(carried);
	} catch (const std::exception &e) {
		stream.lines++;
		expect(!std::strcmp(e.what(), "carried across"), "exception_ptr");
	}
	std::printf("probe: exception_ptr across threads\n");
	std::printf("probe: passed\n");
}
