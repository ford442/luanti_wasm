#!/usr/bin/env python3
# Luanti
# SPDX-License-Identifier: LGPL-2.1-or-later
# Copyright (C) 2026 The Luanti Contributors
"""Browser check of the web client's touch, soft-keyboard and gamepad input.

  * touch: a coarse-pointer, touch-only profile (Chrome device emulation is
    enough for the events; hit targets and a real soft keyboard covering the
    field still need a phone). With no mouse and no key presses it turns the
    view with a drag, digs and places with the HUD's dig/place buttons, opens
    chat from the HUD and submits a line through the page's text field.
  * desktop: a fine pointer stays on mouse look and pointer lock, with no
    touch HUD and no text field.
  * gamepad: a synthetic "standard" Gamepad API pad goes through Emscripten's
    SDL mapping; the left stick moves, the right stick looks, the right
    trigger digs. The engine log names the mapping and each bound key.

The engine logs "Touch controls enabled", "Touch layout ..." (button rects in
canvas CSS pixels), "Touch button <name> down" and "Gamepad <key> -> game
key <n>"; the page logs "Web text field shown". Those are the observables.
"""

from __future__ import annotations

import argparse
from pathlib import Path
import re
import shutil
import threading
import time

from playwright.sync_api import BrowserContext, Page, sync_playwright

from gl_console import check_draws
from serve import create_server
from test_first_playable import (
	CONFIG, CONFIG_TEXT, count, format_page_error, send_chat, sync_filesystem,
	wait_for_launcher, wait_for_world)

HUD_LINE = "Touch controls enabled"
FIELD_LINE = "Web text field shown"
GAME = "luanti_web"
PLACE_ITEM = "lw_nodes:stone_brick"
LAYOUT = re.compile(r"Touch layout (hud|overflow) (\w+) (-?\d+) (-?\d+) (\d+) (\d+)")

# A "standard" mapping pad (https://w3c.github.io/gamepad/#remapping): axes
# 0/1 left stick, 2/3 right stick; buttons 6/7 the front triggers. The page
# reads `window.__pad` on every navigator.getGamepads() call.
GAMEPAD_INIT = """
(() => {
	const pad = {axes: [0, 0, 0, 0], buttons: Array.from({length: 17}, () => 0)};
	window.__pad = pad;
	const snapshot = () => ({
		id: "Luanti test pad (STANDARD GAMEPAD)", index: 0, connected: true,
		mapping: "standard", timestamp: performance.now(),
		axes: pad.axes.slice(),
		buttons: pad.buttons.map(v => ({pressed: v > 0.5, touched: v > 0, value: v})),
		vibrationActuator: null, hapticActuators: []});
	Object.defineProperty(Navigator.prototype, "getGamepads", {
		configurable: true, value: () => [snapshot(), null, null, null]});
	addEventListener("load", () => {
		const event = new Event("gamepadconnected");
		Object.defineProperty(event, "gamepad", {value: snapshot()});
		dispatchEvent(event);
	});
})();
"""


def start_world(page: Page, url: str, console: list[str], tap: bool = False) -> None:
	page.goto(url, wait_until="domcontentloaded", timeout=120_000)
	wait_for_launcher(page)
	# Seed the config (privs for /giveme) and reload so the engine reads it.
	page.evaluate("text => FS.writeFile('%s', text)" % CONFIG, CONFIG_TEXT)
	sync_filesystem(page)
	page.reload(wait_until="domcontentloaded", timeout=120_000)
	wait_for_launcher(page)
	(page.tap if tap else page.click)("#luanti-play-button")
	wait_for_world(page, console)
	page.wait_for_timeout(5000)


def canvas_origin(page: Page) -> tuple[float, float]:
	box = page.evaluate("""() => { const r = Module.canvas.getBoundingClientRect();
		return {x: r.left, y: r.top, w: r.width, h: r.height}; }""")
	return box["x"], box["y"]


