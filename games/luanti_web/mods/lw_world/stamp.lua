-- Luanti
-- SPDX-License-Identifier: LGPL-2.1-or-later
-- Copyright (C) 2026 The Luanti Contributors

-- Writes lw_world's build ops into voxel data. Pure: it registers nothing, so
-- both environments load it. The mapgen environment stamps new chunks with it
-- (mapgen.lua); the main environment restamps a piece for `/lw_schem place`.
--
-- An op is a box {x0, y0, z0, x1, y1, z1, name, param2}, or a placement of a
-- schematic {x0, y0, z0, x1, y1, z1, piece}; see schems.lua for a piece.

local stamper = {}

-- Decodes cells x0..x1 (piece-local, 0-based, inclusive) of the row at (y, z)
-- into nodes[x + 1] and param2[x + 1]: the same `names` index or 0 that the
-- cell holds. The caller owns both tables and reuses them from row to row.
function stamper.read_row(piece, y, z, x0, x1, nodes, param2)
	local runs = piece.runs
	local row = z * piece.size.y + y
	local a, b, c = string.byte(piece.row_offsets, row * 3 + 1, row * 3 + 3)
	local at = a + b * 256 + c * 65536 + 1
	local x = 0
	while x <= x1 do
		local node, p2, length = string.byte(runs, at, at + 2)
		at = at + 3
		local last = x + length - 1
		if last >= x0 then
			for i = (x < x0 and x0 or x), (last > x1 and x1 or last) do
				nodes[i + 1] = node
				param2[i + 1] = p2
			end
		end
		x = last + 1
	end
end

local content_cache = {}

local function content_id(name)
	local id = content_cache[name]
	if not id then
		id = core.get_content_id(name)
		content_cache[name] = id
	end
	return id
end

local function has_on_construct(name)
	local def = core.registered_nodes[name]
	return def and def.on_construct ~= nil
end

local row_nodes, row_param2 = {}, {}

-- Writes every op (or only the placements of piece `only`) that touches
-- minp..maxp into voxel data covering that box. Returns whether anything was
-- written, and the positions of nodes whose on_construct must still run.
-- `param2` may be nil when needs_param2() says no op here sets one.
function stamper.stamp(ops, data, param2, area, minp, maxp, only)
	local touched = false
	local constructs = {}

	for _, op in ipairs(ops) do
		local x0 = math.max(op.x0, minp.x)
		local x1 = math.min(op.x1, maxp.x)
		local y0 = math.max(op.y0, minp.y)
		local y1 = math.min(op.y1, maxp.y)
		local z0 = math.max(op.z0, minp.z)
		local z1 = math.min(op.z1, maxp.z)
		local piece = op.piece
		if x0 <= x1 and y0 <= y1 and z0 <= z1
				and (not only or (piece and piece.name == only)) then
			if piece then
				local ids, construct = {}, {}
				for n, name in ipairs(piece.names) do
					ids[n] = content_id(name)
					construct[n] = has_on_construct(name)
				end
				for z = z0, z1 do
					for y = y0, y1 do
						local index = area:index(x0, y, z)
						local i = x0 - op.x0 + 1
						stamper.read_row(piece, y - op.y0, z - op.z0, x0 - op.x0, x1 - op.x0,
							row_nodes, row_param2)
						for x = x0, x1 do
							local n = row_nodes[i]
							if n ~= 0 then
								data[index] = ids[n]
								if param2 then
									param2[index] = row_param2[i]
								end
								if construct[n] then
									constructs[#constructs + 1] =
										{pos = vector.new(x, y, z), name = piece.names[n]}
								end
							end
							index = index + 1
							i = i + 1
						end
					end
				end
			else
				local id = content_id(op.name)
				local p2 = op.param2 or 0
				for z = z0, z1 do
					for y = y0, y1 do
						local index = area:index(x0, y, z)
						for _ = x0, x1 do
							data[index] = id
							if param2 then
								param2[index] = p2
							end
							index = index + 1
						end
					end
				end
				if has_on_construct(op.name) then
					for z = z0, z1 do
						for y = y0, y1 do
							for x = x0, x1 do
								constructs[#constructs + 1] =
									{pos = vector.new(x, y, z), name = op.name}
							end
						end
					end
				end
			end
			touched = true
		end
	end

	return touched, constructs
end

-- Whether any run of a piece sets a param2.
local piece_param2 = {}

local function has_param2(piece)
	local found = piece_param2[piece]
	if found == nil then
		found = false
		local runs = piece.runs
		for at = 2, #runs, 3 do
			if string.byte(runs, at) ~= 0 then
				found = true
				break
			end
		end
		piece_param2[piece] = found
	end
	return found
end

-- Whether an op that touches minp..maxp sets a param2 other than 0. A newly
-- generated chunk holds only zeros, so when this is false stamp() can leave
-- param2 alone. It is not for a chunk that is already on the map.
function stamper.needs_param2(ops, minp, maxp)
	for _, op in ipairs(ops) do
		if op.x0 <= maxp.x and op.x1 >= minp.x
				and op.y0 <= maxp.y and op.y1 >= minp.y
				and op.z0 <= maxp.z and op.z1 >= minp.z then
			if op.piece then
				if has_param2(op.piece) then
					return true
				end
			elseif (op.param2 or 0) ~= 0 then
				return true
			end
		end
	end
	return false
end

return stamper
