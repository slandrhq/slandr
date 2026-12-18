-- 0.9.19: where an imported emoji came from ('discord' or 'archive'), so Server settings → Emoji says "Imported from
-- Discord" rather than "Someone" (its uploader is null, as is one whose account was deleted).
ALTER TABLE "server_emoji" ADD COLUMN "imported_from" text;
