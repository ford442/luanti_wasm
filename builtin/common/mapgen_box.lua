-- Luanti
-- SPDX-License-Identifier: LGPL-2.1-or-later
-- Copyright (C) 2026 The Luanti Contributors

-- For games that stamp an authored world into a fixed box of the map.
--
-- The nodes and the light are written in the mapgen environment, on the emerge
-- thread, so the server does not stop for them. The liquid update needs the
-- live map and stays in the main environment.
--
-- Builtin does not load this file. A game does, in each environment that needs
-- it:
--
--     local mapgen_box = dofile(core.get_builtin_path() .. "common" ..
--         DIR_DELIM .. "mapgen_box.lua")
--
-- A box is a table {min = {x, y, z}, max = {x, y, z}}, both corners included.

local mapgen_box = {}

function mapgen_box.overlaps(box, minp, maxp)
	return not (maxp.x < box.min.x or minp.x > box.max.x
		or maxp.y < box.min.y or minp.y > box.max.y
		or maxp.z < box.min.z or minp.z > box.max.z)
end

-- Main environment: queue the liquids of every generated chunk that touches the
-- box, once the chunk is on the map.
function mapgen_box.register_liquid_update(box)
	core.register_on_generated(function(minp, maxp)
		if mapgen_box.overlaps(box, minp, maxp) then
			core.get_mapgen_object("voxelmanip"):update_liquids()
		end
	end)
end

-- Mapgen environment: call def.generate(data, area, minp, maxp, param2) for
-- every chunk that touches the box, then write the voxel data and light it.
-- `data` covers the whole of `area`, which is larger than minp..maxp.
--
-- def.param2 is true, or a function(minp, maxp) that says whether this chunk
-- needs param2; without it, generate() gets nil and param2 is not copied.
-- generate() returns false when it wrote nothing.
function mapgen_box.register_generator(box, def)
	-- Reused from chunk to chunk: an emerged chunk is 1.4 million cells, and a
	-- new table of that size each time is as much again for the collector.
	local data_buffer, param2_buffer = {}, {}

	core.register_on_generated(function(vm, minp, maxp)
		if not mapgen_box.overlaps(box, minp, maxp) then
			return
		end

		local emin, emax = vm:get_emerged_area()
		local area = VoxelArea:new({MinEdge = emin, MaxEdge = emax})
		local data = vm:get_data(data_buffer)
		local wants_param2 = def.param2
		if type(wants_param2) == "function" then
			wants_param2 = wants_param2(minp, maxp)
		end
		local param2 = wants_param2 and vm:get_param2_data(param2_buffer) or nil

		if def.generate(data, area, minp, maxp, param2) == false then
			return
		end

		vm:set_data(data)
		if param2 then
			vm:set_param2_data(param2)
		end
		vm:calc_lighting()
	end)
end

return mapgen_box
