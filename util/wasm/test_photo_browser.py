#!/usr/bin/env python3
# Luanti
# SPDX-License-Identifier: LGPL-2.1-or-later
# Copyright (C) 2026 The Luanti Contributors
"""Photo mode in the browser, in both render modes and by touch.

In each render mode (`?render=proxy`, `?render=offscreen`): a new luanti_web
world, travel to the cliff's glass lip, press P, and get a PNG download that
has the canvas's size, is not blank, has no HUD on it, is named after the map
and completes the photo objective there; then record a short clip with the
page's button. Then, with a touch screen and a stand-in for navigator.share,
tap the Photo button and receive the same kind of file.

    python3 util/wasm/test_photo_browser.py --browser "$(command -v google-chrome)"
"""

from __future__ import annotations

import argparse
import base64
from pathlib import Path
import shutil
import struct
import threading
import zlib

from playwright.sync_api import Page, sync_playwright

from gl_console import check_draws
from serve import create_server
from test_first_playable import (CONFIG, format_page_error, grab_pointer,
	send_chat, sync_filesystem, wait_for_launcher, wait_for_world)

# default_privs applies when the world's player record is created, and
# /teleport needs its privilege.
CONFIG_TEXT = (
	"# written by util/wasm/test_photo_browser.py\n"
	"default_privs = interact, shout, give, settime, fly, fast, teleport\n"
)
# The final glass lip of Cliff Rim Overlook: lw_maps' origin (153, 5, -11) plus
# the objective's map-local (22, 19, 27), mods/lw_expedition/objectives.lua.
GLASS_LIP = "175,24,16"
# The middle of the hotbar in a 1280x720 canvas.
HOTBAR = {"x": 520, "y": 668, "width": 240, "height": 36}
# A browser with a share sheet that keeps what it is given.
SHARE_STAND_IN = """
window.__shared = [];
navigator.canShare = () => true;
navigator.share = async data => {
	const bytes = new Uint8Array(await data.files[0].arrayBuffer());
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	window.__shared.push({name: data.files[0].name, type: data.files[0].type,
		title: data.title, data: btoa(binary)});
};
"""
# The mean difference of two pictures in a rectangle, 0 to 255.
DIFFERENCE = """async ([a, b, rect]) => {
	const pixels = async text => {
		const blob = await (await fetch("data:image/png;base64," + text)).blob();
		const bitmap = await createImageBitmap(blob);
		const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
		context.drawImage(bitmap, 0, 0);
		return context.getImageData(rect.x, rect.y, rect.width, rect.height).data;
	};
	const first = await pixels(a), second = await pixels(b);
	let sum = 0;
	for (let i = 0; i < first.length; i += 4)
		for (let c = 0; c < 3; c++)
			sum += Math.abs(first[i + c] - second[i + c]);
	return sum / (first.length / 4 * 3);
}"""


# One frame of a recorded clip, as base64 PNG.
CLIP_FRAME = """async ([data, type]) => {
	const video = document.createElement("video");
	video.muted = true;
	video.src = URL.createObjectURL(await (await fetch(
		"data:" + type + ";base64," + data)).blob());
	await new Promise((done, failed) => { video.onloadeddata = done; video.onerror = failed; });
	await new Promise(done => { video.onseeked = done; video.currentTime = 1.5; });
	const canvas = document.createElement("canvas");
	canvas.width = video.videoWidth;
	canvas.height = video.videoHeight;
	canvas.getContext("2d").drawImage(video, 0, 0);
	return canvas.toDataURL("image/png").split(",")[1];
}"""


def difference(page: Page, first: bytes, second: bytes, rect: dict) -> float:
	return page.evaluate(DIFFERENCE, [base64.b64encode(first).decode(),
		base64.b64encode(second).decode(), rect])


def expect_hud_back(page: Page, photo: bytes) -> None:
	"""The HUD is only missing from the photo, not from the game after it."""
	page.wait_for_timeout(2000)
	after = page.locator("#canvas").screenshot()
	assert difference(page, after, photo, HOTBAR) > 8, "the hotbar did not come back"


