-- 0.9.18, slice 7b: people in one call. The instance's ceiling on people in any one voice channel's call (null: the
-- machine's own proposal, worked out from the load test's forwarded voices and the ceiling on people talking at once);
-- deploy/voice.sh size sets it with the talking ceiling (call_talking_sized_at says when).
ALTER TABLE "instance_settings" ADD COLUMN "call_channel_people" integer;
