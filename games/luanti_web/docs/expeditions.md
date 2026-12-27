<!--
Luanti
SPDX-License-Identifier: LGPL-2.1-or-later
Copyright (C) 2026 The Luanti Contributors
-->

# Expeditions

`lw_expedition` gives the [themed maps](maps.md) a reason to be explored. It
is plain server Lua, so it works the same in native builds.

## What a visitor gets

* **Discovery.** The first time you arrive on a map (on foot, flying, or by
  `/maps`), its title appears and it is written into your journal.
* **Objectives.** Fifteen of them across fifteen maps. Two ask for a photo, and
  only show up for a client with [photo mode](#photo-mode) (the web client).
* **Journal and atlas.** `/journal`, or the **Journal** button in the palette
  (`i`). An overview of the islands (click one, or pick it in the list), its
  objectives and how far you are, and **Travel there** for any map you have
  discovered. `/journal list` prints the same as chat lines.
* **Rewards.** Cosmetic only, by how many objectives you have completed.
  `/maps`, the palette and every tool work as before without them.
* **Free roam.** The checkbox in the journal, or `/journal free`, hides all of
  it for you: no titles, no tracking, no trail or lantern. Progress already made
  is kept. A server can make it the default for new players with
  `lw_expedition_free_roam = true`.

Progress is stored in the player's meta, so each guest in a room has their own.

| Map | Objective | How |
|-----|-----------|-----|
| Lighthouse tide | Light the lighthouse | punch the lantern-room lamp |
| Mirror hall | Find the crystal skull | stand before it |
| Snowy mountain | Stand on the summit | reach the overlook |
| Halloween lane | Visit the haunted attic | climb into it |
| Giant fruit garden | Get inside the watermelon | walk in |
| Christmas village | Ring the village bell | punch the bell in the belfry |
| Laser serpent | Retune the serpent | punch its console |
| Crater rim | Loop the crater | stand on all four platforms |
| Waterfall cascade | Collect three gems | dig a red, a yellow and a blue geode |
| Slot canyon | Run the slot canyon | rim lookout to the canyon mouth in 40 s |
| Crystal tower | Climb the crystal tower | reach the crown |
| Sky arches | Cross the sky arches | reach the beacon |
| Storm coast | Brave the headland | reach the glass platform |
| Cliff Rim Overlook | Photograph the chasm | a photo from the final glass lip |
| Alpine ridge | A picture from the far summit | a photo from beside the flag |

"Punch" also counts using any tool on the node: the starter hotbar is full of
tools, and a tool keeps the punch to itself.

| Completed | Reward |
|-----------|--------|
| 2 | Gold dust trail |
| 3 | Amber lantern |
| 5 | Teal and coral wool, in the Paint Tool's colours |
| 7 | Aurora trail |
| 9 | Violet lantern |
| 11 | Indigo and mint wool, in the Paint Tool's colours |
| 13 | Rainbow trail |

No reward needs a photo objective: the thirteen others are enough for all of
them.

## Photo mode

In the web client, **P** (or the page's **Photo** button, which works by touch)
saves the view without the HUD as a PNG, named after the map you are on. Where
the browser can share files (`navigator.share`), the system share sheet opens
instead. **Record clip** records up to 15 seconds, also without the HUD; the
button is hidden where the browser cannot record a canvas. P replaces F12 as
the screenshot key on the web, where browsers keep F12 for themselves.

The engine takes the photo, so it is the same in both render modes: it draws
one frame without the HUD and reads it back before it is presented.
`client/web/capture.js` names, shares or downloads it.

The game's half is the `lw_photo` mod. It names the map in the `text2` of an
invisible HUD element called `photo_caption`; a web client that sees the element
sends `/photo_ready` once and `/photo_taken` after each photo. Other mods hear
of photos with `lw_photo.register_on_photo(function(player, map) ... end)`.
Native clients do neither, so nothing changes for them.
`util/wasm/test_photo_browser.py` takes photos in both render modes and by
touch, and records a clip.

## Adding objectives

A new map brings its own, from a mod that depends on `lw_expedition`:

```lua
lw_expedition.register("my_map", {objectives = {
	{id = "my_map_shrine", type = "reach", title = "Find the shrine",
		hint = "Follow the river.", at = {x = 4, y = 6, z = 20}},
}})
```

Positions are map-local, like everything in the `lw_maps` registry. The types
are `reach`, `interact`, `collect` (`points` or `dig`), `timed_run` and
`photo`; see the head of [`objectives.lua`](../mods/lw_expedition/objectives.lua).

`util/content/test_luanti_web_expedition.py` checks every target of the shipped
maps against their schematics: interact nodes exist and can be reached, places
can be walked to from the spawn, the timed run can be run in time, and every
fast-travel point is safe to stand on. `util/wasm/test_expedition_browser.py`
plays a discovery and two objectives in the browser and reloads.

## Cost

There is no second position watcher: `lw_maps` passes on the positions it
already reads (`lw_maps.register_on_player_location`), and objectives are
checked at most once a second per player. Punching and digging are events.
Trails and lanterns are particle spawners attached to the player.
