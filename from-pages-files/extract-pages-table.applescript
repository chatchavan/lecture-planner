-- Reads the first line of the page's body text (title line) and every cell
-- of the first table, from a document that's *already open* in Pages (see
-- is-doc-open.applescript / pages-to-plan-json for why this script doesn't
-- open the file itself), as Pages' own *formatted* display text (e.g.
-- "10m", "Out of 105 min", "16:15" — not the raw underlying value, whose
-- units are inconsistent), then closes the document without saving.
--
-- Output is a single string, since AppleScript has no JSON encoder:
--   <firstLine of body text><GS><row1cell1><US><row1cell2><US>...<RS><row2cell1>...
-- GS/RS/US are ASCII 29/30/31 (Group/Record/Unit separators) — control
-- characters that will never appear in real lecture-plan text, so no
-- escaping of the transformed text is needed.
--
-- Usage: osascript extract-pages-table.applescript "some-file.pages"
-- (matches by document name against an already-open document)

on run argv
	set targetName to item 1 of argv
	set GS to ASCII character 29
	set RS to ASCII character 30
	set US to ASCII character 31

	tell application "Pages"
		set d to missing value
		repeat with doc in documents
			if name of doc is targetName then
				set d to doc
				exit repeat
			end if
		end repeat
		if d is missing value then error "No open document named " & targetName

		set firstLine to ""
		try
			set firstLine to paragraph 1 of (body text of d)
		end try

		set tableStr to ""
		try
			set tbl to table 1 of d
			set rc to row count of tbl
			set cc to column count of tbl
			repeat with r from 1 to rc
				set rowStr to ""
				repeat with c from 1 to cc
					try
						set fv to formatted value of cell c of row r of tbl
					on error
						set fv to ""
					end try
					if c > 1 then set rowStr to rowStr & US
					set rowStr to rowStr & fv
				end repeat
				if r > 1 then set tableStr to tableStr & RS
				set tableStr to tableStr & rowStr
			end repeat
		end try

		close d saving no
	end tell

	return firstLine & GS & tableStr
end run
