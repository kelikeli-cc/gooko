-- Lists and runs the shortcuts of this Mac for gooko-mac-apps (gooko-mac-apps.swift), which calls these handlers with
-- what a shortcut is named and given as arguments, never as part of a script. Shortcuts Events is the faceless app that
-- runs shortcuts without opening Shortcuts. Compiled when the app is packaged, so words it does not know fail there.

on listed()
	tell application id "com.apple.shortcuts.events"
		return {id of every shortcut, name of every shortcut, accepts input of every shortcut}
	end tell
end listed

on ran(passed)
	-- The server waits a little longer (RUN_MS in src/mac-apps/helper.ts).
	with timeout of 290 seconds
		tell application id "com.apple.shortcuts.events"
			if (count of passed) is 1 then return run shortcut id (item 1 of passed)
			return run shortcut id (item 1 of passed) with input (item 2 of passed)
		end tell
	end timeout
end ran