def layout(console: list[str]) -> dict[str, tuple[int, int]]:
	"""Centre of each HUD button, keyed "hud:dig", "overflow:chat", ...

	The last layout wins: applyLayout runs again on a resize.
	"""
	found: dict[str, tuple[int, int]] = {}
	for line in console:
		match = LAYOUT.search(line)
		if match:
			where, name, x, y, w, h = match.groups()
			found[f"{where}:{name}"] = (int(x) + int(w) // 2, int(y) + int(h) // 2)
	return found


class Finger:
	"""Raw CDP touches: several fingers at once, no mouse events of its own."""

	def __init__(self, page: Page):
		self.page = page
		self.cdp = page.context.new_cdp_session(page)
		self.ox, self.oy = canvas_origin(page)
		self.down: dict[int, tuple[float, float]] = {}

	def _send(self, kind: str) -> None:
		points = [{"x": x, "y": y, "id": i} for i, (x, y) in self.down.items()]
		self.cdp.send("Input.dispatchTouchEvent", {"type": kind, "touchPoints": points})

	def press(self, finger: int, x: float, y: float) -> None:
		self.down[finger] = (self.ox + x, self.oy + y)
		self._send("touchStart")

	def move(self, finger: int, x: float, y: float) -> None:
		self.down[finger] = (self.ox + x, self.oy + y)
		self._send("touchMove")

	def release(self, finger: int) -> None:
		self.down.pop(finger, None)
		self._send("touchEnd")

	def tap(self, x: float, y: float, ms: int = 120) -> None:
		self.press(9, x, y)
		self.page.wait_for_timeout(ms)
		self.release(9)
		self.page.wait_for_timeout(300)

	def drag(self, finger: int, x: float, y: float, dx: float, dy: float) -> None:
		self.press(finger, x, y)
		for step in range(1, 11):
			self.page.wait_for_timeout(30)
			self.move(finger, x + dx * step / 10, y + dy * step / 10)
		self.release(finger)
		self.page.wait_for_timeout(200)


def wait_line(page: Page, console: list[str], start: int, needle: str,
		seconds: float = 10) -> bool:
	deadline = time.monotonic() + seconds
	while time.monotonic() < deadline:
		if count(console, start, needle):
			return True
		page.wait_for_timeout(200)
	return False


def touch_chat(page: Page, console: list[str], finger: Finger,
		buttons: dict[str, tuple[int, int]], line: str, marker: str) -> None:
	"""Open chat from the HUD and send `line` through the page's text field."""
	for _ in range(5):
		start = len(console)
		if "hud:chat" in buttons:
			finger.tap(*buttons["hud:chat"])
		else:
			finger.tap(*buttons["hud:overflow"])
			page.wait_for_timeout(500)
			finger.tap(*buttons["overflow:chat"])
		if not wait_line(page, console, start, FIELD_LINE, 6):
			continue
		assert page.evaluate("document.activeElement?.id") == "luanti-text-input"
		# fill() is what a soft keyboard does to the field: no key events.
		page.fill("#luanti-text-input", line)
		send = page.locator("#luanti-text-field button[type=submit]").bounding_box()
		assert send, "the text field has no send button"
		page.touchscreen.tap(send["x"] + send["width"] / 2,
			send["y"] + send["height"] / 2)
		if wait_line(page, console, start, marker, 8):
			page.wait_for_function(
				"document.getElementById('luanti-text-field').hidden", timeout=10_000)
			assert page.evaluate("document.getElementById('luanti-resume').hidden"), \
				"the pointer-lock panel came up after the text field closed"
			return
		# Not handled (the first presses after entering a world can be lost):
		# dismiss the field and try again.
		page.locator("#luanti-text-cancel").dispatch_event("click")
		page.wait_for_timeout(1000)
	tail = "\n".join(l[:200] for l in console[-25:])
	raise AssertionError(f"chat line {line!r} never reached the engine\n{tail}")


def run_touch(context: BrowserContext, url: str, console: list[str]) -> dict:
	page = context.new_page()
	page.on("console", lambda message: console.append(message.text))
	# Any key or mouse button event reaching the page fails the test: the
	# point is that a finger alone is enough.
	page.add_init_script("""
		window.__hardware = [];
		for (const type of ["keydown", "mousedown"])
			addEventListener(type, e => { if (e.isTrusted && !(e.sourceCapabilities
				&& e.sourceCapabilities.firesTouchEvents)) __hardware.push(type); }, true);
	""")
	start_world(page, url, console, tap=True)
	probe = page.evaluate("Module.luantiInput")
	assert probe and probe["maxTouchPoints"] > 0 and probe["coarsePointer"], probe
	assert wait_line(page, console, 0, HUD_LINE, 30), \
		"touch HUD was not created on a coarse-pointer device"
	buttons = layout(console)
	for name in ("hud:dig", "hud:place"):
		assert name in buttons, f"{name} missing from the touch layout: {sorted(buttons)}"
	assert "hud:chat" in buttons or "overflow:chat" in buttons, sorted(buttons)
	finger = Finger(page)

	touch_chat(page, console, finger, buttons, "/clearinv",
		"clears singleplayer's inventory")
	touch_chat(page, console, finger, buttons, f"/giveme {PLACE_ITEM} 40",
		"invoked /giveme")
	assert not page.evaluate("!!document.pointerLockElement"), \
		"a touch session took pointer lock"

	width, height = page.evaluate("[Module.canvas.clientWidth, Module.canvas.clientHeight]")
	look_x, look_y = width * 0.55, height * 0.3
	dug = placed = 0
	start = len(console)
	for attempt in range(24):
		# Look toward the ground with one finger on the empty canvas; the
		# direction alternates so a wrong guess about the sign cannot starve
		# the test.
		finger.drag(1, look_x, look_y, 0, 120 if attempt % 6 < 3 else -120)
		# Place first, and let go of dig at the first node: the showcase hand
		# digs several nodes a second, and the hub's floor is only a few nodes
		# thick, so a held button drops the player out of the world.
		if not placed:
			finger.tap(*buttons["hud:place"], ms=150)
			page.wait_for_timeout(600)
			placed = count(console, start, "places node")
		if placed and not dug:
			finger.press(2, *buttons["hud:dig"])
			wait_line(page, console, start, "digs ", 2.5)
			finger.release(2)
			page.wait_for_timeout(500)
			dug = count(console, start, "digs ")
		if dug and placed:
			break
	assert count(console, start, "Touch button dig down"), \
		"the dig button never reached its game key"
	assert count(console, start, "Touch button place down"), \
		"the place button never reached its game key"
	if not (dug and placed):
		print("\n".join(l[:200] for l in console[start:] if "Loopback" not in l
			and "Frame clock" not in l)[-3000:])
	assert dug, "the dig button never dug a node"
	assert placed, "the place button never placed a node"
	hardware = page.evaluate("window.__hardware")
	assert not hardware, f"the touch run used a keyboard or mouse: {hardware}"
	page.close()
	return {"dug": dug, "placed": placed, "chat": True}


def run_desktop(context: BrowserContext, url: str, console: list[str]) -> dict:
	page = context.new_page()
	page.on("console", lambda message: console.append(message.text))
	start_world(page, url, console)
	probe = page.evaluate("Module.luantiInput")
	assert probe and probe["maxTouchPoints"] == 0 and not probe["coarsePointer"], probe
	page.click("#canvas", position={"x": 640, "y": 360})
	page.wait_for_function(
		"document.pointerLockElement === Module.canvas", timeout=30_000)
	assert not any(HUD_LINE in line for line in console), \
		"desktop session showed the touch HUD"
	send_chat(page, console, "/clearinv", "clears singleplayer's inventory")
	assert not any(FIELD_LINE in line for line in console), \
		"a fine pointer got the soft-keyboard text field"
	page.close()
	return {"pointerLock": True}


def set_pad(page: Page, axes: list[float] | None = None,
		buttons: dict[int, float] | None = None) -> None:
	page.evaluate("""([axes, buttons]) => {
		if (axes) window.__pad.axes = axes;
		window.__pad.buttons = window.__pad.buttons.map((v, i) =>
			buttons && i in buttons ? buttons[i] : 0);
	}""", [axes, {str(k): v for k, v in (buttons or {}).items()}])


def run_gamepad(context: BrowserContext, url: str, console: list[str]) -> dict:
	page = context.new_page()
	page.on("console", lambda message: console.append(message.text))
	page.add_init_script(GAMEPAD_INIT)
	start_world(page, url, console)
	mapping = [l for l in console if "Gamepad mapping" in l]
	assert mapping, "SDL never opened the browser gamepad:\n" + "\n".join(
		l[:200] for l in console if "amepad" in l)
	print("gamepad mapping:", mapping[-1][:300])
	# The game's starting items are usable, and the trigger uses a usable item
	# instead of digging with it; dig with an empty hand.
	send_chat(page, console, "/clearinv", "clears singleplayer's inventory")
	start = len(console)
	# Left stick forward: walk. Through half travel first, as a real stick moves:
	# SDL takes a first reading at full deflection that goes straight back to
	# the centre for the axis's resting state, and sends no event for either.
	set_pad(page, axes=[0, -0.5, 0, 0])
	page.wait_for_timeout(300)
	set_pad(page, axes=[0, -1, 0, 0])
	page.wait_for_timeout(1500)
	set_pad(page, axes=[0, 0, 0, 0])
	page.wait_for_timeout(300)
	assert wait_line(page, console, start, "Gamepad GAMEPAD_AXIS_MINUS_1 -> game key", 5), \
		"the left stick never reached the forward key"
	dug = 0
	for attempt in range(10):
		# Right stick down: look at the ground; then the right trigger digs.
		set_pad(page, axes=[0, 0, 0, 1 if attempt % 4 < 3 else -1])
		page.wait_for_timeout(700)
		set_pad(page, axes=[0, 0, 0, 0], buttons={7: 1.0})
		page.wait_for_timeout(2500)
		set_pad(page, axes=[0, 0, 0, 0])
		page.wait_for_timeout(400)
		dug = count(console, start, "digs ")
		if dug:
			break
	assert count(console, start, "Gamepad GAMEPAD_AXIS_PLUS_3 -> game key"), \
		"the right stick never reached the look keys"
	assert count(console, start, "Gamepad GAMEPAD_AXIS_PLUS_5 -> game key"), \
		"the right trigger never reached the dig key"
	assert dug, "the right trigger never dug a node"
	page.close()
	return {"mapping": mapping[-1].split("Gamepad mapping", 1)[-1][:120].strip(),
		"dug": dug}


def main() -> int:
	parser = argparse.ArgumentParser(description=__doc__)
	parser.add_argument("--browser", default=shutil.which("google-chrome"))
	parser.add_argument("--build", default="build-wasm")
	parser.add_argument("--only", action="append",
		choices=("desktop", "gamepad", "touch"), help="run only this case (repeatable)")
	args = parser.parse_args()
	if not args.browser:
		parser.error("no browser executable was found; pass --browser")
	repo = Path(__file__).resolve().parents[2]
	output = (repo / args.build / "bin").resolve()
	if not (output / "luanti.html").exists():
		parser.error(f"generated client not found under {output}")

	results = {}
	errors: list[str] = []
	with create_server(output, "127.0.0.1", 0, quiet=True) as server:
		threading.Thread(target=server.serve_forever, daemon=True).start()
		url = (f"http://127.0.0.1:{server.server_address[1]}/luanti.html"
			f"?game={GAME}&view=60")
		try:
			with sync_playwright() as playwright:
				browser = playwright.chromium.launch(
					headless=True, executable_path=args.browser,
					args=["--no-sandbox", "--use-gl=angle", "--use-angle=swiftshader"])
				for name, options, runner in (
					("desktop", {"viewport": {"width": 1280, "height": 720}},
						run_desktop),
					("gamepad", {"viewport": {"width": 1280, "height": 720}},
						run_gamepad),
					("touch", {"viewport": {"width": 844, "height": 390},
						"has_touch": True, "is_mobile": True,
						"device_scale_factor": 1}, run_touch)):
					if args.only and name not in args.only:
						continue
					console: list[str] = []
					context = browser.new_context(**options)
					context.on("page", lambda p: p.on("pageerror",
						lambda e: errors.append(format_page_error(e))))
					try:
						results[name] = runner(context, url, console)
						check_draws(console)
					except BaseException:
						print(f"[{name}] console tail:\n" + "\n".join(
							line[:200] for line in console[-30:]))
						raise
					finally:
						context.close()
				browser.close()
		finally:
			server.shutdown()
	assert not errors, errors
	print("touch input check passed:", results)
	return 0


if __name__ == "__main__":
	raise SystemExit(main())
