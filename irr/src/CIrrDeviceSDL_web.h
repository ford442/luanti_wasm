// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

// What CIrrDeviceSDL.cpp needs from CIrrDeviceSDL_web.cpp besides the web-only
// members declared in CIrrDeviceSDL.h.

#pragma once

#ifdef _IRR_EMSCRIPTEN_PLATFORM_

#include "irrTypes.h"
#include "rect.h"

//! Show or hide the page's text field over `area` (launcher-input.js).
void showWebTextField(bool show, const core::rect<s32> &area);

//! document.hidden, as the page last published it.
bool browserPageHidden();

//! console.error() and alert(): a worker has no SDL message box.
void showBrowserErrorMessageBox(const char *title, const char *message);

#endif
