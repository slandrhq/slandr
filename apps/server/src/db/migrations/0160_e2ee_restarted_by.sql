-- 0.10.0 (E3-3 fix round 1): the person who posted each restart of an encrypted conversation's group, so the instance
-- counts restarts per person as well as per conversation (one a person a day, three a conversation) even after the
-- device that posted it is removed. Null for every row from before, and for ordinary commits.
ALTER TABLE "e2ee_commits" ADD COLUMN "user_id" text;
