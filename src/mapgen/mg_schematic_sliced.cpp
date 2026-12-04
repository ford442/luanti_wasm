// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

#include "mg_schematic_sliced.h"
#include "map.h"
#include "mapblock.h"
#include "nodedef.h"
#include "util/numeric.h"
#include "voxelalgorithms.h"
#include <algorithm>

SlicedSchematicPlacement::SlicedSchematicPlacement(std::unique_ptr<Schematic> schem,
		v3s16 p, u32 flags, Rotation rot, bool force_place) :
	m_schem(std::move(schem)), m_rot(rot), m_force_place(force_place)
{
	assert(m_schem && m_schem->schemdata && m_schem->slice_probs);
	sanity_check(m_schem->m_ndef != nullptr);

	// The same preparation as Schematic::placeOnMap().
	if (m_rot == ROTATE_RAND)
		m_rot = (Rotation)myrand_range(ROTATE_0, ROTATE_270);

	const v3s16 size = m_schem->size;
	m_size = (m_rot == ROTATE_90 || m_rot == ROTATE_270) ?
			v3s16(size.Z, size.Y, size.X) : size;

	if (flags & DECO_PLACE_CENTER_X)
		p.X -= (m_size.X - 1) / 2;
	if (flags & DECO_PLACE_CENTER_Y)
		p.Y -= (m_size.Y - 1) / 2;
	if (flags & DECO_PLACE_CENTER_Z)
		p.Z -= (m_size.Z - 1) / 2;
	m_pos = p;

	// The same walk as Schematic::blitToVManip().
	const int xstride = 1;
	const int zstride = size.X * size.Y;
	switch (m_rot) {
		case ROTATE_90:
			m_i_start  = size.X - 1;
			m_i_step_x = zstride;
			m_i_step_z = -xstride;
			break;
		case ROTATE_180:
			m_i_start  = zstride * (size.Z - 1) + size.X - 1;
			m_i_step_x = -xstride;
			m_i_step_z = -zstride;
			break;
		case ROTATE_270:
			m_i_start  = zstride * (size.Z - 1);
			m_i_step_x = -zstride;
			m_i_step_z = xstride;
			break;
		default:
			m_i_start  = 0;
			m_i_step_x = xstride;
			m_i_step_z = zstride;
	}

	for (s16 y = 0; y != m_size.Y; y++) {
		const u8 prob = m_schem->slice_probs[y];
		if (prob != MTSCHEM_PROB_ALWAYS && prob <= myrand_range(1, MTSCHEM_PROB_ALWAYS))
			continue;
		m_source_y.push_back(y);
	}

	m_area = VoxelArea(m_pos, v3s16(m_pos.X + m_size.X - 1,
			m_pos.Y + static_cast<s16>(m_source_y.size()) - 1, m_pos.Z + m_size.Z - 1));
	m_bp_min = getNodeBlockPos(m_area.MinEdge);
	m_bp_max = getNodeBlockPos(m_area.MaxEdge);
	m_next = m_bp_min;
	if (m_area.hasEmptyExtent())
		m_next.Y = m_bp_max.Y + 1;
}

u32 SlicedSchematicPlacement::getRemainingBlocks() const
{
	if (finished())
		return 0;
	const u32 width = m_bp_max.X - m_bp_min.X + 1;
	const u32 depth = m_bp_max.Z - m_bp_min.Z + 1;
	const u32 layers_above = m_bp_max.Y - m_next.Y;
	const u32 rows_left = depth - (m_next.Z - m_bp_min.Z);
	return layers_above * width * depth + rows_left * width - (m_next.X - m_bp_min.X);
}

