// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

// @ts-check

// The starting points of the New mod dialog. `@MOD@` becomes the mod's name.
// The pictures are texture modifiers (doc/lua_api.md, "Texture modifiers"),
// so a fresh mod needs no image file.

/** @typedef {{id: string, title: string, description: string, lua: string}} ModTemplate */

/** @type {ModTemplate[]} */
export const templates = [
	{
		id: "node",
		title: "New node",
		description: "A glowing block to place and dig.",
		lua: `-- A glowing block. In the game, open the chat with T and type:
--     /giveme @MOD@:block 20

core.register_node("@MOD@:block", {
	description = "My glowing block",
	-- Drop a PNG on the file list, then use its name here, for example
	-- tiles = {"@MOD@_block.png"},
	tiles = {"[fill:16x16:#f2a33c^[fill:12x12:2,2:#ffd67a"},
	light_source = 8,
	groups = {cracky = 3, oddly_breakable_by_hand = 3},

	-- Right-click the block and it says hello.
	on_rightclick = function(pos, node, clicker)
		core.chat_send_player(clicker:get_player_name(),
			"Hello from " .. core.pos_to_string(pos))
	end,
})
`,
	},
	{
		id: "tool",
		title: "New tool",
		description: "A wand that throws you into the air.",
		lua: `-- A jumping wand. In the game, open the chat with T and type:
--     /giveme @MOD@:wand

core.register_tool("@MOD@:wand", {
	description = "Jumping wand",
	inventory_image = "[fill:16x16:#00000000^[fill:4x12:6,4:#8a5a2b^[fill:6x4:5,0:#7fd4ff",

	-- Left-click to use it.
	on_use = function(itemstack, user, pointed_thing)
		user:add_velocity(vector.new(0, 12, 0))
		-- 65535 wears a tool out completely: this one lasts 100 uses.
		itemstack:add_wear(655)
		return itemstack
	end,
})
`,
	},
	{
		id: "command",
		title: "Chat command",
		description: "A command players type in the chat.",
		lua: `-- A chat command. In the game, open the chat with T and type:
--     /@MOD@ your name

core.register_chatcommand("@MOD@", {
	params = "[<name>]",
	description = "Say hello and tell where you are",
	func = function(name, param)
		local player = core.get_player_by_name(name)
		if not player then
			return false, "Join the game first."
		end
		local who = param ~= "" and param or name
		local pos = vector.round(player:get_pos())
		return true, "Hello " .. who .. ", you are at " .. core.pos_to_string(pos)
	end,
})
`,
	},
	{
		id: "abm",
		title: "ABM",
		description: "A block the world changes by itself.",
		lua: `-- An ABM (active block modifier) runs for matching nodes near players.
-- This lamp blinks. In the game, open the chat with T and type:
--     /giveme @MOD@:lamp 5

core.register_node("@MOD@:lamp", {
	description = "Blinking lamp",
	tiles = {"[fill:16x16:#4a4a52"},
	groups = {cracky = 3, oddly_breakable_by_hand = 3},
})

core.register_node("@MOD@:lamp_on", {
	description = "Blinking lamp (on)",
	tiles = {"[fill:16x16:#ffe27a"},
	light_source = 12,
	drop = "@MOD@:lamp",
	groups = {cracky = 3, oddly_breakable_by_hand = 3, not_in_creative_inventory = 1},
})

core.register_abm({
	label = "Blink the lamps",
	nodenames = {"@MOD@:lamp", "@MOD@:lamp_on"},
	interval = 2, -- seconds
	chance = 1, -- 1 means every lamp, every time
	action = function(pos, node)
		if node.name == "@MOD@:lamp" then
			core.swap_node(pos, {name = "@MOD@:lamp_on"})
		else
			core.swap_node(pos, {name = "@MOD@:lamp"})
		end
	end,
})
`,
	},
];
