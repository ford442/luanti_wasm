<!--
Luanti
SPDX-License-Identifier: LGPL-2.1-or-later
Copyright (C) 2026 The Luanti Contributors
-->

# The themed maps

Twenty-three authored maps ship with the showcase pack, as islands around the hub
plaza. They are design pieces, not procedural terrain: each one is a single
committed schematic, compact enough for the WASM heap and short enough to walk
in about three minutes.

```
                                                 [ concert arena ]
                                                         |  (spur from the
  [ thunder chapel ]---.                  .---[ Around arena ]  arena's east side)
    north-northwest    |                  |     north-northeast
  [ laser serpent ]--[ smoke caldera ]---.|   .---[ crystal bazaar ]--[ mirror hall ]
   |  (spur from the   northwest    ||    |   |        northeast     (spur from the
   |   caldera's tube)              ||    |   |                       arcade's east end)
   |    [ Halloween ]-++---[ hub plaza ]--'---+---[ fruit garden ]--[ Christmas village ]--[ Cliff Rim ]--[ crater rim ]--[ crystal tower ]
   |         west            |    |     |               east       (spur off the end              |
   |                         |    |     '----------.                of the garden's path)     [ slot canyon ]
   |                         |    |                |                                         (spur off the
   |                         |    |                |                                          rim's south beach)
 [ WoF Christmas ]           |  [ snow mountain ]  |
  (spur off the serpent's    |       south   |     |
   south side)               |               |     |
  [ storm coast ]--[ lighthouse ]--------'    |     '--[ rainbow storm ]--[ sky arches ]
   (spur off the      southwest              |           southeast         (spur from the
   lighthouse's  [ alpine ridge ]--[ waterfall cascade ]  (spur from the    storm's far landing)
   west beach)    (spur off the cascade's   far south         tunnel's south mouth)
                   west lawn)

  [ cabaret club ]  west of the lighthouse: its causeway leaves the plaza's
   west-southwest   south-west corner, south of the Halloween lane's
```

The laser serpent and the mirror hall are the pack's two Weeks on Fire
islands. Neither has a causeway from the plaza, whose faces are full: like the
concert arena, each is a spur off the island next to it. The waterfall
cascade is a spur too, off the snow mountain: walk through the mountain's
tunnel and keep going south. So are the two Christmas islands: the
Christmas village off the far end of the fruit garden's path, and the Weeks
on Fire Christmas off the south side of the laser serpent's field. Cliff Rim
Overlook is a further spur east of the Christmas village, the slot canyon a
spur south of Cliff Rim Overlook, the crater rim a spur east of it (walk
round the overlook's beach to the east side), the crystal tower a spur
east of the crater rim, off its east beach, the sky arches a spur off
the rainbow storm (cross the rainbow and keep going east), and the storm
coast a spur west of the lighthouse tide, off its west beach. The alpine
ridge is a spur west of the waterfall cascade, off its west lawn: it is the
pack's smallest box, and a stroll from the snow mountain's tunnel.

Every causeway is walkable. Fly, fast and noclip are on for everyone, but the
tour never needs them.

## The maps

| Map | `id` | Schematic | Footprint (`size`) | Origin (min corner) | Spawn | Time of day |
|-----|------|-----------|--------------------|---------------------|-------|-------------|
| Halloween lane | `halloween` | `map_halloween.mts` | 36 × 20 × 36 | `(-88, 5, -26)` | `(-55, 9, -9)` | dusk (`day_night_ratio = 0.16`, fogged sky) |
| Snowy mountain | `snow_mountain` | `map_snow_mountain.mts` | 40 × 28 × 40 |  `(-20, 5, -74)` | `(6, 9, -37)` | bright overcast (`0.85`, pale sky) |
| Giant fruit garden | `fruit_garden` | `map_fruit_garden.mts` | 40 × 20 × 40 | `(53, 5, -28)` | `(55, 9, -7)` | the world's own midday |
| Lighthouse tide | `lighthouse_tide` | `map_lighthouse_tide.mts` | 36 × 24 × 36 | `(-66, 5, -80)` | `(-39, 9, -46)` | late blue hour (`0.28`, dark water sky, light fog) |
| Crystal night bazaar | `crystal_bazaar` | `map_crystal_bazaar.mts` | 36 × 16 × 36 | `(54, 5, 24)` | `(55, 9, 42)` | night (`0.08`, saturated violet sky, no fog of its own) |
| Smoke caldera | `smoke_caldera` | `map_smoke_caldera.mts` | 38 × 22 × 38 | `(-94, 5, 22)` | `(-57, 9, 41)` | overcast red hour (`0.35`, warm close fog) |
| Rainbow storm | `rainbow_storm` | `map_rainbow_storm.mts` | 64 × 8 × 24 | `(40, 5, -120)` | `(41, 9, -109)` | thunderstorm (`0.45`, slate sky, fog at 90, rain and lightning) |
| Around arena | `around_arena` | `map_around_arena.mts` | 25 × 12 × 25 | `(29, 5, 76)` | `(41, 9, 76)` | night (`0.1`, violet sky, light fog at 120) |
| Thunder chapel | `halloween_storm` | `map_halloween_storm.mts` | 36 × 20 × 36 | `(-60, 5, 77)` | `(-41, 9, 77)` | stormy Halloween night (`0.1`, bruised violet sky, close fog at 64, rain, lightning and thunder) |
| Cabaret club | `cabaret` | `map_cabaret.mts` | 27 × 11 × 27 | `(-100, 5, -55)` | `(-74, 9, -41)` | late night (`0.06`, deep red sky, close fog at 56); indoors, lit by its own lamps |
| Concert arena | `concert_arena` | `map_concert_arena.mts` | 49 × 13 × 49 | `(35, 5, 120)` | `(59, 9, 120)` | night (`0.08`, magenta sky, light fog at 140) |
| Laser serpent | `laser_serpent` | `map_laser_serpent.mts` | 35 × 16 × 35 | `(-139, 5, 23)` | `(-105, 9, 40)` | night (`0.1`, deep red and magenta sky, light fog at 96) |
| Mirror hall | `mirror_hall` | `map_mirror_hall.mts` | 31 × 18 × 31 | `(100, 5, 27)` | `(100, 9, 42)` | twilight (`0.2`, violet sky over a cyan horizon, fog at 100) |
| Waterfall cascade | `waterfall_cascade` | `map_waterfall_cascade.mts` | 40 × 28 × 52 | `(-20, 5, -136)` | `(-1, 9, -85)` | soft twilight (`0.3`, misty lilac sky over a teal horizon, light fog at 72) |
| Christmas village | `christmas` | `map_christmas.mts` | 40 × 24 × 40 | `(103, 5, -27)` | `(103, 9, -7)` | blue twilight (`0.24`, navy sky over a pale blue horizon, fog at 120, snow) |
| Weeks on Fire Christmas | `wof_christmas` | `map_wof_christmas.mts` | 36 × 22 × 40 | `(-141, 5, -27)` | `(-123, 9, 12)` | night (`0.12`, magenta and red sky, light fog at 88, snow and embers) |
| Cliff Rim Overlook | `cliff_rim` | `map_cliff_rim.mts` | 32 × 30 × 32 | `(153, 5, -11)` | `(153, 9, -7)` | golden storm light (`0.35`, cool sky, warm horizon and fog at 64) |
| Sky arches | `sky_arches` | `map_sky_arches.mts` | 28 × 36 × 28 | `(114, 5, -113)` | `(114, 9, -109)` | soft twilight (`0.22`, deep indigo sky over a rose horizon, light fog at 96) |
| Slot canyon | `slot_canyon` | `map_slot_canyon.mts` | 20 × 28 × 28 | `(155, 5, -49)` | `(163, 9, -22)` | late afternoon (`0.7`, bright blue sky over an amber horizon, close fog at 56) |
| Crater rim | `crater_rim` | `map_crater_rim.mts` | 36 × 22 × 36 | `(194, 5, -13)` | `(194, 9, 4)` | overcast red hour (`0.32`, deep red sky, warm close fog at 56, embers) |
| Storm coast | `storm_coast` | `map_storm_coast.mts` | 36 × 20 × 36 | `(-108, 5, -95)` | `(-73, 9, -66)` | thunderstorm (`0.3`, slate sky, close fog at 48, rain, lightning and thunder) |
| Crystal tower | `crystal_tower` | `map_crystal_tower.mts` | 26 × 44 × 26 | `(236, 5, -9)` | `(236, 9, 4)` | twilight (`0.18`, saturated violet sky over a cyan horizon, light fog at 110) |
| Alpine ridge | `alpine_ridge` | `map_alpine_ridge.mts` | 37 × 14 × 9 | `(-66, 5, -96)` | `(-30, 9, -91)` | bright overcast to blue hour (`0.5`, pale blue sky over a pale horizon, light fog at 84) |

Local `y = 0` of every map schematic is stamped at world `y = 5`
(`lw_maps.base_y`), so local `y = 3` is the world's `GROUND` and local `y = 4`
its `FLOOR` — the same two levels the rest of the showcase is built on.

**Time of day is per player, not per world.** The hub's clock is frozen at
midday (`time_speed = 0` in `minetest.conf`), and freezing it somewhere else
would move the whole world. Instead `lw_maps` watches where each player is and
calls `override_day_night_ratio` and `set_sky` when they cross onto a map, and
resets both when they leave. That is what lets a dusk lane and a bright garden
exist in one world at the same time, and it costs nothing while nobody is on a
map.

The reset is `player:set_sky()` with no argument. `set_sky({})` looks like a
reset and is not one: the engine starts from the player's current sky and
changes only the fields the table names, so an empty table changes nothing and
a lane's fog would follow the visitor home.

### Halloween lane

A lantern-lit lane from the causeway to a porch stage, with a pumpkin patch to
the south and a graveyard and a haunted house to the north.

* The house has a hallway straight through from the front door, side rooms with
  lit windows, an attic up a plank stair, and a cellar down another — three
  levels in fourteen nodes of footprint.
* Lanterns gutter: `lw_maps:flicker` is an airlike node timer that swaps the
  jack-o'-lantern below it for an unlit pumpkin on a fixed pattern, phase-offset
  by position so the lane does not blink in unison. Dig the lantern out and the
  controller leaves the hole alone.
* A weather vane spins on the house ridge (`lw_maps:weather_vane`, an entity
  with `static_save = false`).
* No mobs. The theme is lighting, silhouette and fog.

### Snowy mountain

A flat-topped cone you can climb *and* go through.

* **Up:** a spiral shelf cut into the cone, one node of rise every four steps,
  from the trailhead to a railed overlook on the summit plateau.
* **Through:** a tunnel at trail level runs north–south under the peak and
  comes out on the far face, with a portal and a slab ramp at each mouth.
* **Ice cave:** blue glass walls and a packed-ice floor, with its own mouth on
  the west face and a link east into the through-tunnel.
* **Mineshaft:** a timbered stair climbing from the through-tunnel up to a mouth
  on the trail. Its exit is not a hard-coded position: the generator picks
  whichever tread of the spiral is nearest, so the shaft still meets the trail
  if the cone's slope ever changes.
* Lighting is `lw_maps:torch` (light 12) every few nodes, not ceiling lamps, so
  the caves read as caves.

### Giant fruit garden

Oversized produce as architecture.

* A **walk-in watermelon**, 13 × 11 × 13: striped rind, a course of flesh, seed
  blocks, a hollow room with a doorway on the path side and hidden lights
  inside.
* A **sliced melon** set into the lawn as an amphitheatre: terraces that step
  one node every 2.2 of radius, seeds pressed into them, and two pairs of
  theater seats.
* Giant apple, grape cluster under a canopy, banana, citrus and strawberry.
* A juice channel of translucent nodes from the bowl to a basin.

Every fruit here is dyed wool from the core palette. The map adds no fruit
nodes at all.

### Lighthouse tide

A lagoon at blue hour, with land round three sides of it: the causeway lands on
the north shore, a spine runs down the west side to a headland with the
lighthouse on it, and a rocky ledge runs down the east side.

* **The lighthouse** is a hollow shell, thirteen nodes across, painted in
  bands of white and red. A spiral stair winds round a solid core from the
  door to the lantern: a helicoid, one rise every few treads, each turn four
  nodes above the last, and a stair node on every tread that is one up from
  its neighbour, low half towards it, so the climb is half steps. The last two
  rises come up through a hatch in the gallery rather than through the
  lantern's floor.
* **The lantern room** is a ring of glass on the gallery deck with a door on
  the seaward side and the lamp in the middle. The beam is one entity
  (`lw_maps:lighthouse_beam`): a long glowing translucent sprite that turns
  about the lamp, `static_save = false` like the Halloween vane. Punch that
  lamp and a short horn plays (`lw_lighthouse.ogg`). It stays silent when
  sound is off, or when the file is missing. The other lamps on the island
  are the same node and do not play it.
* **The jetty** stands on piles one node proud of the lagoon, with two tide
  pools set into its deck: water on glass, so you look straight down into the
  lagoon.
* **The tunnel** runs along the lagoon bed from a stairwell on the west spine,
  under the lagoon and under the jetty, to a stairwell on the east ledge — the
  far side of the jetty. Its walls and roof are glass wherever there is water
  outside them, and the first tide pool's glass floor is its roof, so from the
  tunnel you look up into the pool and from the jetty down into the tunnel.
  The lagoon's surface is level with the shore, so a visitor's head in the
  tunnel is below the waterline.

No boats, no flowing water, no mobs: the water is the pack's still
`lw_nodes:water`, and the map adds no nodes.

### Crystal night bazaar

The fruit garden's oversized-architecture idea at night, where glass and a few
warm lamps do what new shaders would otherwise have to.

* **The arcade** runs east–west through the middle of the map from the
  causeway, in two wings either side of a rotunda. Each wing is a barrel vault
  of glass panes between violet wool ribs, springing from the stalls' back
  walls: hollow, one node thick.
* **The stalls** line both sides of both wings: a glass shelf, a counter, and a
  dyed awning. Their posts carry lanterns (`lw_maps:lantern`), and a `chase`
  controller over each one lights them round the arcade in a lap — along the
  south side, back along the north — two at a time. The controllers' places in
  the loop are in their `param2`.
* **The rotunda** is a brick drum with doors on the aisle, a hall under the
  dome lit from below, and a terrace round the dome's foot reached by a stair
  from the north souk. **The dome** is glass, and low: a paraboloid whose
  steepest step is one node, so a visitor walks up it to the crown. A Stage
  Director on the rim plays the theater's `chorus_line_v1` on the crown (see
  [`routines.md`](routines.md)).