bool SlicedSchematicPlacement::nextSlice(u32 max_nodes, v3s16 *bp_min,
		v3s16 *bp_max, VoxelArea *clip)
{
	if (finished())
		return false;

	// A slice is a run of blocks along X, in one row of one layer.
	const v3s16 row(m_next.X, m_next.Y, m_next.Z);
	u32 nodes = 0;
	s16 end = row.X;
	for (s16 bx = row.X; bx <= m_bp_max.X; bx++) {
		const VoxelArea block(v3s16(bx, row.Y, row.Z) * MAP_BLOCKSIZE,
				v3s16(bx, row.Y, row.Z) * MAP_BLOCKSIZE +
				v3s16(MAP_BLOCKSIZE - 1, MAP_BLOCKSIZE - 1, MAP_BLOCKSIZE - 1));
		const VoxelArea inside = m_area.intersect(block);
		const u32 volume = inside.hasEmptyExtent() ? 0 : inside.getVolume();
		if (bx > row.X && nodes + volume > max_nodes)
			break;
		nodes += volume;
		end = bx;
	}

	*bp_min = row;
	*bp_max = v3s16(end, row.Y, row.Z);
	*clip = m_area.intersect(VoxelArea(row * MAP_BLOCKSIZE,
			v3s16(end, row.Y, row.Z) * MAP_BLOCKSIZE +
			v3s16(MAP_BLOCKSIZE - 1, MAP_BLOCKSIZE - 1, MAP_BLOCKSIZE - 1)));

	// Move on: the next run in this row, the next row, the next layer up.
	m_next.X = end + 1;
	if (m_next.X > m_bp_max.X) {
		m_next.X = m_bp_min.X;
		m_next.Z++;
		if (m_next.Z > m_bp_max.Z) {
			m_next.Z = m_bp_min.Z;
			m_next.Y++;
		}
	}
	return true;
}

void SlicedSchematicPlacement::blit(MMVManip *vm, const VoxelArea &clip) const
{
	const Schematic &schem = *m_schem;
	const VoxelArea region = m_area.intersect(clip);
	if (region.hasEmptyExtent())
		return;

	const int ystride = schem.size.X;
	for (s16 y_map = region.MinEdge.Y; y_map <= region.MaxEdge.Y; y_map++) {
		const s16 y = m_source_y[y_map - m_pos.Y];

		for (s16 z_map = region.MinEdge.Z; z_map <= region.MaxEdge.Z; z_map++) {
			const s16 z = z_map - m_pos.Z;
			const s16 x0 = region.MinEdge.X - m_pos.X;
			int i = z * m_i_step_z + y * ystride + m_i_start + x0 * m_i_step_x;
			for (s16 x_map = region.MinEdge.X; x_map <= region.MaxEdge.X;
					x_map++, i += m_i_step_x) {
				const v3s16 pos(x_map, y_map, z_map);
				if (!vm->m_area.contains(pos))
					continue;

				if (schem.schemdata[i].getContent() == CONTENT_IGNORE)
					continue;

				const u8 placement_prob = schem.schemdata[i].param1 & MTSCHEM_PROB_MASK;
				const bool force_place_node = schem.schemdata[i].param1 & MTSCHEM_FORCE_PLACE;

				if (placement_prob == MTSCHEM_PROB_NEVER)
					continue;

				const u32 vi = vm->m_area.index(pos);
				if (!m_force_place && !force_place_node) {
					const content_t c = vm->m_data[vi].getContent();
					if (c != CONTENT_AIR && c != CONTENT_IGNORE)
						continue;
				}

				if ((placement_prob != MTSCHEM_PROB_ALWAYS) &&
					(placement_prob <= myrand_range(1, MTSCHEM_PROB_ALWAYS)))
					continue;

				vm->m_data[vi] = schem.schemdata[i];
				vm->m_data[vi].param1 = 0;

				if (m_rot)
					vm->m_data[vi].rotateAlongYAxis(schem.m_ndef, m_rot);
			}
		}
	}
}

bool SlicedSchematicPlacement::step(Map *map, u32 max_nodes)
{
	v3s16 bp_min, bp_max;
	VoxelArea clip;
	if (!nextSlice(max_nodes, &bp_min, &bp_max, &clip))
		return false;

	MMVManip vm(map);
	vm.initialEmerge(bp_min, bp_max);

	blit(&vm, clip);

	std::map<v3s16, MapBlock *> modified_blocks;
	voxalgo::blit_back_with_light(map, &vm, &modified_blocks);

	MapEditEvent event;
	event.type = MEET_OTHER;
	event.setModifiedBlocks(modified_blocks);
	map->dispatchEvent(event);

	return !finished();
}