def read_png(data: bytes) -> tuple[int, int, int]:
	"""Width, height and number of distinct colours of the engine's PNG."""
	assert data.startswith(b"\x89PNG\r\n\x1a\n"), "not a PNG"
	at, idat, size = 8, b"", None
	while at < len(data):
		length, kind = struct.unpack(">I4s", data[at:at + 8])
		body = data[at + 8:at + 8 + length]
		if kind == b"IHDR":
			size = struct.unpack(">II", body[:8])
			# The encoder drops the alpha channel of an opaque picture.
			assert body[8] == 8 and body[9] in (2, 6), "expected 8-bit RGB or RGBA"
			channels = 3 if body[9] == 2 else 4
		elif kind == b"IDAT":
			idat += body
		at += length + 12
	assert size, "no IHDR"
	width, height = size
	raw = zlib.decompress(idat)
	stride = width * channels + 1
	assert len(raw) == stride * height, "truncated image"
	colours = set()
	for y in range(0, height, 4):
		row = raw[y * stride:(y + 1) * stride]
		assert row[0] == 0, "the engine writes unfiltered rows"
		colours.update(row[x:x + 3] for x in range(1, stride, channels * 4))
	return width, height, len(colours)


def canvas_size(page: Page) -> tuple[int, int]:
	return tuple(page.evaluate("[Module.canvas.width, Module.canvas.height]"))


def check_photo(page: Page, data: bytes, name: str) -> None:
	width, height, colours = read_png(data)
	assert (width, height) == canvas_size(page), (width, height, canvas_size(page))
	assert colours > 8, f"the photo is nearly blank: {colours} colours"
	assert name.startswith("luanti-") and name.endswith(".png"), name


def start_world(page: Page, url: str, console: list[str]) -> None:
	page.goto(url, wait_until="domcontentloaded", timeout=120_000)
	wait_for_launcher(page)
	page.evaluate("text => FS.writeFile('%s', text)" % CONFIG, CONFIG_TEXT)
	sync_filesystem(page)
	page.reload(wait_until="domcontentloaded", timeout=120_000)
	wait_for_launcher(page)
	page.click("#luanti-play-button")
	wait_for_world(page, console)


def run_desktop(page: Page, url: str, console: list[str], mode: str,
		screenshots: Path | None) -> None:
	start_world(page, url, console)
	grab_pointer(page)
	render = page.evaluate("Module.luantiWebGLInfo.render")
	assert render == mode, f"asked for {mode}, got {render}"

	send_chat(page, console, f"/teleport {GLASS_LIP}", "Teleporting")
	page.wait_for_function("(Module.luantiChatLog || []).some("
		"line => line.includes('Discovered Cliff Rim Overlook'))", timeout=120_000)
	# The discovery title fades, and the map's meshes finish.
	page.wait_for_timeout(8000)

	with_hud = page.locator("#canvas").screenshot()
	with page.expect_download(timeout=60_000) as waiting:
		page.keyboard.press("p")
	download = waiting.value
	name = download.suggested_filename
	data = Path(download.path()).read_bytes()
	if screenshots:
		(screenshots / f"{mode}-photo.png").write_bytes(data)
		(screenshots / f"{mode}-screen.png").write_bytes(with_hud)
	check_photo(page, data, name)
	assert "cliff-rim-overlook" in name, f"not named after the map: {name}"
	hotbar = difference(page, with_hud, data, HOTBAR)
	assert hotbar > 8, f"the hotbar seems to be on the photo ({hotbar:.1f})"
	expect_hud_back(page, data)
	page.wait_for_function("(Module.luantiChatLog || []).some("
		"line => line.includes('Objective complete: Photograph the chasm'))",
		timeout=60_000)

	# A clip, started and stopped by the page's button.
	page.evaluate("document.exitPointerLock()")
	page.wait_for_timeout(1000)
	page.click("#luanti-clip-button")
	page.wait_for_timeout(3000)
	with page.expect_download(timeout=60_000) as waiting:
		page.click("#luanti-clip-button")
	clip = waiting.value
	recorded = Path(clip.path()).read_bytes()
	assert clip.suggested_filename.endswith((".mp4", ".webm")), clip.suggested_filename
	assert "cliff-rim-overlook" in clip.suggested_filename, clip.suggested_filename
	assert len(recorded) > 10_000, f"the clip is only {len(recorded)} bytes"
	if screenshots:
		(screenshots / f"{mode}-{clip.suggested_filename}").write_bytes(recorded)
	# The clip shows the world as the photo did (nothing moved since), and
	# not the hotbar.
	kind = "video/mp4" if clip.suggested_filename.endswith(".mp4") else "video/webm"
	frame = base64.b64decode(page.evaluate(CLIP_FRAME,
		[base64.b64encode(recorded).decode(), kind]))
	if screenshots:
		(screenshots / f"{mode}-clip-frame.png").write_bytes(frame)
	full = {"x": 0, "y": 0, "width": 1280, "height": 720}
	print(f"{mode}: clip frame differs from the photo by "
		f"{difference(page, frame, data, full):.1f}, at the hotbar by "
		f"{difference(page, frame, data, HOTBAR):.1f}")
	like_photo = difference(page, frame, data, HOTBAR)
	like_game = difference(page, frame, with_hud, HOTBAR)
	assert like_photo < like_game, (
		f"the clip has the HUD on it: {like_photo:.1f} from the photo, "
		f"{like_game:.1f} from the game")
	print(f"{mode}: photo {len(data)} bytes, clip {len(recorded)} bytes")


