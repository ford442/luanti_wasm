// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

#include "test.h"

#include "dummymap.h"
#include "gamedef.h"
#include "mapgen/mg_schematic_sliced.h"
#include "nodedef.h"
#include "voxelalgorithms.h"
#include <algorithm>
#include <limits>

namespace {

// A schematic whose node names are already resolved to the test game's ids.
class ResolvedSchematic : public Schematic {
public:
	void resolved(const NodeDefManager *ndef)
	{
		m_ndef = ndef;
		reset(true);
	}
};

// Cheap deterministic noise, so the two halves of a comparison agree.
struct Lcg {
	u32 state;
	u32 next()
	{
		state = state * 1664525u + 1013904223u;
		return state >> 8;
	}
};

constexpr v3s16 SCHEM_SIZE(37, 21, 29); // crosses several mapblocks on every axis
constexpr v3s16 ORIGIN(-11, 5, 7); // and starts mid-block

}

class TestSchematicSliced : public TestBase {
public:
	TestSchematicSliced() { TestManager::registerTestModule(this); }
	const char *getName() { return "TestSchematicSliced"; }

	void runTests(IGameDef *gamedef);

	void testSlicesAreBounded(IGameDef *gamedef);
	void testSameEndStateAsOneShot(IGameDef *gamedef);
	void testStepsFinish(IGameDef *gamedef);

private:
	static std::unique_ptr<Schematic> makeSchematic(const NodeDefManager *ndef);
};

static TestSchematicSliced g_test_instance;

void TestSchematicSliced::runTests(IGameDef *gamedef)
{
	TEST(testSlicesAreBounded, gamedef);
	TEST(testSameEndStateAsOneShot, gamedef);
	TEST(testStepsFinish, gamedef);
}

////////////////////////////////////////////////////////////////////////////////

std::unique_ptr<Schematic> TestSchematicSliced::makeSchematic(const NodeDefManager *ndef)
{
	const content_t palette[] = {
		CONTENT_AIR, t_CONTENT_STONE, t_CONTENT_TORCH, t_CONTENT_WATER, CONTENT_IGNORE,
	};
	auto schem = std::make_unique<ResolvedSchematic>();
	const u32 volume = SCHEM_SIZE.X * SCHEM_SIZE.Y * SCHEM_SIZE.Z;
	schem->flags = 0;
	schem->size = SCHEM_SIZE;
	schem->schemdata = new MapNode[volume];
	schem->slice_probs = new u8[SCHEM_SIZE.Y];
	Lcg rng{12345};
	for (u32 i = 0; i != volume; i++) {
		const u32 r = rng.next();
		u8 param1 = MTSCHEM_PROB_ALWAYS;
		if (r % 7 == 0)
			param1 = MTSCHEM_PROB_NEVER;
		else if (r % 11 == 0)
			param1 = MTSCHEM_PROB_ALWAYS | MTSCHEM_FORCE_PLACE;
		schem->schemdata[i] = MapNode(palette[(r >> 4) % 5], param1, (r >> 12) & 0xff);
	}
	for (s16 y = 0; y != SCHEM_SIZE.Y; y++)
		schem->slice_probs[y] = MTSCHEM_PROB_ALWAYS;
	// A slice that is never placed, and one that cannot be missed.
	schem->slice_probs[3] = 0;
	schem->slice_probs[4] = MTSCHEM_PROB_ALWAYS;
	schem->resolved(ndef);
	return schem;
}

static void prepare(DummyMap &map, v3s16 bpmin, v3s16 bpmax)
{
	map.fill(bpmin, bpmax, MapNode(CONTENT_AIR));
	// Something for a non-forced place to leave alone.
	Lcg rng{777};
	const v3s16 lo = bpmin * MAP_BLOCKSIZE;
	const v3s16 hi = (bpmax + v3s16(1, 1, 1)) * MAP_BLOCKSIZE - v3s16(1, 1, 1);
	for (int n = 0; n < 4000; n++) {
		v3s16 p(lo.X + rng.next() % (hi.X - lo.X + 1),
				lo.Y + rng.next() % (hi.Y - lo.Y + 1),
				lo.Z + rng.next() % (hi.Z - lo.Z + 1));
		map.setNode(p, MapNode(t_CONTENT_STONE, 0, n & 0xff));
	}
	// A map that was generated has consistent light. Incremental relighting
	// only reaches the same result from a consistent start.
	std::map<v3s16, MapBlock *> modified;
	MMVManip vm(&map);
	vm.initialEmerge(bpmin, bpmax);
	voxalgo::blit_back_with_light(&map, &vm, &modified);
}