* **The cistern** is under the rotunda, down a stairwell in the hall floor: a
  pillared brick vault with a still pool, lit only by `lw_maps:torch`, in the
  snow mountain's cave language.
* **The souks** north and south of the arcade are open squares with crystal
  clusters — glass cores in dyed wool, lit from inside — awnings on poles and
  lamp posts.

Everything is glass and dyed wool from the core palette; the only new nodes are
the lantern and its unlit twin, both the palette's lamp tile re-tinted.

### Smoke caldera

A volcano in the snow mountain's grammar — up *and* through — built as a shell.

* **Up:** a ring trail cut into the flank from the trailhead on the east face,
  one node of rise every four steps, to the rim: a walkway about three nodes
  wide that goes all the way round the crater.
* **The observation lip** is a glass cantilever off the north rim, out over the
  crater, with a glass parapet at its tip. Stand on it and the lava is under
  your feet.
* **Down:** a switchback ledge cut into the crater's inner wall, starting a
  quarter turn round the rim from where the trail tops out, down to the crater
  floor: a ring of basalt round a lava lake.
* **The lava** is dyed wool that glows (`lw_maps:lava`), with a crusted twin
  (`lava_crust`) and a `flicker` controller over about one cell in three — the
  Halloween lanterns' pattern, on a lake. It is solid, it does not hurt, and it
  does not flow.
* **Through:** a packed-basalt tube from the crater floor out through the west
  face — the far side from the causeway — stepping down twice on half slabs to
  a portal on the ash field, torch-lit.
* **A shell, not a fill.** The cone is generated solid, the trail, ledge, lip
  and tube are cut into it, and then every node of rock more than two from
  open space is emptied. Every cut therefore has walls two nodes thick and
  nothing behind them, and the hollow is sealed by construction; the test
  checks both, and that no visitor can see into it. No particles: the smoke is
  the fog.

### Rainbow storm

A walk over rainbows, under a thunderstorm. The storm is the sky, not the
schematic: the map is two landings, a lagoon and the arches between them, and
nothing stands over the deck.

* **The arches** are two, low and long, sharing a foot in the middle of the
  lagoon. Their feet are level with the causeway, so the landing is not a step,
  and they rise three nodes to the crest one node every four steps, so the
  whole walk is level ground and single steps. The deck is one node thick,
  seven wide, and a band of wool per row: red, orange, yellow, green, cyan,
  blue, violet. Where it comes down to the water it stands on piers of the same
  bands.
* **Lightning rods** stand on a gold plinth beside each crest, one node proud
  of the deck, on alternating sides. Every bolt lands on a rod, so the path is
  never the target.
* **The storm** runs only for someone on the island. Rain is one particle
  spawner attached to the visitor — a few dozen streaks in a box over their
  head, not over the island — and it is deleted when they leave. Every 6, 8
  and 7 seconds in turn the sky flashes white for about a tenth of a second,
  the day/night ratio jumps to full daylight with it, and a zigzag bolt comes
  down onto the next rod. The beat is `core.get_gametime()`, so everyone on the
  island sees the same flash on the same rod, and a reload needs nothing saved.
* The flash calls `set_sky` directly and then puts the storm's own sky back.
  It does not go through the atmosphere helper: that does nothing when the map
  has not changed, and its reset would drop the storm's fog. A flash that is
  still in the air when the visitor leaves does not put the storm back on them.
