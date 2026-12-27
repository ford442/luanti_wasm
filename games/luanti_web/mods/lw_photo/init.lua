-- Luanti
-- SPDX-License-Identifier: LGPL-2.1-or-later
-- Copyright (C) 2026 The Luanti Contributors

-- Photo mode, the game's half. The web client takes the pictures (P, or the
-- page's Photo button); all it needs from the game is the name of the place,
-- which it reads from the text2 of an invisible HUD element called
-- "photo_caption". A client that sees that element answers /photo_ready, and
-- sends /photo_taken after each photo. Other clients do neither, and the
-- element draws nothing, so nothing changes for them.

lw_photo = {}

local CAPTION = "photo_caption"
local ELSEWHERE = "Luanti Web"

local huds = {}        -- player name -> {id, text}
local cameras = {}     -- player name -> true once the client said it has one
local listeners = {}

-- fn(player, map): a photo was taken on `map`, or off all of them (nil).
function lw_photo.register_on_photo(fn)
	listeners[#listeners + 1] = fn
end

-- Whether this player's client takes photos.
function lw_photo.has_camera(name)
	return cameras[name] == true
end

local function caption(map)
	return map and map.title or ELSEWHERE
end

core.register_on_joinplayer(function(player)
	local name = player:get_player_name()
	local text = caption(lw_maps.at(player:get_pos()))
	cameras[name] = nil
	huds[name] = {text = text, id = player:hud_add({
		type = "text",
		name = CAPTION,
		position = {x = 0, y = 0},
		text = "",
		text2 = text,
	})}
end)

core.register_on_leaveplayer(function(player)
	local name = player:get_player_name()
	huds[name] = nil
	cameras[name] = nil
end)

lw_maps.register_on_player_location(function(player, map)
	local hud = huds[player:get_player_name()]
	local text = caption(map)
	if hud and hud.text ~= text then
		hud.text = text
		player:hud_change(hud.id, "text2", text)
	end
end)

core.register_chatcommand("photo_ready", {
	description = "Sent by a client that can take photos",
	func = function(name)
		cameras[name] = true
		return true
	end,
})

core.register_chatcommand("photo_taken", {
	description = "Sent by a client after it took a photo",
	func = function(name)
		local player = core.get_player_by_name(name)
		if player then
			local map = lw_maps.at(player:get_pos())
			for _, fn in ipairs(listeners) do
				fn(player, map)
			end
		end
		return true
	end,
})
