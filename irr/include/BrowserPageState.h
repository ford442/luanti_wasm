// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

#pragma once

#ifdef __EMSCRIPTEN__
namespace irr {

// Bitmask shared with audio_unlock.js; several contexts may have different states.
enum BrowserAudioState {
	BROWSER_AUDIO_UNKNOWN = 1,
	BROWSER_AUDIO_NONE = 2,
	BROWSER_AUDIO_RUNNING = 4,
	BROWSER_AUDIO_SUSPENDED = 8,
	BROWSER_AUDIO_INTERRUPTED = 16,
	BROWSER_AUDIO_CLOSED = 32,
};

int getBrowserAudioState();

} // namespace irr
#endif