void TestSchematicSliced::testSlicesAreBounded(IGameDef *gamedef)
{
	const NodeDefManager *ndef = gamedef->ndef();

	for (u32 max_nodes : {1u, 4096u, 10000u, 100000u}) {
		SlicedSchematicPlacement placement(makeSchematic(ndef), ORIGIN, 0, ROTATE_0, true);
		const VoxelArea area = placement.getArea();
		UASSERT(area.MinEdge == ORIGIN);
		// One slice is never placed, and the layers above it close the gap.
		UASSERT(area.MaxEdge == ORIGIN + SCHEM_SIZE - v3s16(1, 2, 1));

		std::vector<u32> seen(area.getVolume(), 0);
		u32 slices = 0;
		v3s16 bp_min, bp_max;
		VoxelArea clip;
		u32 last_remaining = placement.getRemainingBlocks();
		UASSERT(last_remaining > 0);
		while (placement.nextSlice(max_nodes, &bp_min, &bp_max, &clip)) {
			slices++;
			// No slice is bigger than the budget, unless a single block is.
			UASSERT(clip.getVolume() <= std::max(max_nodes, 4096u));
			// It stays inside the blocks it asked for, and in one row of them.
			UASSERT(bp_min.Y == bp_max.Y && bp_min.Z == bp_max.Z);
			UASSERT(clip.MinEdge.X >= bp_min.X * MAP_BLOCKSIZE);
			UASSERT(clip.MaxEdge.X < (bp_max.X + 1) * MAP_BLOCKSIZE);
			UASSERT(area.contains(clip));
			for (s16 z = clip.MinEdge.Z; z <= clip.MaxEdge.Z; z++)
			for (s16 y = clip.MinEdge.Y; y <= clip.MaxEdge.Y; y++)
			for (s16 x = clip.MinEdge.X; x <= clip.MaxEdge.X; x++)
				seen[area.index(x, y, z)]++;
			const u32 remaining = placement.getRemainingBlocks();
			UASSERT(remaining < last_remaining);
			last_remaining = remaining;
		}
		UASSERT(placement.finished());
		UASSERTEQ(u32, placement.getRemainingBlocks(), 0);
		// Every node of the area was handed out exactly once.
		for (u32 count : seen)
			UASSERTEQ(u32, count, 1);
		if (max_nodes == 1)
			UASSERTEQ(u32, slices, 18); // 3 x 2 x 3 blocks
		if (max_nodes == 100000)
			UASSERT(slices < 20);
	}
}

