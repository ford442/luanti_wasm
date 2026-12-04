_G.core = {}

local last_mod
function core.set_last_run_mod(mod) last_mod = mod end

-- register.lua is loaded the way the engine loads it: with the shared table
-- as its vararg.
local builtin_shared = {}
assert(loadfile("builtin/common/register.lua"))(builtin_shared)

describe("run_callbacks", function()
	local clock, logged

	before_each(function()
		clock = 0
		logged = {}
		core.slow_callback_us = nil
		core.log_slow_callback = nil
		core.get_us_time = function() return clock end
	end)

	local function registered(cost, result, mod)
		local list, register = builtin_shared.make_registration()
		core.get_current_modname = function() return mod end
		local function callback()
			clock = clock + cost
			return result
		end
		register(callback)
		return list
	end

	it("runs callbacks without timing when the web hooks are absent", function()
		local list = registered(10 ^ 9, "done", "slowmod")
		assert.equal("done", core.run_callbacks(list, 0))
		assert.same({}, logged)
		assert.equal("slowmod", last_mod)
	end)

	it("reports only callbacks that reach the threshold, by mod and name", function()
		core.slow_callback_us = 50000
		core.log_slow_callback = function(mod, name, us)
			logged[#logged + 1] = {mod, name, us}
		end
		core.run_callbacks(registered(49999, nil, "quick"), 0)
		core.run_callbacks(registered(50000, nil, "heavy"), 0)
		assert.equal(1, #logged)
		assert.equal("heavy", logged[1][1])
		assert.equal("string", type(logged[1][2]))
		assert.equal(50000, logged[1][3])
	end)

	it("returns the same values with timing on", function()
		core.slow_callback_us = 1
		core.log_slow_callback = function() end
		local list = registered(5, "x", "m")
		assert.equal("x", core.run_callbacks(list, 3))
		assert.equal("x", core.run_callbacks(list, 5))
	end)
end)
