// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

// Shared by the two files of util/wasm/test_wasm_exceptions.py's probe: a
// thread_local like the engine's log streams, defined in one file and used in
// the other, whose initialisation the compiler cannot fold away.

#pragma once

#include <stdexcept>

struct Stream {
	Stream();
	int lines;
};

extern thread_local Stream stream;

void thrower(const char *what);