void TestSchematicSliced::testSameEndStateAsOneShot(IGameDef *gamedef)
{
	const NodeDefManager *ndef = gamedef->ndef();
	const v3s16 end = ORIGIN + SCHEM_SIZE - v3s16(1, 1, 1);
	// A block of margin all round, so lighting has somewhere to spread into.
	const v3s16 bpmin = getNodeBlockPos(ORIGIN) - v3s16(1, 1, 1);
	const v3s16 bpmax = getNodeBlockPos(end) + v3s16(1, 1, 1);

	// Every rotation and both ways of treating what is already there, though
	// not every pairing: each run lights a handful of mapblocks twice.
	const struct { Rotation rot; bool force; } cases[] = {
		{ROTATE_0, true}, {ROTATE_0, false}, {ROTATE_90, true},
		{ROTATE_180, false}, {ROTATE_270, true},
	};
	for (const auto &c : cases)
	for (u32 max_nodes : {1u, 6000u}) {
		const Rotation rot = c.rot;
		const bool force = c.force;
		const std::string label = "rot " + std::to_string((int)rot) +
			(force ? " forced" : " unforced") + " budget " + std::to_string(max_nodes);

		DummyMap one_shot(gamedef, bpmin, bpmax);
		DummyMap sliced(gamedef, bpmin, bpmax);
		prepare(one_shot, bpmin, bpmax);
		prepare(sliced, bpmin, bpmax);

		// What Schematic::placeOnMap() does, on a map that is not a ServerMap.
		{
			std::unique_ptr<Schematic> schem = makeSchematic(ndef);
			const v3s16 s = (rot == ROTATE_90 || rot == ROTATE_270) ?
				v3s16(SCHEM_SIZE.Z, SCHEM_SIZE.Y, SCHEM_SIZE.X) : SCHEM_SIZE;
			std::map<v3s16, MapBlock *> modified;
			MMVManip vm(&one_shot);
			vm.initialEmerge(getNodeBlockPos(ORIGIN),
				getNodeBlockPos(ORIGIN + s - v3s16(1, 1, 1)));
			schem->blitToVManip(&vm, ORIGIN, rot, force);
			voxalgo::blit_back_with_light(&one_shot, &vm, &modified);
		}

		SlicedSchematicPlacement placement(makeSchematic(ndef), ORIGIN, 0, rot, force);
		u32 steps = 0;
		while (placement.step(&sliced, max_nodes))
			steps++;
		UASSERTEQ(bool, placement.finished(), true);
		UASSERT(steps > 0);

		// Every node of the margin and the area alike: content, param2, and
		// param1 (the light, once the last slice has been lit).
		const VoxelArea all(bpmin * MAP_BLOCKSIZE,
			(bpmax + v3s16(1, 1, 1)) * MAP_BLOCKSIZE - v3s16(1, 1, 1));
		u32 differing = 0, placed = 0;
		v3s16 first;
		for (s16 z = all.MinEdge.Z; z <= all.MaxEdge.Z; z++)
		for (s16 y = all.MinEdge.Y; y <= all.MaxEdge.Y; y++)
		for (s16 x = all.MinEdge.X; x <= all.MaxEdge.X; x++) {
			const v3s16 p(x, y, z);
			const MapNode a = one_shot.getNode(p);
			if (a.getContent() != t_CONTENT_STONE && a.getContent() != CONTENT_AIR)
				placed++;
			if (!(a == sliced.getNode(p)) && !differing++)
				first = p;
		}
		if (differing) {
			throw TestFailedException(label + ": " + std::to_string(differing) +
				" nodes differ, first at " + std::to_string(first.X) + "," +
				std::to_string(first.Y) + "," + std::to_string(first.Z),
				__FILE__, __LINE__);
		}
		UASSERT(placed > 1000);
	}
}

void TestSchematicSliced::testStepsFinish(IGameDef *gamedef)
{
	const NodeDefManager *ndef = gamedef->ndef();
	const v3s16 bpmin = getNodeBlockPos(ORIGIN) - v3s16(1, 1, 1);
	const v3s16 bpmax = getNodeBlockPos(ORIGIN + SCHEM_SIZE) + v3s16(1, 1, 1);
	DummyMap map(gamedef, bpmin, bpmax);
	map.fill(bpmin, bpmax, MapNode(CONTENT_AIR));

	// A finished placement does nothing, however often it is stepped.
	SlicedSchematicPlacement placement(makeSchematic(ndef), ORIGIN,
		DECO_PLACE_CENTER_X | DECO_PLACE_CENTER_Z, ROTATE_0, true);
	// Centering moves the area, as it moves placeOnMap's.
	UASSERT(placement.getArea().MinEdge.X == ORIGIN.X - (SCHEM_SIZE.X - 1) / 2);
	UASSERT(placement.getArea().MinEdge.Y == ORIGIN.Y);
	UASSERT(placement.getArea().MinEdge.Z == ORIGIN.Z - (SCHEM_SIZE.Z - 1) / 2);

	u32 guard = 0;
	while (placement.step(&map, 4096))
		UASSERT(++guard < 1000);
	UASSERT(placement.finished());
	UASSERT(!placement.step(&map, 4096));
	UASSERT(!placement.step(&map, std::numeric_limits<u32>::max()));
}
