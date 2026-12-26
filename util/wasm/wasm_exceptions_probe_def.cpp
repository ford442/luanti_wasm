// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

#include "wasm_exceptions_probe.h"
#include <cstdlib>

Stream::Stream() : lines(std::atoi("40")) {}

thread_local Stream stream;

void thrower(const char *what)
{
	throw std::runtime_error(what);
}
