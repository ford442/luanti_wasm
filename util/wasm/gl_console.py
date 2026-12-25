# Luanti
# SPDX-License-Identifier: LGPL-2.1-or-later
# Copyright (C) 2026 The Luanti Contributors
"""The console check shared by the browser tests that draw a world.

A draw that reads past its buffers does not stop the page: the browser skips
it and writes a warning. Those lines were in the logs of passing tests for as
long as proxied GL calls could return early (wasm_porting.md, "Proxied calls
that returned early"), so they fail a test now.
"""

from __future__ import annotations

from collections.abc import Iterable

DRAW_ERRORS = (
	# Chrome: the draw needs more vertices or indices than were uploaded.
	"Insufficient buffer size",
	# Chrome: an attribute was set up without a buffer (object name 0).
	"no ARRAY_BUFFER is bound",
	# The driver's own check, with ?checkdraws=1 (irr/src/OpenGL/Driver.cpp).
	"draw past the end of a buffer",
)


def check_draws(console: Iterable[str]) -> None:
	"""Fail if a console line says that a draw did not have its data."""
	bad = [line[:300] for line in console if any(mark in line for mark in DRAW_ERRORS)]
	assert not bad, f"{len(bad)} draw(s) without their data: {bad[:8]}"
