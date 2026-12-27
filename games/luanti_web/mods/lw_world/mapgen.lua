-- Luanti
-- SPDX-License-Identifier: LGPL-2.1-or-later
-- Copyright (C) 2026 The Luanti Contributors

-- lw_world in the mapgen environment: stamps and lights each new chunk on the
-- emerge thread, before it reaches the map. init.lua builds the op list, and
-- does what needs the live map afterwards.

local MODPATH = core.get_modpath("lw_world")
local mapgen_box = dofile(core.get_builtin_path() .. "common" .. DIR_DELIM ..
	"mapgen_box.lua")
local stamper = dofile(MODPATH .. DIR_DELIM .. "stamp.lua")

-- {ops, min, max}: see init.lua.
local layout = core.ipc_get("lw_world:layout")

mapgen_box.register_generator(layout, {
	param2 = function(minp, maxp)
		return stamper.needs_param2(layout.ops, minp, maxp)
	end,
	generate = function(data, area, minp, maxp, param2)
		local touched, constructs = stamper.stamp(layout.ops, data, param2, area,
			minp, maxp)
		if not touched then
			return false
		end
		-- Also how init.lua knows that this chunk holds part of the world.
		core.save_gen_notify("lw_world:constructs", constructs)
	end,
})
