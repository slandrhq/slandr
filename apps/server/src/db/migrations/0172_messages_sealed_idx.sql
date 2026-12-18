-- 1.0.0 (100-no-e2ee fix round 2, R2-S1): whether a conversation holds any encrypted message (`hasSealed` on
-- GET /api/dms's conversations, which the app reads to warn before someone leaves a group). Without this index the
-- question read every message of a conversation that's encrypted, waiting or was ever either, on every fetch of the
-- list; with it, a conversation with no encrypted messages costs one probe of an index that holds only the encrypted
-- ones (few, and no new ones from 1.0.0 on). It changes no row.
CREATE INDEX "messages_sealed_idx" ON "messages" USING btree ("channel_id") WHERE e2ee_epoch is not null and deleted_at is null;
