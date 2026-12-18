-- 0.9.13, theme format 4: the `on-danger` token came with this release, and a
-- theme that sets it says "slandrTheme": 4 (a file that says less is refused).
-- While the release was being built the token had no number of its own, so a
-- theme installed or kept then says 1, 2 or 3 and would no longer be read.
-- This gives those the number they need. Nothing released ever wrote one, so
-- on an instance updated from 0.9.12 or older both statements find no row.
UPDATE "instance_themes" SET "theme" = jsonb_set("theme", '{slandrTheme}', '4'::jsonb)
  WHERE "theme"->'tokens' ? 'on-danger' AND ("theme"->>'slandrTheme') IN ('1', '2', '3');
--> statement-breakpoint
-- An account's theme is the file as text (JSON.stringify's: no spaces): the
-- number is changed in the text, with no cast that a stray row could fail.
UPDATE "user" SET "custom_theme" = regexp_replace("custom_theme", '"slandrTheme":[123]([,}])', '"slandrTheme":4\1')
  WHERE "custom_theme" LIKE '%"on-danger":"%' AND "custom_theme" ~ '"slandrTheme":[123][,}]';