* No thunder here: the flash is the beat. The pack's thunder is the
  [thunder chapel](#thunder-chapel)'s, and turning it on for this island is
  one `thunder = "lw_thunder"` line in its `storm`.

The map adds no nodes. The rain is the pack's one texture that is not a node:
`lw_rain.png`, a thin streak, and the bolts are the same streak brightened.

### Around arena

Lace Waterfall's stage, at night: a light show, with no music of its own. It
is the smallest map in the pack, 25 × 25, and the causeway comes in under a
marquee on its south side. Out of its east side, between two truss columns, a
spur causeway runs on to the [concert arena](#concert-arena), which is where
the song plays.

* **The stage** is at the north end, a black deck one node up with a violet
  lip, facing south down the floor, with a stair at each side of the front.
  Two dummy speaker stacks (black wool) stand on its front corners where the
  amp cabs used to be.
* **No song.** The arena has no `amps` in its registration and no
  `lw_amps:cab` in its schematic, so walking in starts nothing and sends no
  song files. It used to start "Around"; that moved to the concert arena so
  the heavy audio has one home (see [`amps.md`](amps.md#cost)).
* **The truss** runs round the whole edge of the map, six nodes up on
  columns, with the backdrop wall as its north side. It carries 32 truss
  lights (`lw_maps:stage_light`), one every third cell from a corner, and a
  `chase` controller over each one. 96 cells round, 32 lights, 4 chase
  periods of 8, so the lit pairs lap the arena with no seam.
* **The lasers.** Four emitters, glowing cubes in the band's violets and a
  white, race round the top of the truss the same way the lights chase, a lap
  every eight bars of "Around" (32 beats at 175 bpm, about 11 s). Each one
  throws a beam down to a point that circles the dance floor the other way,
  twice a lap, so the beams sweep across the crowd while the emitters race.
  A beam is one thin `upright_sprite` that the server stretches and aims ten
  times a second: its height is laid along the beam with
  `vector.dir_to_rotation`, face side-on, so the floor sees it broadside. They
  exist only while someone is on the arena, are spawned on the first
  arrival and removed with the last visitor, and are never saved
  (`static_save = false`). A lost one (its block unloaded) is put back.
* **The banners.** The backdrop is black cloth with the band's banners set
  into it, facing the floor: "AROUND!" across the top, full-length portraits
  of Rubella (audience left) and Lillith (audience right) either side of the
  stage, and three violet-and-black Lace Waterfall banners — one behind
  the middle of the band. The same "AROUND!" sign is the marquee over the
  entrance, facing the causeway, and four more Lace Waterfall banners hang
  from the side trusses, facing in.
* **The floor** is a two-node checker of black and violet wool, lit by four
  hidden lamps under the truss so the crowd is seen between the chasing
  lights.

The portraits are drawn from the dancers' own skins: the front of every box of
the character, as she stands. A still exported from the band's footage can
replace either one, under the same name, at any size twice as tall as it is
wide, because `lw_maps` cuts it 2 × 4.

### Thunder chapel

The Halloween lane's props under the rainbow storm's sky: a stormy Halloween
night on an island of its own, north-west of the hub. It is a separate map
from the lane, and the lane is unchanged. The island is the lane's own box,
36 × 20 × 36. The causeway comes up from the south, under a dead-wood arch
hung with cobwebs, onto a lantern-lined path to the chapel door.

* **The chapel** is a roofless brick shell, 13 × 17, its front and east wall
  broken off at the top in a fixed pattern, black rafters across the nave, and
  a jack-o'-lantern in every window. There are pews either side of the aisle,
  and a bone-white altar under the loft.
* **The organ loft** runs across the north end, five nodes up, reached by a
  plank stair up the west wall. It has a rail along its front and a rank of
  gold-capped pipes against the back wall, tallest in the middle, with a lit
  console in front of them. This is the island's high platform: from it you
  watch the strikes over the ruin. It is also where the optional organ track
  plays from (below).
* **The bell tower** stands behind the chapel. It has a belfry arch through
  every face and a black spire, and the island's tallest lightning rod is on
  top.
* **The graveyard** fills the west side: a fenced dirt yard of bone-white
  gravestones, a gate onto the path, and a dead oak in the far corner that
  carries the second rod.
* **The mausoleum** to the east is a walk-in bone-white tomb with columns at
  its corners, torches and cobwebs inside, and the third rod on a gold plinth
  on its roof.
* **A pumpkin patch** with jack-o'-lanterns among the pumpkins, hay bales and
  bare trees, by the causeway.
* The lanterns gutter, using the same `flicker` controller as the lane. No
  mobs and no water. The map adds no nodes and no textures.

**Lightning.** The storm is `lw_maps`' own, the same code as the rainbow
storm, given three rods instead of two. While someone is on the island they
get rain from one particle spawner attached to them. Every 6, 8 and 7 seconds
in turn their sky flashes white, the day/night ratio jumps to full daylight
for about a tenth of a second, and a zigzag bolt comes down onto the next rod:
spire, oak, mausoleum, round and round. The beat is `core.get_gametime()`, so
everyone on the island sees the same strike on the same rod. All of it is
per player, and it stops when they leave. The rain spawner is deleted, no
more flashes come, and a flash still in the air does not follow them home.

**Thunder.** Each strike is followed by a roll of thunder, played
positionally at the rod that was hit and only to the player who saw the
flash. It comes 0.25 s after the flash at the rod, 0.02 s later for every
node between the visitor and the strike, and never more than 1.5 s late.
Stand by the spire and it cracks overhead; stand by the causeway and it
rumbles in from across the island. The sound is `lw_thunder`, three short
mono Ogg Vorbis variants in `lw_maps/sounds/` (`lw_thunder.1.ogg` to
`.3.ogg`, 2.4–2.8 s each, under 24 KiB together). Luanti picks one at random
for each strike. Each is a fire-and-forget sound (`ephemeral`). If the
visitor leaves before it is due it is not played, so there is nothing to
clean up. The rainbow storm does not use it.

Thunder needs the browser's sound path to be working: the OpenAL build, and
the Web Audio context unlocked by the first click or key press (the
launcher's `unlockAudio`). Until then, or without OpenAL, or if the files are
missing, the storm is silent and nothing errors. `lw_maps` feature-detects
`core.sound_play` and calls it under `pcall`, as it does for the lighthouse
horn.

**The organ slot.** The chapel is built for a spooky pipe-organ soundtrack.
The pack does not include one. The slot is the `organ` field of the
`halloween_storm` registry row:

```lua
organ = {
	at = {x = 19, y = 12, z = 28},              -- map-local: over the loft console
	sound = "lw_maps_halloween_storm_organ",
	gain = 0.6,
	max_hear_distance = 48,
},
```

To fill it, save a **mono** Ogg Vorbis file as
`games/luanti_web/mods/lw_maps/organ/lw_maps_halloween_storm_organ.ogg` and
restart the server (on the web: rebuild and reload). No code change or
register call is needed. When a visitor arrives, `lw_maps` pushes the file to
that player alone with `core.dynamic_add_media`. Once their client has it,
`lw_maps` loops it from the loft for them (`loop = true`, positional,
`to_player`), and fades it out when they walk off. If the file is not there,
the chapel is quiet apart from its thunder.

The file goes in `organ/`, not `sounds/`, and that is what keeps it isolated.
The engine collects join-time media only from a mod's `textures`, `sounds`,
`models` and `media` folders. A track in `organ/` is therefore not in the
media list and hashes that every client downloads before the world loads, and
nobody who never walks onto the chapel receives it. The web build is a
separate cost. Everything under `games/luanti_web` except the Around songs
is in the `luanti_web` package, so a committed track still adds its size to
every showcase start. Keep it to a short mono loop, or keep it out of the repository and
copy it into the build that should have it.
[`mods/lw_maps/organ/README.md`](../mods/lw_maps/organ/README.md) has the
encoding command, the size guidance and the details.

### Cabaret club

A dim, warm club for Lace Waterfall's Rubella and Lillith, on its own island
west of the lighthouse. It is the Around arena's stage idea indoors, at a
smaller scale and lower volume. The box is 27 × 11 × 27 (8,019 cells, a small box
like the arena's). The causeway comes in from the
east, under a red awning on gold posts, with a lantern on a pedestal either
side of the door.

* **The room** is a brick box with a black roof. Inside, the light is its own:
  warm lanterns set high in the walls, a candle on every table, a lit back
  bar and the stage's footlights. Outside, the sky is a deep red night with
  close fog (`day_night_ratio = 0.06`).
* **The stage** runs along the west wall and faces east, down the room. It
  has a plank deck one node up with a gold lip, a velvet backdrop and wings,
  and a velvet valance under a gold proscenium header. A stair goes up at
  each end of the front. Eight lanterns hang in a row in front of the header,
  each with a `chase` controller above it, so the bulbs chase along the
  proscenium two at a time, like the bazaar's stall lanterns.
* **The cabs.** Two `lw_amps:cab`s stand on the front corners of the deck,
  twelve nodes apart, with their grilles to the room (`facedir` 3). Facing
  the stage means looking west, so the audience-left cab is the south one,
  at local `(8, 5, 7)`. The audience-right cab is at `(8, 5, 19)`. The sound
  sources are one node above each.
* **The floor** is a two-node checker of black and red wool in front of the
  stage. Beyond it are six candlelit tables with a chair either side, and a
  bar along the north wall with stools. An aisle runs clear from the door to
  the dance floor.
* **A Stage Director** (`lw_dance:director`) stands on the floor south of the
  stage stair. Punch it and Rubella and Lillith come on stage with four fans
  on the dance floor, dancing the placeholder `cabaret_revue` routine on its
  own clock. Punch it again to send them off. It works before any song has
  been added.

**The songs.** The cabaret ships with no audio. Its `amps` row names a
playlist, not a song:

```lua
amps = {
	left = {x = 8, y = 6, z = 7},       -- audience-left (south) source
	right = {x = 8, y = 6, z = 19},     -- audience-right (north) source
	playlist = "cabaret",
	empty = "The cabaret has no songs yet: ...",
},
```

`lw_maps` registers the pair with `lw_amps` as a stage. So:

* walking in plays the first song in the `cabaret` playlist from these cabs,
  if nothing else is playing anywhere;
* punching either cab stops it, or plays the first song again, from these
  cabs, even if the amps last pointed at the arena's;
* when the last visitor leaves, the song stops.

While the playlist is empty, walking in plays nothing and punching a cab
says so. The playlist is filled from `mods/lw_amps/cabaret/songs.lua`. Each
song there is a mono Ogg pair in that folder and one `cabaret(...)` line.
[`amps.md`](amps.md#the-cabaret-club) has the exact steps. When a cabaret
song plays, the `cabaret_revue` routine follows its clock: the band and
fans come on with the song, and leave the stage when it stops.

The songs are not join-time media. They are pushed to each visitor with
`core.dynamic_add_media` the first time that visitor comes within earshot of
the cabaret's cabs, so nobody who never visits downloads them.

The map adds no nodes or textures. Going straight from the arena to the
cabaret with `/maps` stops "Around" before the cabaret's song starts: `lw_maps`
stops the songs on stages nobody is on before it starts the one a visitor
has just arrived at.

### Concert arena

Lace Waterfall live: the one map that plays the songs. It is 49 × 13 × 49
(31,213 cells), about twice the Around arena on each side, so the stage, the
floor and the audience each get room. Reach it by walking through the Around
arena and out of its east side (the gate there points north), or with
`/maps concert_arena`.

* **The stage** runs across the north end, 33 nodes wide (local x 8–40),
  a black deck one node up with a violet lip and a stair either side of the
  front, six uplights along the lip, and the backdrop wall behind it. Two
  `lw_amps:cab`s stand on its front edge twenty nodes apart, audience-left to
  the west.
* **The song starts as you walk in.** Arriving — by the spur, by `/maps`, or
  by joining there — points `lw_amps` at the arena's cabs and plays
  `around_happy_hard` if nothing is playing anywhere. `lw_dance` hears the song
  start and puts Rubella and Lillith on the deck between the cabs and the six
  fans on the floor in front (the band itself is [`amps.md`](amps.md)'s).
  Punch a cab to stop it, or to start it again; staying does not undo a stop.
  When the last visitor walks off, a song still coming out of those cabs
  stops. A song already playing from someone else's cabs is left alone, and
  so is one started by hand while nobody is there. `/amp` and
  `/routine start lace_waterfall_around` work here as anywhere.
* **Only here are the song files sent.** They are not game media
  (runtime media in `client/web/media/songs/`, not `sounds/`), so the showcase
  never hashes or announces them; `lw_amps` sends the pair being played to a listener when it starts for
  them. A later lossless or otherwise heavier audio experiment belongs on
  this map only.
* **The floor** is a 35 × 24 checker of black and magenta wool, edged violet,
  with a front-of-house desk (planks, gold trim, a lamp at each end) on its
  centre line. **Risers** run down both sides, two one-node tiers each, so the
  back of the crowd sees over the front.
* **The truss** is the Around arena's, doubled: round the whole edge, seven
  nodes up on columns every eight, 192 cells and 64 chasing lights (eight
  whole chase periods, no seam). A second bar across the room in front of the
  stage carries lit stage lights every fourth cell, the wash on the band.
* **The lasers.** Six emitters on a truss twice as long, a lap every sixteen
  bars (64 beats at 175 bpm), so they move as fast as the Around arena's,
  each throwing a beam to a point circling the floor at radius 8.
* **The banners** are the Around arena's set, spread across a wider wall: the
  "AROUND!" sign over the stage and as the marquee, both portraits, and eleven
  Lace Waterfall banners on the backdrop and the side trusses.

### Laser serpent

The first of the two Weeks on Fire islands: a laser serpent on a night ash
field, west of the smoke caldera. Walk through the volcano and out of its
basalt tube, and the spur runs straight on from the tube's mouth, over the
water, onto the serpent's walk. The box is 35 × 16 × 35 (19,600 cells).

* **The serpent** coils two and a quarter times round a basalt obelisk north
  of the walk, from its tail on the ground to a neck nine nodes up, and rears
  its head out east towards the causeway with its mouth open: laser emitters
  for eyes, bone fangs and a forked neon tongue. Its body is two courses of
  scales. A `chase` controller over each outer scale runs the light up the
  coil from tail to neck, which is the `lw_maps:serpent_scale` lamp pair on
  the bazaar's controller.
* **The walk** is packed basalt from the causeway to a dais at the far end,
  edged both sides with neon tubes lying on the ground (thin and not walkable,
  so you can step over them). The beams sweep across it.
* **The lasers** are the Around arena's show (`lasers` in the registry), four
  emitters in red, magenta, orange and violet, with three patterns instead of
  one:
  * `coil`, the default: the emitters climb the serpent's coil, tail to neck,
    a lap every 16 s, and each beam lands on the walk and slithers along it
    the other way.
  * `sweep`: the arena's pattern, the emitters racing round the four corner
    pylons' laser caps, the beams circling a point on the walk.
  * `fan`: every emitter in the serpent's mouth, the beams swinging along the
    walk together.
* **The console** (`lw_maps:serpent_switch`) stands on the dais. Punch it or
  right click it and the show moves on to the next pattern, and everyone on
  the field is told which. The pattern belongs to the server, not to one
  player, so everyone sees the same beams. It is not saved, and a restart
  starts again on `coil`.
* **Ember pits** south of the walk: ember blocks (`lw_maps:ember_block` and
  its ashen twin) in a ring of basalt, each under a `flicker` controller, the
  caldera's lava trick at a campfire's size. They are solid, cool and
  harmless. Dead trees and low sand dunes finish the field.
* **An HOA memo** (`lw_maps:hoa_memo`) stands on a pedestal by the causeway,
  facing the walk. Punch it or right click it for the next notice: each board
  starts on a different memo and goes round all twelve before it repeats. The
  text goes to chat and to the board's infotext.

The lasers run only while someone is on the field, like the arenas'. A punch
on the console with nobody else there changes nothing anyone else can see.

### Mirror hall

The second Weeks on Fire island: a vaulted hall of mirror tiles at twilight,
after the film's mirror-mosaic hall (Shah Cheragh), east of the crystal
bazaar. Walk down the bazaar's arcade and out of its east end, and the spur
runs straight on, over the water, onto the hall's forecourt. The box is
31 × 18 × 31 (17,298 cells).

* **The forecourt** is a paved path between two reflecting pools (still
  water on glass), with lanterns on columns at their corners and an HOA memo
  by the north pool.
* **The hall** is the bazaar's glass-between-ribs vault, closed in and
  silvered. The walls are mirror tiles (`lw_maps:mirror`, the polished stone
  tile under the glass tile's highlights, with a faint glow) between violet
  wool pilasters, with a gold band where the vault springs. The vault is a
  low ellipse across the hall, mirror between violet ribs, with crystals set
  into it that catch the light. The floor is a checker of mirror and polished
  stone. The way in is a gold-framed portal in the west wall, pointed at the
  top.
* **The crystal skull** sits on a gold-edged plinth in the middle of the hall,
  facing the portal: glowing crystal (`lw_maps:crystal`) with bone teeth and
  laser emitters for eyes, which show through the glass. Uplights stand at the
  plinth's corners.
* **The gallery** runs round the north, east and south walls one storey up,
  reached by a stair along the north wall from the hall floor. It has an
  arcade of columns under it. Its parapet alternates glass and crystal, and a
  `chase` controller over each crystal sends the light round the gallery in
  one lap (the `crystal` / `crystal_dim` lamp pair).
* **The lasers.** Three emitters in cyan, violet and white circle under the
  vault, and their beams circle the skull on the floor: the arenas' `sweep`,
  at a slower lap. There is no console here.

The two islands add eleven nodes and no textures. Each one is a palette tile
re-tinted (see Nodes the pack adds). Neither island plays a song.

### Waterfall cascade

Five tiers of glowing waterfalls climbing south to a volcano, at misty
twilight, south of the snow mountain. Go through the mountain's tunnel and out
of its south mouth, and the spur carries on across the water to the
cascade's landing. The box is 40 × 28 × 52 (58,240 cells), and the longest
side, 52, runs from the landing up to the volcano.

* **The falls.** A river comes down the middle of the island in five
  terraces, each four nodes above the last. Each terrace has a stream flush
  with its top, a pool two nodes deep at its foot, and a curtain of falling
  water down the cliff to the terrace below. The highest fall comes out of a
  spring in a basalt buttress. The curtain is `lw_maps:waterfall`, an animated
  glasslike sheet that glows a little and is climbable. It is not liquid, so
  nothing flows or floods (see Not in this pack); swimming the falls is
  climbing them. The bottom basin spills out west into the sea.
* **The path** climbs the east bank in stone-brick stairs, one flight per
  cliff, and crosses back over the river on two plank bridges: one over the
  second terrace's pool, and one in front of the spring. It comes down the
  west bank the same way. Fences line the bridges, and at the top a
  railed lookout sits on the south-east terrace facing the volcano.
* **Glowing flora.** Teal and violet mushroom caps (`glow_cap`,
  `glow_cap_violet`) on pale stems in a grove by the landing, glowing trees
  (`glow_leaves`), small mushrooms and ferns (`glow_shroom`, `glow_fern`) all
  over, and vines down the cliff faces. Glow moss lines the path every few
  nodes under `chase` controllers, so a pulse of light runs up the path ahead
  of a visitor. The tree crowns' glow is a lamp pair as well
  (`glow_leaves` / `glow_leaves_dim`), and they breathe under `flicker`.
* **Hanging flowers.** Three low clouds (`lw_maps:cloud`, which glows
  faintly) hang over the falls. Morning glories (`lw_maps:morning_glory`)
  trail down from each cloud and from the lip of the top terrace's eastern
  cliff, and every few seconds one of them sheds a shower of petals. The four
  sources take turns, one at a time, round an 18-second cycle.
* **The volcano** stands at the far end, a basalt cone eight nodes over the
  top terrace with lava streaks down its flanks and a lava crater under a
  `flicker`. Every thirty seconds it erupts: a spray of flowers in four
  colours shoots out of the crater, arcs and falls, with a low rumble (the
  chapel's thunder, pitched down). The eruption is particles, so nothing
  lands, piles up or gets saved.
* **Mist and spores.** Each fall has mist rising off its pool, and spores
  drift over the mushroom grove. Both are particle spawners that `lw_maps`
  starts for a visitor when they arrive and stops when they leave
  (`ambient` in the registry).
* **Bicycles** wait at four bike racks: one by the landing and one on each of
  three terraces up the path. See Bicycles and gems.
* **Geodes** are set into the walls along the stairs and into the cliff face
  under the first terrace, in red, yellow and blue. Digging one gives a gem.
  See Bicycles and gems.

The petal showers and the eruption run on the storm's clock: whole seconds of
`core.get_gametime()`. Every visitor on the island sees the same eruption at
the same moment, and nobody else gets particles for it. The particles go out
per player, like the rainbow storm's rain.

#### Bicycles and gems

These are the one place in the atlas with a system of its own (see Not in
this pack). They live in their own mod, `lw_cascade`, so the island stays
plain map content. Its rules are in `lw_cascade/logic.lua`, with no engine
calls, and `util/content/test_luanti_web_cascade.lua` checks them headless.

**Bicycles.** A rack (`lw_cascade:bike_rack`) puts out one bike from a node
timer, so only while its block is loaded. A bike is an entity with
`static_save = false`, so none are ever saved; a fresh world, or the same
world reloaded, gets new ones from the racks.

* Punch or right-click a bike to get on. Forward pedals, back brakes and then
  backs up slowly, jump hops, and you steer by looking. Sneak gets off. Top speed is 7 nodes a second, brisk but not
  fast-move, and the bike climbs single steps.
* Every bike breaks down in the end: after 60 to 140 nodes of riding (fixed
  per bike) or 150 seconds in the saddle, whichever comes first. It throws
  its rider, says what broke ("The chain snaps and the pedals spin free."),
  turns grey and tips over, and is cleared away twelve seconds later.
* Its rack puts out the next bike 45 seconds after the breakdown, and says so
  on its infotext. So the quick way on is to find another rack.
* A bike that someone rode off and left is taken back after two minutes, and
  its rack replaces it at once.
* `/bike` says how the current ride is going (distance, and a rough sense of
  how much is left), or where the nearest rack with a bike is.

**Gems.** Seven craftitems, `lw_cascade:gem_<colour>`: red, yellow and blue
from geodes, and orange, green, violet and prism made by fusing. There is no
crafting in this game, so fusing is done in Lua:

* **In the hand:** right-click with a gem (or use it in the air) and it fuses
  with one partner from your pockets. Red + yellow = orange, yellow + blue =
  green, blue + red = violet, and a secondary with the primary it lacks makes
  a prism (orange + blue, green + red, violet + yellow). A gem with no partner
  in your pockets says what it would fuse with.
* **On the ground:** drop a gem (Q, one at a time) and it is a small physical
  gem entity. Punching it knocks it rolling, walking into it shoves it along,
  and it slows to a stop on the ground. Two gems that roll into each other and
  can fuse do, into one gem where they met. Right-click a gem on the ground to
  pick it up. Gems on the ground are saved, like dropped items, and fade
  after fifteen minutes.
* **Geodes** go dull when dug (`lw_cascade:geode_spent`, which drops nothing)
  and grow back their own colour a minute later.
* `/gems` lists the recipes.

Gems are not in the palette inventory: you dig for them. Nothing in
`lw_cascade` does damage, and nothing uses hunger or health.

### Christmas village

A snowed-in village square at blue twilight, east of the giant fruit garden.
Walk down the garden's path and out of its east end, and the spur carries on
over the water onto the village's path. The box is 40 × 24 × 40 (38,400
cells).

* **The path** comes in from the causeway under two candy-cane arches, each
  with a star and two red baubles on its lintel, between candy-cane posts and
  lamp posts, to the square. An HOA holiday memo board stands by the first
  arch (see below).
* **The tree** stands in the middle of a swept square: a brown trunk under
  fourteen courses of pine needles, every third course a little wider so it
  reads as tiers of branches, and a star on the tip, a cross of the brightest
  light there is. Two garlands of red, gold and blue baubles wind up it, half
  a turn apart, with a `chase` controller over every bauble, so the lights
  run up the tree. The baubles in between twinkle under `flicker`. Presents
  in five wrappings ring its foot, with a gap on each side to walk in to the
  trunk, and a lamp post stands on each of the square's diagonals.
* **The workshop** is a plank cabin north-east of the square, on beam
  corners, with lit windows and a red gable roof under snow. Lights hang
  along both eaves and a brick chimney comes up through the roof. Inside
  there is a fire in a brick fireplace (`lw_nodes:fire`, which does no
  damage), a rug in front of it, a workbench along the west wall piled with
  presents, and a small tree with its own star in the corner.
* **The sleigh** stands south-east of the square: red, on gold runners, with
  presents piled in the back. Four reindeer stand in harness in front of it,
  in brown wool with dead-wood antlers, and the leader has a red nose.
* **The corners**: a frozen pond (`lw_maps:ice`) with a bench on its bank to
  the south-west, two snowmen with carrot noses, red scarves and top hats to
  the north-west, and snow-capped pines all round the edge.
* **The bell tower** stands by the causeway, north of the path, and is the
  first thing you see across the water: stone brick, a pine wreath over the
  door, slit windows, and a red roof under snow with a gold finial. A plank
  stair winds round a lantern-lit newel, twelve steps to an open belfry with
  a gold bell and a rail, level with the middle of the tree.
* **The toy train** stands on its track along the south edge, facing east: a
  green engine with a red cab, a gold dome, a headlamp and a puff of smoke
  (`lw_maps:cloud`), a yellow wagon of presents and a blue one of little
  trees. The track is dark rails on plank sleepers and ends at a buffer.
* **The market** is two stalls under striped awnings, each with a lantern
  under it and goods on the counter: sweets beside the path (red and white),
  toys east of the square (green and white).
* **The gingerbread house** is north of the square: gingerbread walls on
  candy-cane corners, an icing roof with gumdrops on it (lit baubles) and a
  candy-cane ridge. Its west aisle is a stairwell down to **a cellar** under
  the floor, which nothing outside gives away. Down there are a plank floor,
  a tree the size of a sapling with its own star, a few presents, and an HOA
  holiday board.
* **The carousel** is south of the square, between the pond and the sleigh:
  a red and white deck flush with the snow, a gold pole, four mounts on
  poles at two heights, and a striped canopy with a light under each corner
  and a lantern on top.
* **Garlands** of pine hang between the square's four lamp posts, a lit
  bauble on every third node, sagging one node in the middle. They are two
  clear nodes above the ground everywhere, and where the west one meets the
  path's last lamp posts it is tied to them.
* **Small things**: icicles (`lw_maps:icicle`) hang between the lights under
  the workshop's eaves, and under the gingerbread house's and the bell
  tower's; the workshop has two stockings by the fire and shelves of toys
  along its east wall; an ice star stands on a plinth on the pond's west
  bank over an uplight; an ice swan sits on the ice.
* **Snow** falls round whoever is on the island. It is one particle spawner
  attached to the visitor, a box over their head and not over the island,
  like the storms' rain. It is the `snow` kind of `ambient` in the registry,
  and it stops when they leave.

### Weeks on Fire Christmas

Christmas the Weeks on Fire way: snow falling on ash at night, south of the
laser serpent. Walk off the south side of the serpent's field and the spur
crosses the water onto a walk edged with neon. The box is 36 × 22 × 40
(31,680 cells).

* **The walk** comes in under a candy-cane arch whose lintel is a row of
  glowing serpent scales with a star on it, between neon tubes and a mirror
  colonnade. The colonnade is mirror pillars with glass between them and a
  crystal on each pillar. The crystals chase down one side and back up the
  other. An HOA holiday memo board stands by the causeway.
* **The tree is on fire.** It is a charred basalt trunk under a cone of
  ember blocks. Most of the needles facing up flicker (`ember_block` under
  `flicker`, the laser serpent's ember pits on a tree), and two in five of
  those facing out glow without flickering, so it reads as alight from any
  side. It is festive anyway. A garland of serpent scales winds up it under
  `chase`, crystal baubles glow among the embers, and a star with a laser
  emitter at its heart stands on the tip. Presents ring the foot, a few of
  them burnt down to an ember. Embers rise off it in a particle box
  (`embers` in `ambient`). The fire is cool and solid like every ember in
  the pack: nothing here burns, spreads or does damage.
* **The lasers spiral up the tree.** This is the laser serpent's show with
  the serpent's `coil` pattern on a tree. Four emitters in red, green,
  magenta and gold climb a helix round the outside of the tree, three turns
  from the foot to above the star, a lap every 16 s. Their beams land on the
  dance floor and slither along it. The second pattern is `sweep`, the
  emitters racing round the four corner pylons' laser caps with the beams
  circling the tree.
* **The cabaret stage** is set for a Christmas revue at the south end. It
  is a black deck one node up with a gold lip, a velvet curtain behind it,
  mirror wings either side, and a gold header and velvet valance over the
  front. Bulbs (`lantern`) hang in front of the header and chase along it,
  like the cabaret club's. There is a stair up at each end of the front. On
  stage are two crystal trees with stars, presents, and the **console**
  (`serpent_switch`): punch or right click it to switch the lasers between
  `coil` and `sweep`, for everyone there.
* **The dance floor** in front of the stage is a black and magenta checker.
  A mirror ball hangs over it on a chain. Crystals and baubles with gold
  caps float round it at different heights, hung from nothing at all. A
  second HOA board stands at its west edge.
* **The west flank** has three things on it, south to north. **The HOA
  checkpoint** is a booth under ash with a lit window, and a yellow and
  black barrier (`lw_maps:hoa_barrier`) lowered across the lane beside it
  under a red light, with open ground at both ends of it. **The neon
  chapel** is the island's second landmark: black walls on mirror corners,
  gables outlined in glowing scales, crystal windows, a marquee of bulbs
  over a door three wide, and a steeple with a neon cross. Inside are four
  pews, crystal candles, and an HOA holiday board on a gold altar,
  officiating. **The chorus line** is four crystal reindeer on a black riser
  with a gold lip, all of them mid-kick, with gold antlers and footlights;
  the last has a red nose.
* **The east flank** has three more. **The champagne tower** is three tiers
  of glass round a column of gold light, with two bubbles hung from nothing
  and a magnum beside it. **The snowman** is melting into a puddle of ice
  beside the ember that is doing it, his hat already off, holding an HOA
  holiday board out at arm's length. **The gift shop** burnt down: ragged
  basalt walls on charred posts, what is left of the rafters, and a counter
  and a shelf of presents of which half are embers. A gold present is still
  up on the front beam as its sign.
* **The dressing room** is behind the stage's east wing and is not
  signposted. There is a gap in the mirror on stage. Through it are a vanity
  with bulbs round its mirror, costumes on a rack and a fan's present. A
  stage door at the back lets out onto the snow under a red light.
* **The chimney** stands on its own west of the stage, with a fire in it,
  snow on its rim, a pair of boots coming out of the top and the HOA's
  barrier in front. See holiday memo 10.
* **Snow** falls round the visitor as on the village, here on ash: the
  ground is snow with patches of dark ash, and the plaza round the tree is
  scorched basalt.

None of the second-pass pieces on either island has a lamp controller: they
are lit by always-on lanterns, baubles, crystals, scales and embers. On this
island they all stand outside the plaza (so outside the lasers' coil and the
embers' box), below the sweep track except for the chapel's steeple, which is
four nodes inside it, and off the dance floor and the walk.
`test_wof_christmas_second_pass_stays_out_of_the_show` holds them to that.

**HOA holiday memos.** Both Christmas islands have the HOA's holiday notice
board (two on the village, one of them in the cellar; four on the Weeks on
Fire Christmas), `lw_maps:hoa_holiday_memo`: the memo board with a red and green
border. Punch it or right click it for the next of ten holiday memos
(`lw_maps.HOA_HOLIDAY_MEMOS`). It works like the year-round board, which
keeps its own twelve.

The lasers run only while someone is on the island, as on the serpent's
field. The two Christmas islands add seventeen nodes and no textures (see
Nodes the pack adds). Neither one plays a song.

### Cliff Rim Overlook

East of the Christmas village, a basalt wall rises over a glowing chasm. The
32 × 30 × 32 box is 30,720 cells.

* Three ascending switchbacks follow the cliff: the middle run is cut into
  the rock, and overhangs on the outer runs enclose the trail before it
  re-emerges on the exposed face.
* Four cantilevered glass balconies give views down into the chasm, including
  the final glass lip at the top. Lava below provides a warm glow; it is the
  same harmless lava used by the smoke caldera.
* The per-player sky pairs a cool upper sky with a warm horizon and close fog.
  Leave the island and the hub's sky and time return as on the other maps.

### Sky arches

Four small platforms in a twilight sky, joined by three thin arches, east of
the rainbow storm: cross the rainbow and keep going east. The box is
28 × 36 × 28 (28,224 cells) and almost all of it is air. Under the platforms
there is only the sea, and the fog is what makes it as deep as you like.

* **The platforms** climb in a square spiral, eight nodes a flight, each one
  smaller and more open than the one below it.
  * The **landing** (9 × 9) is an islet level with the causeway: paving with a
    compass rose inlaid in it, a polished border, a fence, and a lantern post
    at each corner.
  * The **terrace** (8 × 8) has a brick deck, a fence, lantern posts and two
    glowing ferns. It floats on an inverted stepped rock that ends in a lit
    crystal.
  * The **glass-floor platform** (7 × 7) is a polished ring round a 5 × 5 floor
    of glass, with a lantern post at each corner. It has no rail, and under
    the glass there is nothing but air
    down to the sea, apart from a plumb line hung from the middle of the floor:
    a chain of fence ending in a lit crystal, so there is something far below
    to look at.
  * The **crown** (5 × 5) is an open pavilion: four posts under a thin gold
    frame, no rail, and a star on a mast in the middle. Its rock ends in a lit
    crystal like the terrace's.
* **The arches** are 11, 12 and 14 columns long, three nodes wide and one node
  thick, with nothing under them. Each is one flight of stairs, eased in and
  out with slabs and blocks, so every step up is half a node and nobody has to
  jump. A small solver in the generator (`arch_profile`) lays the half steps
  out, and a test checks that no arch ever steps up onto a full block and that
  every stair faces the way it is climbed. The whole climb from the landing to
  the crown is 63 steps, about a quarter of a minute at a walking pace, so the
  map is a place to stand in more than one to walk through: the time goes on
  the view.
* **The rings.** Every third column of an arch has a ring over it, thin and one
  node thick: stone on the first arch, glass on the second, polished stone on
  the third. Each ring has an amber lantern (`lw_maps:lantern`) at either
  shoulder and a crystal at the crown.
* **The light runs up the route.** The crown crystals are the mirror hall's
  `crystal_dim`, each under a `chase` controller, and their places in the loop
  count up the route in the order a visitor meets them, jumping two over each
  platform. So a pair of lit rings travels up the arches, one place every half
  second, which is about six nodes a second and faster than anyone walks. It
  is the bazaar's lantern chase, with no wiring and nothing to save.
  There are no lasers: the lights do the joining, and a `lasers` row would be
  the place to add them.
* **The sky** is per player, as on every map: a soft twilight (`0.22`), deep
  indigo overhead and rose at the horizon, with light fog that starts a
  quarter of the way out, so what is far under the glass floor goes hazy
  rather than ending.

The map adds no nodes, textures or entities, and no Lua beyond its registry
row and its causeway: it is stone brick, glass, polished stone, the bazaar's
lantern, the mirror hall's crystal, the star and the chase controller. It has
no mobs, no particles and no sound.

### Slot canyon

A winding slot canyon south of Cliff Rim Overlook, in the snow mountain's and
the caldera's grammar: up *and* through. The box is 20 × 28 × 28 (15,680
cells) and is solid rock apart from what is cut out of it. The rock is dyed
wool in tan, orange, brown and red strata, tilted a node every seven rows, so
the walls read as layered sandstone. The visit is a staged reveal: a dark
floor, then light shafts, then the full panorama from the rim.

* **The narrows** (local z 14 to 27) are the way in. The slot is three nodes
  wide at the floor, sways a node either way higher up, and is roofed six
  nodes over the sand floor, so the narrows are dim. They wind in a slow S-bend
  from the causeway to the gorge.
* **The veins.** Glowing moss is set low in the walls and crystal higher up,
  wherever the pattern meets a face that looks onto the slot. Eight floor-level
  alcoves hold the mirror hall's `crystal_dim`, each under a `chase`
  controller. Their places count from the mouth towards the gorge, so a pulse
  of light runs deeper into the canyon ahead of the visitor. Glow ferns and
  shrooms grow along the floor.
* **The shafts.** Three shafts cut through the roof to the rim, each wider
  than the last: a 1 × 1 shaft, then a 1 × 3, both glazed at the rim so they
  are skylights from above, and then a 3 × 3 open slit, fenced round on the
  rim. They make columns of light on the floor, and the floor gets brighter
  towards the gorge.
* **The gorge** (local x 6 to 10, z 1 to 13) is where the slot opens to the
  sky between sheer walls, eighteen nodes deep.
* **The climb.** A ledge trail switchbacks up the gorge's east wall, one node
  of rise every two steps, with a stone-brick stair at each rise. The first
  and third runs are notches in the open face. The middle run is buried in
  the rock behind them and climbs back north, with two glass windows out over
  the gorge. The trail tops out on the east rim at the gorge's south end, by a
  lantern.
* **The rim.** The rim is a flat plateau over the whole box. The gorge's edge
  is fenced, apart from a glass bridge across it at rim level, three nodes
  wide with a fence along both sides. The bridge leads to the west rim and a
  polished-stone lookout two half steps higher, with lantern posts: the full
  panorama, down into the gorge and out over the sea. North of the gorge, the
  rim walks over the narrows' roof, and the two skylights look straight down
  into the dark.
* **The sky** is a late afternoon (`0.7`), bright blue overhead with an amber
  horizon. The fog is close (56) and starts near, which keeps the depths dim
  and makes the rim the reveal.

From the mouth to the lookout is about 75 steps, so most of the three minutes
is spent looking. The map adds no nodes, textures or entities, and no Lua
beyond its registry row and its causeway: it uses dyed wool, sand, stone brick,
glass, polished stone, fences, the bazaar's lantern, the mirror hall's
crystals, the cascade's glowing moss, ferns and shrooms, and the chase
controller. It has no mobs, no particles and no sound.

### Crater rim

East of Cliff Rim Overlook, by a spur from its east beach (the overlook's
beach runs all the way round, so walk round to the east side), is a more open
version of the smoke caldera that is about nothing but the rim. The box is
36 × 22 × 36 (28,512 cells). There is nothing to go down into and no tube to
go through: the whole visit is a circuit of the crest, and the lava is what
changes as you go round it.

* **The trail up.** A ledge trail leaves the trailhead on the west face and
  climbs the outer flank, one node every four steps, round the south side to
  the crest: the caldera's ring trail. It is cut into the rock at the foot and
  eases out onto the slope as it climbs, so its last treads meet the crest from
  outside instead of cutting through its edge. About 45 steps.
* **The crest** is a walkway four nodes wide round the crater (radius 9 to 13),
  packed basalt with a polished curb along the lip. It is not level: its tread
  height is a function of the bearing (`RC_PROFILE`, in the generator), flat
  where a platform stands and easing between them at no more than a node every
  two or three steps, so it rolls through four heights (13, 15, 17, 14) and the
  lava is seen from a new angle and a new height with every step. The outer
  flank follows the crest, so the cone is tilted a little, not a perfect ring.
* **Four viewing platforms**, one at each compass point, are six-wide polished
  decks cantilevered in from the lip over the drop, each at the crest's own
  level on its bearing, so they are at four different heights:

  | Platform | Tread (local y) | Reaches in to |
  |----------|-----------------|---------------|
  | east | 13 | 6.5 from the vent |
  | north | 15 | 6.0, and the bridge starts beside it |
  | west | 17 | 5.5: the highest, under a gold-trimmed canopy on four posts |
  | south | 14 | 4.5: the lowest and closest, out over the lava's edge |

  Each has a glass parapet across its tip, so nothing stands between you and
  the lake, a fence along its sides and a lantern post at each of its outer
  corners.
* **The glass bridge** is four nodes wide and runs north to south over the
  crater, east of the vent's axis so that it crosses the lake's near edge and
  not its middle. About 16 nodes of it are glass, over the crater; it is
  polished stone where it lands on the crest, with a fence along both sides,
  and both feet are at the same level (15), the north one beside the north
  platform. The crest steps up a node at the south foot to meet it. It crosses
  *part* of the crater: a shortcut from the north side to the south, not a way
  to anywhere new.
* **The lava lake** (`lw_maps:lava`, dyed glowing wool, harmless and solid) is
  80 nodes of it at the crater floor, nine nodes below the lowest platform, with
  a `flicker` controller over about one lava node in three: the caldera's lake
  with the caldera's lamp pair (`lava` and `lava_crust`). Two basalt spires
  stand in it, one capped with crust, so the lava has something to move
  against as you walk round.
* **The lamp posts.** Sixteen lantern posts stand on the crest's outer edge,
  one every 22.5 degrees (thirteen are placed; the others would stand on the
  trail's top, a deck or the bridge's foot), each under a `chase` controller
  whose place is its bearing's, so a pair of lit lanterns runs round the crater
  with no wiring.
* **A shell, not a fill**, like the caldera: the cone is generated solid, the
  trail and decks are cut and built, and every node of rock more than two from
  open space is emptied. The test checks the walls and that no visitor can see
  into the hollow (`check_shell`, shared with the caldera).
* **The atmosphere** is the caldera's overcast red hour, deeper and a little
  closer: `0.32`, a deep red sky over a burnt-orange horizon, and warm fog at
  56 that starts at a fifth of the way out, so from the crest the far side of
  the crater is a warm silhouette and the lava is the brightest thing in it. As on
  every map it is per player, and the hub's sky returns when you leave. Embers
  rise off the lake for whoever is on the map (an `ambient` box over the
  lake, as on the Weeks on Fire Christmas).

The walk is about 45 steps up and about 85 to the far side of the crest, so
most of the three minutes is spent looking. The map adds no nodes, textures,
entities or sounds, and no Lua beyond its registry row and its causeway: it is
basalt and packed basalt, polished stone, glass, fences, columns and gold trim,
the bazaar's lantern, the caldera's lava and the two lamp controllers. It has
no mobs and no sound.

### Storm coast

Sea cliffs under a thunderstorm, west of the lighthouse tide, by a spur off
its west beach. The box is 36 × 20 × 36 (25,920 cells): a headland along the
east side and still water to the west, with fog close enough that the sea
has no far edge.

* **The cliff path.** The causeway lands on the east meadow, and a paved walk
  runs west to the coast, where the path turns south along the cliff top. It
  is three wide and winds a few nodes east and west as it goes, with a fence
  along the sea side and lantern posts on the landward side every fourth row.
  It climbs from the meadow (3) to the north point (9), drops to the low
  ledge (6) and climbs again to the headland (12), one node at a time on a
  stone-brick stair, so nobody has to jump (`SC_PROFILE`, in the generator).
  The east side of the cliff falls back to the meadow in grassy steps.
* **Three overlooks** open off the path's rail on the sea side, each railed on
  its three other sides with lantern posts on its seaward corners, each at a
  different height and facing a different rod:

  | Overlook | Tread (local y) | Deck | Looks at |
  |----------|-----------------|------|----------|
  | north point | 9 | polished stone | the shipwreck below, and the rod on its mast |
  | low ledge | 6 | stone brick | the sea stack close in front, and its rod |
  | glass platform | 12 | polished stone, its outer three columns glass | the skerry pillar's rod, and the coast back north |

  The glass platform reaches seven nodes out from the cliff on the south
  headland; under its glass there is nothing but air and the water.
* **The shipwreck** is aground below the north point: a listing plank hull,
  its bow stove in and its deck broken, a dead-wood mast with a yard still
  standing, and a spar fallen across it.
* **The ruined jetty** runs out from the sand cove north of the path. Its
  boards are walkable to a break two thirds of the way out, with two piles
  standing in the gap; past it the rest sags to the water with boards missing.
* **Lightning rods.** Four, all offshore, so a bolt never comes down on the
  path: on the sea stack, on a skerry pillar, on the wreck's mast and on the
  jetty's last pile, each a fence post on a gold cap (`SC_RODS`).
* **The storm** is the rainbow storm's and the thunder chapel's: rain on
  whoever is on the island, a flash and a bolt onto the next rod every few
  seconds, and thunder after it (`storm` with `thunder = "lw_thunder"`). The
  sky is slate over a grey-green horizon (`0.3`) with fog at 48 that starts
  close, so from every overlook the water fades out instead of ending.

The walk from the causeway to the glass platform is about fifty steps, and
the jetty is thirty the other way, so most of the three minutes is spent at the rails. The map adds no nodes,
textures, entities or sounds, and no Lua beyond its registry row and its
causeway: stone, sand, grass, paving, the stone-brick stair, polished stone,
glass, planks, beams, dead wood, fences, columns, gold trim, the bazaar's
lantern and the chase controller.

### Crystal tower

A tall, hollow tower on a small round islet, east of the crater rim by a spur
off its east beach. The box is 26 × 44 × 26 (29,744 cells): the tower is
11 × 11 and 35 nodes to its crown, and everything round it is the islet, the
sea and a miniature landscape made to be looked at through its windows.

* **The walk in.** The causeway lands on a paved walk that runs east to the
  door in the west face, framed in gold, under the west arch and between two
  beds of glowing flora.
* **The tower** is dyed wool, a course of colour for each turn of the stair
  (violet, blue, magenta, cyan from the bottom up), with glass ribs up its four
  corners. Inside it is hollow: a square well, 3 × 3 clear from the glowing
  moss and the crystal at its foot to the crown, ringed by a glass rail.
* **The stair** climbs the inside of the walls round the well, two nodes
  wide, four full turns. Each side's run is five slices, two of them stone
  brick stairs facing the way they are climbed, between polished corner
  landings, so it rises two nodes a side and eight a turn (`ct_tread`, in the
  generator), with a lantern at the inner corner of every landing. It is about
  90 steps from the causeway to the crown.
* **The windows.** At the middle of every side of every turn is a window, three
  by three panes of glass in a gold frame, fourteen in all (the last two sides
  of the top turn would stand above the crown, which is the view there). Each
  turn's windows sit a node further along their wall than the turn below
  (`CT_SHIFT`), and each turn frames a different piece of the landscape
  outside (`CT_VIEWS`):

  | Turn | Windows frame |
  |------|---------------|
  | 1 | a bed of glowing ferns and shrooms on the islet, looked down on |
  | 2 | a slender stone-brick arch standing in the sea, its gold keystone and lantern at eye height; the west one spans the walk in |
  | 3 | a floating rock off to one side and a little below, glowing moss, ferns and a crystal hung under it |
  | 4 | a smaller rock further out and higher, seen almost level, with the sea far below |

  Inside each window a `crystal_dim` hangs over the stair under a `chase`
  controller, and their places count up the climb, so a light runs up the
  tower ahead of whoever is on the stair.
* **The crown** is open: a polished deck over the walls with a glass railing
  all round, a glass oculus over the well to look straight down the tower,
  lantern posts on three corners and a slim crystal spire with a star on the
  oculus. The stair comes up through an L-shaped hatch at its north-west
  corner, railed in glass on its open sides.
* **The sky** is a saturated twilight (`0.18`): violet overhead, cyan at the
  horizon, with light fog that starts well out, so the floating rocks stand
  against colour and the glowing flora carries the lower views.

The map adds no nodes, textures, entities or sounds, and no Lua beyond its
registry row and its causeway: dyed wool, glass, gold trim, stone brick and
its stair, polished stone, stone, grass, sand, paving, the bazaar's lantern,
the mirror hall's crystals, the cascade's glowing moss, ferns and shrooms, the
Christmas star, columns and the chase controller. It has no mobs, no
particles and no sound.

### Alpine ridge

A high ridge walk at a pale blue hour, west of the waterfall cascade by a spur
off its west lawn. The box is 37 × 14 × 9 (4,662 cells), the smallest in the
pack and on purpose: it is what was left of the pack's cell budget, so the map
was fitted to the budget rather than the budget raised for it (see Budget). The
route runs east to west along the middle of the box, three nodes wide, from the
causeway to the far summit, and the sea is in view the whole way: the ridge
falls away three nodes for every node out.

* **The walk in.** The causeway lands on a paved landing at the east end,
  railed on both sides, with a lantern post at each side of the way up.
* **The climb.** Seven stairs of packed snow, one node a column, facing the way
  they are climbed, with a fence down both sides and lantern posts along it,
  take the route up the east spur to the first viewing platform.
* **The first platform.** A polished deck, 5 × 7, seven nodes above the
  ground, railed all round but the ways on and off, with a compass inlaid in
  brick and a gold stud at its heart, and a lantern post on each corner.
* **The alcove.** A step down to the saddle, and at the exact middle of the
  route a small shelter cut into the south side: stone-brick walls on three
  sides, a plank roof and floor, a window of ice in the west wall onto the gap,
  a bench of plank slabs along the back and a lantern over it that gutters
  (`flicker`). It is open to the walk, so it is somewhere to stop, not a
  detour.
* **The ice bridge** is the centrepiece: nine nodes long, three wide and one
  thick, over open water with nothing beside it and nothing under it but a few
  icicles. The middle row is clear ice you can see the sea through, the edges
  are packed ice with a cold `crystal_dim` set in them every other column. It
  has no rail: the drop, seven nodes to the sea, is visible on both sides.
* **The far summit.** Two stairs up from the bridge's end is the second
  platform, a node higher than the first and the high point of the route, with
  a gold cross inlaid in its deck, a flagpole with a red pennant, and the
  same rail and lantern posts.
* **The distant peaks.** Behind the south flank, two ranges of peaks one node
  thick stand in the sea: a far row of packed snow and a nearer, bluer row of
  packed ice, each with a white cap and the tallest behind the platforms. They
  are silhouettes, not places: nobody can walk onto them, and with the fog
  they read as distance, although the nearest is only three nodes from the
  path. Nothing in them is a prop, a light or a rail.
* **The lights.** Sixteen `chase` controllers, over the lantern posts and the
  bridge's crystals, count up the route in the order a visitor meets them, so a
  pulse of light runs ahead of whoever is on the way to the far summit.
* **The sky** is bright overcast turning to blue hour (`0.5`): a pale blue sky
  over a paler horizon and a light fog from close in, so the distant peaks
  grey out and the drop under the bridge does not.

It is 33 steps from the walk in to the far platform: a stroll of seconds,
though the views are what keep a visitor there. The budget left no room for a
longer route; a bigger box would take a deliberate raise (see Budget).

The map adds no nodes, textures, entities or sounds, and no Lua beyond its
registry row and its causeway: stone, packed snow and its stair, snow, packed
ice, ice, polished stone, stone brick, planks and their slab, paving, fences,
columns, wool, gold trim, the bazaar's lantern, the mirror hall's crystal and
the lamp controllers. It has no mobs, no particles and no sound.

## Getting there

* Walk. A causeway leaves the plaza for every map, each with a gate whose
  posts are topped with something from the map it points at, and a poster that
  says what is over there. The islands sit in one sea, so between them there is
  water rather than a view of the void.
* `/maps` lists the maps; `/maps <id>` travels to one (`/maps halloween_storm`
  for the thunder chapel, `/maps cabaret` for the cabaret club,
  `/maps laser_serpent` and `/maps mirror_hall` for the Weeks on Fire
  islands, `/maps waterfall_cascade` for the falls, `/maps christmas` and
  `/maps wof_christmas` for the two Christmas islands, `/maps sky_arches` for
  the arches, `/maps crater_rim` for the crater rim, `/maps storm_coast` for
  the storm coast, `/maps crystal_tower` for the crystal tower, `/maps alpine_ridge` for the
  alpine ridge). It emerges the area
  around the spawn first and moves the visitor only once that is done, because
  the islands are far enough out that a visitor moved straight away can arrive
  before the chunk does and fall through the place it will be.

The islands are placed when their chunks are first generated, like the rest of
the showcase, so an island added to the pack appears in worlds created after
it. A world that already generated that stretch of sea keeps it;
`/lw_schem place map_<id>` stamps the committed schematic there anyway.

## Editing them

The maps are generated, not authored in game:

```sh
python3 util/content/generate_luanti_web_maps.py
python3 util/content/generate_luanti_web_maps.py --dump map_halloween   # character map
```

It is deterministic and uses only the standard library, like every other asset
in the pack; rerunning it on an unchanged tree produces an empty diff.

Geometry is why: the maps are cones, ellipsoids and a helical ramp, and doing
that arithmetic once at build time keeps it off the browser's application
worker, where chunk generation competes with the compositor. `.mts` is the
committed form because it keeps `param2` (a theater seat still faces the stage,
a chase controller knows its place in the loop) and compresses all twenty-three
maps to about 46 KiB.

Once they are stamped into a world, `/lw_schem place map_halloween` puts the
committed file back over an existing world, the same as any other piece.

`util/content/test_luanti_web_maps.py` flood-fills each map from its spawn
under a player's movement rules and asserts that every landmark is standable
and connected — the tunnel mouths, the cellar, the attic, the summit, the
inside of the watermelon, the lantern room, the dome's crown, the observation
lip. If a change walls off a route, that test says so. The walker moves across
at its own height with body and head clear, falls at most six nodes, and steps
up one node only with room to jump or onto a stair or slab — so a wall is a
wall, even with a cave on the far side of it.

## Adding a map

A new map is a generator function and a registry row; nothing else in the pack
has to learn about it. In order:

1. **Generator.** Write `build_<name>() -> Build` in
   `util/content/generate_luanti_web_maps.py` and add a `MapSpec` for it to
   `SPECS` with its size and local spawn. Build from `lw_nodes` tiles and the
   `lw_maps` props; a new node goes in `lw_maps`, never in the `lw_palette`
   group (see below). Keep the box at or under 65,536 cells (see Budget); a
   map of a few tens of thousands is the norm.
2. **Schematic.** Run the generator and commit `map_<id>.mts`. Rerunning it on
   an unchanged tree must be an empty diff.
3. **Registry.** One `lw_maps.register` row in `mods/lw_maps/init.lua`, in the
   same order as `SPECS`: `id`, `size`, `origin` (the footprint's minimum
   corner, at `y = BASE`) and `spawn` are all it needs. Atmosphere is optional
   — `day_night_ratio` plus a `sky = lw_maps.sky({...})` built from a handful
   of colours and a fog distance. Moving props go in `entities` with map-local
   positions. Weather is `storm = {rods = {...}}`: rain while someone is on
   the map, and lightning onto those map-local rods (see Rainbow storm), with
   `thunder = <sound>` in it for a roll of thunder after each strike (see
   Thunder chapel). An optional looping soundtrack that is not join-time
   media is `organ = {at, sound}` (see Thunder chapel). A
   stage is `amps = {left, right, song}`, the two sound sources one node above
   its cabs, or `amps = {left, right, playlist}` for a stage whose songs are
   added later (see Cabaret club), and racing lights are `lasers = {track, target, colors, ...}`
   (see Around arena). Add `patterns = {...}` and the geometry they need to
   `lasers`, and an `lw_maps:serpent_switch` anywhere on the map cycles them
   (see Laser serpent). The schematic defaults to `map_<id>`.
4. **Causeway.** A `maps.causeways()` entry in `mods/lw_world/maps.lua`: a list
   of legs from the plaza's edge to the map's, a gate inside the plaza, a post
   and a poster. The north side of the plaza is the hub tour, so a map that is
   not due west, south or east leaves by a side of the plaza and turns in open
   water. The plaza has no free faces left, so a new map is a spur: give the
   entry `from = <map id>`, start its first leg three nodes off that map's
   footprint, and stand the gate on its beach (see the concert arena, laser
   serpent and mirror hall). The water, the beach and the rails follow from
   the legs.
5. **`/maps`.** Nothing to do: it lists every registered map and emerges the
   spawn's neighbourhood before it moves anyone.
6. **Landmarks.** An entry in `LANDMARKS` in `test_luanti_web_maps.py` naming
   every place a visitor has to be able to walk to from the spawn. The test
   refuses a map without one.
7. **Budget.** `python3 util/content/test_luanti_web_maps.py` prints the pack's
   cells and the Lua heap it keeps, checks that every cell reads back through
   the loader's encoding, and fails past the budget.
8. **Docs.** A row in the table above and a walkthrough.

The harness `util/content/test_luanti_web_maps.lua` then checks the registry
(spawn inside the footprint, no overlaps with other islands or the hub) and
walks the causeway: it has to reach the spawn from the plaza without crossing
another island, another causeway, a hub building or the hub tour, and every
deck cell has to be paved with head room once the whole atlas is built.

## Not in this pack

`games/rollercoaster` and `games/log_ride` stay their own games. Each keeps
its `game.conf` and its singlenode world. Track segments and a flume stay
there: this atlas does not stamp them, `lw_world` ships no coaster or flume
schematic, and `lw_maps` registers no track, cart, or flume nodes.

Carts and flowing water are whole-system demos. A plaza island made of either
one would fight the three rules these maps are built to:

* the authored-node budget — about 120,000 cells when this boundary was set;
  Budget below is the cap that applies now (600,000)
* a walk of about three minutes
* no new system on an island

The waterfall cascade keeps to the spirit of these rules. Its falls are a
glasslike sheet, not flowing water. Its bicycles and gems are a new system,
but a small one that was asked for (issue #113). It sits in its own mod,
`lw_cascade`, and saves no bikes; nothing in `lw_maps` depends on it.

`games/spire_tunnel` and `games/flower_island` stay separate for the same
reason. None of the four is an island in this atlas.

`/maps` travels between islands in this atlas. Entering one of those games is
world switching, and that belongs to the launcher. A later plaza poster may
name them. It offers no `/maps` trip into another world until that switch
exists.

`util/content/test_luanti_web_maps.py` refuses a committed schematic, a
generated map, or an `lw_maps` node from those games.

## Nodes the pack adds

`lw_maps` registers ninety-two nodes. They are deliberately **not** in the
`lw_palette` group — that group builds the material library's pedestals and the
room is full — so they appear in the palette inventory (`i`) but not in the
library. Everything else the maps are built from is a `lw_nodes` tile.

| Node | For |
|------|-----|
| `pumpkin`, `jack_o_lantern` | the lane, the patch, the gate posts |
| `hay` | bales in the patch and the attic |
| `cobweb` | corners, branches, the cellar |
| `bone` | gravestones |
| `dead_wood` | bare trees, lantern posts, the entrance arch |
| `flicker`, `chase` | lamp controllers (not in the inventory) |
| `snow`, `packed_snow`, `slab_packed_snow`, `stair_packed_snow` | the mountain, the trail, the ramps |
| `ice`, `packed_ice` | the ice cave |
| `torch` | cave lighting |
| `leaves`, `pine_leaves` | the garden canopy and the pines |
| `vine` | the patch and the canopy |
| `juice_red`, `juice_green` | the juice channel |
| `lantern`, `lantern_off` | the bazaar's chasing stall lanterns and its lamp posts |
| `basalt`, `packed_basalt` | the caldera's cone, its trail and its tube |
| `lava`, `lava_crust` | the caldera's lava lake and the gate posts that point at it |
| `stage_light`, `stage_light_off` | the arena's chasing truss lights and its gate posts |
| `around_sign_1` … `_5` | "AROUND!", over the arena's stage and its entrance |
| `lace_banner_1` … `_3` | the Lace Waterfall banners on the backdrop and the side trusses |
| `portrait_rubella_1` … `_8`, `portrait_lillith_1` … `_8` | the band's portraits on the backdrop |
| `serpent_scale`, `serpent_scale_off` | the laser serpent's body, chased from tail to neck |
| `laser_block` | static laser emitters: the serpent's and the skull's eyes, the pylon caps, the gate posts |
| `neon_tube` | the serpent's walk edging and its tongue (thin, not walkable) |
| `ember_block`, `ember_block_off` | the ember pits, under flicker controllers |
| `mirror` | the mirror hall's walls, vault and floor |
| `crystal`, `crystal_dim` | the mirror hall's skull, vault glints and chasing parapet |
| `hoa_memo` | a notice board that reads out the next HOA memo when punched |
| `serpent_switch` | the console that changes the laser serpent's pattern |
| `waterfall` | the cascade's falling water: animated, glowing, climbable, not liquid |
| `glow_shroom`, `glow_fern`, `morning_glory` | the cascade's small glowing plants and its hanging flowers |
| `glow_cap`, `glow_cap_violet`, `glow_stem` | the cascade's giant mushrooms |
| `glow_leaves`, `glow_leaves_dim` | the cascade's glowing tree crowns, breathing under `flicker` |
| `glow_moss`, `glow_moss_dim` | the cascade's path lights, chased up the path |
| `cloud` | the low clouds the morning glories hang from |
| `present_red`, `_green`, `_blue`, `_gold`, `_violet` | wrapped presents on both Christmas islands |
| `candy_cane` | the Christmas arches and the village path's posts |
| `bauble_red`, `bauble_gold`, `bauble_blue` and their `_off` twins | the village tree's chasing garland and its twinkling baubles, the cabin's eaves, the floating ornaments |
| `star` | the stars on the trees and the arches |
| `hoa_holiday_memo` | a notice board that reads out the next HOA holiday memo when punched |
| `gingerbread` | the village's gingerbread house |
| `icicle` | under the village's eaves (thin, not walkable) |
| `hoa_barrier` | the Weeks on Fire Christmas checkpoint's barrier and the one in front of the chimney |

`lw_cascade` adds five more, for the cascade only: `bike_rack`,
`geode_red`, `geode_yellow`, `geode_blue` and `geode_spent`.

The banner cells are cut from one image each by `lw_maps.register_banner`
with `[sheet`, in reading order from the top left, and are not in the
inventory: a single cell of a portrait is not something anyone builds with.

Ten new textures cover all of it: the rest are the existing tiles re-tinted
with `[multiply`, the same trick the sixteen wool cubes use. An eleventh,
`lw_rain.png`, is the rainbow storm's rain and lightning, and no node uses it.
Four more are the arena's banners: `lw_around_sign.png`, `lw_lace_banner.png`
and the two portraits. The eleven Weeks on Fire nodes add none: all of them
are palette tiles re-tinted. The waterfall cascade adds seven, each 16 pixels
across: `lw_waterfall.png` (eight animation frames), `lw_glow_shroom.png`,
`lw_glow_fern.png` and `lw_morning_glory.png` for its plants, and three
particles, `lw_petal.png`, `lw_bloom.png` and `lw_mist.png`. Its giant
mushrooms, glowing trees, moss and clouds are palette tiles re-tinted.
The seventeen Christmas nodes add none either: the presents, the candy cane,
the gingerbread's icing, the barrier's bands and the holiday board's border
are palette tiles re-tinted with ribbons and stripes painted on by `[fill`,
the icicles are the ice tile on a node box, and the snow and the embers are `lw_mist.png`.
`lw_cascade` ships four textures of its own (a gem, a geode's crystal, and
the bicycle's paint and parts) and a low-poly bicycle mesh,
`lw_bicycle.obj` (24 KiB, 204 faces).
They are regenerated by `util/content/generate_luanti_web_textures.py` along with
everything else.

### Lamp controllers

Both controllers are airlike nodes that drive the lamp one node below them,
from a node timer, which only runs while the block is loaded — a map nobody is
on costs nothing. They switch a lamp for its twin from a registered pair
(`lw_maps.register_lamp_pair(lit, unlit)`); the jack-o'-lantern and the
pumpkin are the first pair, the bazaar's lantern, the caldera's lava, the
arena's truss light, the serpent's scales, the embers, the mirror hall's
crystals, the cascade's tree crowns and moss, and the three Christmas baubles
the others, and a map that wants its own kind of lamp registers two nodes and
reuses both controllers. Neither will grow a lamp where a visitor dug one
out.

* `flicker` gutters on a fixed pattern, phase-offset by position.
* `chase` lights lamps one after another round a loop. A controller's place in
  the loop is its `param2`, which the schematic keeps, and every controller
  reads the same clock, so lamps in different map blocks agree on whose turn it
  is without any wiring between them.

## Budget

`lw_world` keeps each schematic **run-length encoded**, one X row at a time,
in two Lua strings (`lw_world/schems.lua`): three bytes per run (node,
`param2`, length) and three bytes per row to find it. A map is mostly air and
runs of the same block, so it costs its runs, not its box. A string costs its
bytes, where the two arrays this replaced (node and `param2`, one slot per cell,
air included, sixteen bytes a slot, rounded up to a power of two) cost
**1 MiB up to 32,768 cells and 2 MiB up to 65,536**. Measured with the real
loader under Lua 5.1:

| | arrays (before) | run-length (now) |
|---|---|---|
| eleven maps kept for the session | 10.0 MiB | 110 KiB |
| thirteen maps kept (with the Weeks on Fire islands) | — | **127 KiB** |
| busiest map (halloween, 25,920 cells) | 1.0 MiB | 17 KiB |
| snow mountain (44,800 cells) | 2.0 MiB | 16 KiB |
| concert arena (31,213 cells) | 1.0 MiB | 9 KiB |
| Around arena (7,500 cells) | 0.25 MiB | 5 KiB |
| laser serpent (19,600 cells) | — | 7 KiB |
| mirror hall (17,298 cells) | — | 10 KiB |
| fourteen maps kept (with the waterfall cascade) | — | **146 KiB** |
| waterfall cascade (58,240 cells) | — | 19 KiB |
| sixteen maps kept (with the two Christmas islands) | — | **168 KiB** |
| Christmas village (38,400 cells), first pass | — | 11 KiB |
| Weeks on Fire Christmas (31,680 cells), first pass | — | 11 KiB |
| Cliff Rim Overlook (30,720 cells) | — | 10 KiB |
| seventeen maps kept (with Cliff Rim Overlook) | — | **179 KiB** |
| Sky arches (28,224 cells) | — | 9 KiB |
| eighteen maps kept (with the sky arches) | — | **188 KiB** |
| Slot canyon (15,680 cells) | — | 9 KiB |
| nineteen maps kept (with the slot canyon) | — | **197 KiB** |
| Crater rim (28,512 cells) | — | 16 KiB |
| twenty maps kept (with the crater rim) | — | **212 KiB** |
| Storm coast (25,920 cells) | — | 8 KiB |
| twenty-one maps kept (with the storm coast) | — | **220 KiB** |
| Crystal tower (29,744 cells) | — | 18 KiB |
| twenty-two maps kept (with the crystal tower) | — | **239 KiB** |
| Alpine ridge (4,662 cells) | — | 3 KiB |
| twenty-three maps kept (with the alpine ridge) | — | **242 KiB** |
| Christmas village, second pass (same box) | — | 16 KiB |
| Weeks on Fire Christmas, second pass (same box) | — | 15 KiB |
| twenty-three maps kept (after the Christmas islands' second pass) | — | **250 KiB** |
| load peak, Christmas village | — | 9.5 MiB |
| load peak, waterfall cascade | — | 13.8 MiB |
| load peak, snow mountain | 12.6 MiB | 10.9 MiB |

What is left of the load peak is the engine's: while a map loads,
`read_schematic` hands the loader one small table per cell (about 250 bytes
each), and that exists in full for a moment before the loader packs it and the
collector takes it back. It is now the ceiling on how big one map can be.

`util/content/test_luanti_web_maps.py` measures both, by running `lw_world`'s
own loader over every committed map under Lua 5.1
(`measure_luanti_web_maps_heap.lua`), and first checks that every cell of
every map reads back through the encoding as the node and `param2` it was
saved with (plus a synthetic piece with runs past 255 cells, never-place and
`ignore` cells). It fails when:

* the maps keep more than **512 KiB** between them, or one keeps more than
  **64 KiB** (a map that does not compress, like noise, would);
* loading one map peaks past **16 MiB**;
* one map's box passes **65,536** cells (`MAX_MAP_VOLUME`);
* the pack's total box volume passes **600,000** cells (`NODE_BUDGET`). This
  is a creep guard on how much world has to be generated and meshed, no longer
  a heap figure: the twenty-three maps are 599,948 cells, leaving 52.

The limits used to be set by the box: a 120,000-cell cap before the cost was
measured, then 200,000 to 272,000 cells against an 8 to 10.5 MiB kept-heap cap,
raised one map at a time (the Around arena, thunder chapel, cabaret club and
concert arena each took a MiB or a quarter of one). With run-length storage the
heap stopped being the constraint, so the heap cap was re-based on the
measurement (110 KiB for eleven maps, capped at 512) and the cell cap at
512,000. The two Weeks on Fire islands took it to 127 KiB and 308,166 cells,
the waterfall cascade to 146 KiB and 366,406, and the two Christmas islands
to 168 KiB and 436,486; Cliff Rim Overlook brings them to 179 KiB and
467,206, the sky arches to 188 KiB and 495,430, and the slot canyon to
197 KiB and 511,110, inside both caps. That left 890 cells, so the crater
rim (28,512 cells, 15.7 KiB kept, a 6.8 MiB load peak, well under the
cascade's 13.8) raised the cell cap on purpose, from 512,000 to 540,000, with a
new measurement in `wasm_porting.md`: the pack is 20 maps, 539,622 cells and
212 KiB. The heap cap, the per-map cap and the load-peak budget did not move.
That left 378 cells, so the storm coast (25,920 cells, 8.2 KiB kept, a
6.2 MiB load peak) raised the cell cap on purpose again, from 540,000 to
570,000, with a new measurement in `wasm_porting.md`: the pack is 21 maps,
565,542 cells and 220 KiB. The other caps did not move. That left 4,458,
too few for a tower of any height, so the crystal tower (29,744 cells,
18.5 KiB kept, a 7.2 MiB load peak) raised it on purpose again, from 570,000
to 600,000, with a new measurement in `wasm_porting.md`: the pack is 22 maps,
595,286 cells and 239 KiB. The other caps did not move. That left 4,714,
and the alpine ridge did not raise it: it was fitted to them (a 37 × 14 × 9 box
of 4,662 cells, 3.3 KiB kept, a 1.2 MiB load peak), so the pack is 23 maps,
599,948 cells and 242 KiB. The Christmas islands' second pass added set pieces
inside their boxes, which costs runs and no cells: the village went from 10.8
to 15.8 KiB kept and the Weeks on Fire Christmas from 11.3 to 14.7, so the pack
is still 599,948 cells and now keeps 250 KiB. The next map needs another
deliberate raise. The
cascade is the biggest box in the pack (58,240 cells, under
`MAX_MAP_VOLUME`), and its 13.8 MiB load peak is the closest any map comes to
the 16 MiB budget. Raise them on
purpose, with a new measurement in `wasm_porting.md`, rather than squeeze a map
to fit.

Two more guards in the same file cover what a map costs the *server*:

* `test_stamp_work_per_call` splits every map over the 80-node mapchunks it
  falls in (the singlenode mapgen's chunks start at -32) and fails when one
  chunk would receive more than **48,000** cells, because `lw_world`'s
  `on_generated` stamps that many in one call. The snowy mountain is the
  heaviest now (44,800 in one chunk, about 3 ms of Lua here). The Lua is not
  where a chunk's time goes (the engine's own per-chunk work is, 195-270 ms
  natively in Debug); see "Server step budget" in `wasm_porting.md` for what
  was measured and what it implies.
* `test_sliced_place_matches_the_loader` fails if a committed schematic has a
  placement probability other than always/never, or a Y-slice probability
  other than always. `/lw_schem place` hands the file to the engine on the web
  build (`core.place_schematic_sliced`), which would roll those where the
  loader above always places. The schematics themselves are about 38 KiB on disk and the twenty-two
to fit. The schematics themselves are about 46 KiB on disk and the twenty-two
textures about 11 KiB. The sounds are the lighthouse horn (4 KiB) and the chapel's three
thunder rolls (24 KiB). The chapel's organ slot and the cabaret's song slot are
empty and cost nothing until files are dropped into them (see Thunder chapel
and Cabaret club).
See the content budget in `wasm_porting.md`.
