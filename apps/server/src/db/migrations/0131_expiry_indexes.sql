-- 0.9.19, part ten: the daily retention sweep (lib/retention.ts) finds run-out sign-ins and long-expired invites by when
-- they expire, a batch at a time, without reading either table whole.
CREATE INDEX IF NOT EXISTS "session_expires_at_idx" ON "session" USING btree ("expires_at");
CREATE INDEX IF NOT EXISTS "invites_expires_at_idx" ON "invites" USING btree ("expires_at");