def run_touch(page: Page, url: str, console: list[str],
		screenshots: Path | None) -> None:
	start_world(page, url, console)
	page.wait_for_timeout(8000)
	with_hud = page.locator("#canvas").screenshot()
	page.locator("#luanti-photo-button").tap()
	page.wait_for_function("window.__shared.length === 1", timeout=60_000)
	shared = page.evaluate("window.__shared[0]")
	data = base64.b64decode(shared["data"])
	if screenshots:
		(screenshots / "touch-photo.png").write_bytes(data)
	assert shared["type"] == "image/png", shared["type"]
	check_photo(page, data, shared["name"])
	if screenshots:
		(screenshots / "touch-screen-before.png").write_bytes(with_hud)
	page.wait_for_timeout(2000)
	if screenshots:
		page.screenshot(path=str(screenshots / "touch-screen.png"))
	assert shared["title"] == "Luanti Web", shared["title"]
	print(f"touch: shared {shared['name']}, {len(data)} bytes")


def main() -> int:
	parser = argparse.ArgumentParser(description=__doc__)
	parser.add_argument("--browser", default=shutil.which("google-chrome"),
		help="browser executable Playwright should drive")
	parser.add_argument("--build", default="build-wasm")
	parser.add_argument("--screenshot-dir")
	parser.add_argument("--scenario", choices=("proxy", "offscreen", "touch"),
		action="append", help="run only these (default: all)")
	args = parser.parse_args()
	if not args.browser:
		parser.error("no browser executable was found; pass --browser")

	repo = Path(__file__).resolve().parents[2]
	output = (repo / args.build / "bin").resolve()
	if not (output / "luanti.html").exists():
		parser.error(f"generated client not found under {output}")
	screenshots = None
	if args.screenshot_dir:
		screenshots = Path(args.screenshot_dir)
		screenshots.mkdir(parents=True, exist_ok=True)

	with create_server(output, "127.0.0.1", 0, quiet=True) as server:
		thread = threading.Thread(target=server.serve_forever, daemon=True)
		thread.start()
		base = (f"http://127.0.0.1:{server.server_address[1]}/luanti.html"
			"?game=luanti_web&view=60")
		try:
			with sync_playwright() as playwright:
				browser = playwright.chromium.launch(
					executable_path=args.browser,
					args=["--no-sandbox", "--use-gl=angle", "--use-angle=swiftshader"])
				try:
					for scenario in args.scenario or ("proxy", "offscreen", "touch"):
						run_scenario(browser, base, scenario, screenshots)
				finally:
					browser.close()
		finally:
			server.shutdown()

	print("photo mode browser check passed")
	return 0


def run_scenario(browser, base: str, scenario: str,
		screenshots: Path | None) -> None:
	console: list[str] = []
	page_errors: list[str] = []
	if scenario == "touch":
		context = browser.new_context(viewport={"width": 844, "height": 390},
			has_touch=True, is_mobile=True)
		context.add_init_script(SHARE_STAND_IN)
	else:
		context = browser.new_context(viewport={"width": 1280, "height": 720},
			accept_downloads=True)
	page = context.new_page()
	page.on("console", lambda message: console.append(message.text))
	page.on("pageerror", lambda error: page_errors.append(format_page_error(error)))
	try:
		if scenario == "touch":
			run_touch(page, base, console, screenshots)
		else:
			run_desktop(page, f"{base}&render={scenario}", console, scenario, screenshots)
	except BaseException:
		print(f"{scenario}: console tail at failure:\n" + "\n".join(
			line[:200] for line in console[-40:]))
		if screenshots:
			page.screenshot(path=str(screenshots / f"{scenario}-failure.png"))
		raise
	finally:
		context.close()
	assert not page_errors, {"pageErrors": page_errors, "console": console[-30:]}
	check_draws(console)


if __name__ == "__main__":
	raise SystemExit(main())
