-- 0.9.18, part two: who can ring you with a call in a DM or a group. 'everyone' (anyone who may message you in the
-- conversation, the default), 'friends' or 'nobody'. A call from someone who can't ring you still starts in a group and
-- shows there with Join, without ringing.
ALTER TABLE "user" ADD COLUMN "ring_from" text DEFAULT 'everyone' NOT NULL;
