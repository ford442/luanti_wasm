# Luanti
# SPDX-License-Identifier: LGPL-2.1-or-later
# Copyright (C) 2026 The Luanti Contributors
"""Which files make up a generated web client: reads the build's web-files.json.

The lists are written once, in cmake/Modules/WasmWebFiles.cmake. The build
generates web-files.json from them next to luanti.html, and the packaging and
deploy scripts read it from there rather than keeping lists of their own.
"""

from __future__ import annotations

from dataclasses import dataclass
import json
from pathlib import Path

FILE_NAME = "web-files.json"
SCHEMA = 1


class WebFilesError(Exception):
	pass


@dataclass(frozen=True)
class WebFiles:
	#: The launcher scripts, in the order shell.html loads them.
	launcher_scripts: tuple[str, ...]
	#: Every file the page needs besides the asset packages (the manifest hashes them).
	shell: tuple[str, ...]
	#: Present on some builds only.
	shell_optional: tuple[str, ...]
	#: Downloaded by the page when the player asks for it (the mod
	#: workshop, "Get more games"):
	#: shipped, but neither precached nor in asset-manifest.json.
	on_demand: tuple[str, ...]
	#: The service worker, stamped with the build id by build_packages.py.
	service_worker: str

	@property
	def required_outputs(self) -> tuple[str, ...]:
		"""The per-release files: the shell, the on-demand files and the service worker."""
		return (*self.shell, *self.on_demand, self.service_worker)


def load(directory: Path) -> WebFiles:
	"""web-files.json from a build output directory (build-wasm/bin)."""
	path = directory / FILE_NAME
	try:
		data = json.loads(path.read_text(encoding="utf-8"))
	except FileNotFoundError:
		raise WebFilesError(f"{path} is missing: it is written by the CMake build "
			"(cmake/Modules/WasmWebFiles.cmake); configure the Emscripten preset again") from None
	except json.JSONDecodeError as error:
		raise WebFilesError(f"{path} is not valid JSON: {error}") from None
	if data.get("schema") != SCHEMA:
		raise WebFilesError(f"{path} has schema {data.get('schema')!r}, expected {SCHEMA}")
	try:
		return WebFiles(
			launcher_scripts=tuple(data["launcherScripts"]),
			shell=tuple(data["shell"]),
			shell_optional=tuple(data["shellOptional"]),
			on_demand=tuple(data["onDemand"]),
			service_worker=str(data["serviceWorker"]),
		)
	except KeyError as error:
		raise WebFilesError(f"{path} lacks {error.args[0]!r}") from None
