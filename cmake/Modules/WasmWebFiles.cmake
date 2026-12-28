# Luanti
# SPDX-License-Identifier: LGPL-2.1-or-later
# Copyright (C) 2026 The Luanti Contributors

# The files that make up the web client, written down once. src/CMakeLists.txt
# links and copies from these lists and writes web-files.json (below) next to
# luanti.html; util/wasm/{build_packages,package_demo,deploy_1ink}.py read that
# file instead of keeping lists of their own. test_demo_tools.py checks these
# lists against client/web/shell.html and runs wasm_web_files_json() for real.
#
# Plain data and one function, so `cmake -P` can use it without a toolchain.

include_guard(GLOBAL)

# The launcher is one script per concern, loaded by client/web/shell.html in
# this order (doc/compiling/wasm-embedding.md).
set(WASM_LAUNCHER_SCRIPT_NAMES
	launcher.js
	launcher-connect.js
	launcher-library.js
	launcher-input.js
	launcher-glloss.js
	launcher-update.js
	launcher-workshop.js
	launcher-content.js
	launcher-start.js
)

# Copied verbatim from client/web/ next to the engine output.
set(WASM_STATIC_SHELL_NAMES
	launcher.css
	theater.js
	videotexture.js
	capture.js
	manifest.webmanifest
	luanti-web.svg
)

# Everything the page needs besides the asset packages, which the service
# worker precaches and the manifest hashes. launcher-config.js is the
# deployment's own (LUANTI_WEB_LAUNCHER_CONFIG) and not copied from the tree.
set(WASM_SHELL_FILE_NAMES
	luanti.html luanti.js luanti.wasm
	${WASM_LAUNCHER_SCRIPT_NAMES}
	launcher.css launcher-config.js theater.js videotexture.js capture.js
	manifest.webmanifest luanti-web.svg
)
# The mod workshop: copied from client/web/ like the static files, except for
# lua-api.json, which build_lua_api.py makes from doc/lua_api.md. The page
# downloads these when the workshop opens, never at startup, so they are not
# shell files: a release ships them, but neither the manifest nor the service
# worker's precache lists them.
set(WASM_WORKSHOP_STATIC_NAMES
	workshop/workshop.js
	workshop/workshop.css
	workshop/editor.js
	workshop/mods.js
	workshop/templates.js
	workshop/codemirror.js
)
set(WASM_WORKSHOP_API_NAME workshop/lua-api.json)
# "Get more games" (ContentDB), downloaded on the same terms.
set(WASM_CONTENT_NAMES
	content/library.js
	content/panel.js
	content/content.css
)
# Present on some builds only.
set(WASM_SHELL_OPTIONAL_NAMES luanti.worker.js)
# Stamped with the build id by build_packages.py; the page's service worker.
set(WASM_SERVICE_WORKER_NAME service-worker.js)

# "a", "b" -> ["a", "b"]
function(_wasm_json_array out)
	set(quoted "")
	foreach(item IN LISTS ARGN)
		list(APPEND quoted "\"${item}\"")
	endforeach()
	string(JOIN ", " joined ${quoted})
	set(${out} "[${joined}]" PARENT_SCOPE)
endfunction()

# The content of web-files.json.
function(wasm_web_files_json out)
	_wasm_json_array(launcher ${WASM_LAUNCHER_SCRIPT_NAMES})
	_wasm_json_array(shell ${WASM_SHELL_FILE_NAMES})
	_wasm_json_array(optional ${WASM_SHELL_OPTIONAL_NAMES})
	_wasm_json_array(on_demand ${WASM_WORKSHOP_STATIC_NAMES} ${WASM_WORKSHOP_API_NAME}
		${WASM_CONTENT_NAMES})
	set(${out} "{
	\"schema\": 1,
	\"launcherScripts\": ${launcher},
	\"shell\": ${shell},
	\"shellOptional\": ${optional},
	\"onDemand\": ${on_demand},
	\"serviceWorker\": \"${WASM_SERVICE_WORKER_NAME}\"
}
" PARENT_SCOPE)
endfunction()
