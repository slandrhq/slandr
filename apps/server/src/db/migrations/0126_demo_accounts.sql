-- 0.9.19: demo accounts. An account made to show the features (the showcase server's cast): set when it became one,
-- null for every ordinary account. It has no email (an address under demo.invalid) and no password, can't be signed in
-- to (lib/auth.ts refuses its sessions), posts only with a token an Admin can cut off (bot_tokens), wears the demo
-- picture and is left out of every count (lib/demo.ts). The index finds the few there are.
ALTER TABLE "user" ADD COLUMN "demo_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "user_demo_idx" ON "user" USING btree ("demo_at") WHERE "user"."demo_at" is not null;
