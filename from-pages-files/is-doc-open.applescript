-- Prints "yes"/"no": is a document with this exact name currently open in
-- Pages? Used to poll after launching a file via the OS `open` command
-- (see pages-to-plan-json) rather than an in-script `open`, which is the
-- one AppleScript command to Pages found to hang unpredictably on some
-- documents even with the display awake and Pages already running.
--
-- Usage: osascript is-doc-open.applescript "some-file.pages"

on run argv
	set targetName to item 1 of argv
	tell application "Pages"
		repeat with d in documents
			if name of d is targetName then return "yes"
		end repeat
	end tell
	return "no"
end run
