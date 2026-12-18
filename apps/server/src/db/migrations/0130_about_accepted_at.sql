-- 0.9.19: when a person accepted the version of the instance's rules and terms they hold (about_accepted_version), for
-- the record. Null for accounts that accepted before this (when isn't known, and none is made up), for accounts the
-- system makes (bots, webhooks, demo accounts: given the version, nobody accepting), and while nothing's accepted.
ALTER TABLE "user" ADD COLUMN "about_accepted_at" timestamp with time zone;
