// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

#pragma once

#include "mg_schematic.h"
#include "voxel.h"
#include <map>
#include <memory>

class Map;
class MapBlock;
class MMVManip;

/*
	Places a schematic a few mapblocks at a time.

	Schematic::placeOnMap() fills the whole footprint, relights it and tells
	the observers in one call. On the web build the thread that runs it cannot
	do anything else meanwhile, so a big schematic is a visible stall.
	This does the same work as a series of steps, each of which covers a
	bounded number of nodes, and leaves the same nodes behind (node, param1 and
	param2; light is recalculated after every step, so it settles on the same
	values once the last step is done).

	What it shares with placeOnMap(): the same cell-to-node mapping, rotation,
	centering flags, `force_place`, "never" and "ignore" cells, and the
	same per-slice and per-node probabilities. What differs for a schematic
	with probabilities other than "always": the random numbers are drawn in a
	different order, so the exact nodes that survive differ, as they do between
	any two calls of placeOnMap().

	The class does no locking and no scheduling of its own: whoever owns the
	map calls step() at times that suit it (Server::stepSlicedPlacements() on
	the web build). Nothing in it is specific to Emscripten, which is what lets
	the unit tests compare it against placeOnMap's own sequence on a DummyMap.
*/
class SlicedSchematicPlacement {
public:
	/*!
	 * @param schem a loaded schematic, node names already resolved; owned
	 * @param p     the position as given to place_schematic (before centering)
	 */
	SlicedSchematicPlacement(std::unique_ptr<Schematic> schem, v3s16 p, u32 flags,
		Rotation rot, bool force_place);

	DISABLE_CLASS_COPY(SlicedSchematicPlacement)

	//! The nodes this placement covers, after rotation, centering and any skipped Y slices.
	const VoxelArea &getArea() const { return m_area; }
	//! Nothing left to place.
	bool finished() const { return m_next.Y > m_bp_max.Y; }
	//! Mapblocks not yet placed (an upper bound: blocks with no node in the area do not exist).
	u32 getRemainingBlocks() const;

	/*!
	 * Places the next slice: loads the mapblocks it needs, fills them, relights
	 * and dispatches a map edit event.
	 *
	 * @param max_nodes the most nodes of the area one call may cover. A slice
	 *   is always at least one mapblock (4096 nodes), so smaller values act
	 *   like one block per call.
	 * @return whether there is more to do
	 */
	bool step(Map *map, u32 max_nodes);

	/*!
	 * The scheduling half of step(), apart from the map: picks the next slice
	 * and moves past it.
	 * @param bp_min, bp_max the mapblocks the slice needs loaded
	 * @param clip the nodes of the area inside those blocks
	 * @return false if everything has been handed out already
	 */
	bool nextSlice(u32 max_nodes, v3s16 *bp_min, v3s16 *bp_max, VoxelArea *clip);

	/*!
	 * The filling half of step(): writes the schematic's nodes inside `clip`
	 * into `vm`, which has to contain them.
	 */
	void blit(MMVManip *vm, const VoxelArea &clip) const;

private:
	std::unique_ptr<Schematic> m_schem;
	v3s16 m_pos; // minimum corner, after centering
	Rotation m_rot;
	bool m_force_place;
	// Rotated size, and the offsets that turn a destination (x, z) into a
	// schematic cell; the same values Schematic::blitToVManip computes.
	v3s16 m_size;
	int m_i_start, m_i_step_x, m_i_step_z;
	// The schematic slice (Y layer) that fills each layer of the area, from
	// the bottom. Slices that lose their probability roll are left out and the
	// ones above close the gap, as in placeOnMap(), so the area can be shorter
	// than the schematic. Decided once, up front: it must not be decided again
	// for every block a slice crosses.
	std::vector<s16> m_source_y;
	VoxelArea m_area;
	// Walks the blocks bottom to top, a row of them at a time. The order
	// matters: lit from the top down, the light that results differs from
	// placeOnMap()'s along the slice borders, and from the bottom up it is
	// identical (test_schematic_sliced.cpp compares every node, light
	// included).
	v3s16 m_bp_min, m_bp_max, m_next;
};
