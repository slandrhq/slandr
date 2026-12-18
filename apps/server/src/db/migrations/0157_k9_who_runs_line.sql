-- 0.10.0 (K9, G3): whether the sign-in page, the front page and the Guide say who runs this instance ("… is run by the
-- people who set it up. Slandr makes the app they use, and can't see or change anything here."). On for every instance;
-- the Front page's switch turns it off.
ALTER TABLE "instance_settings" ADD COLUMN IF NOT EXISTS "who_runs_line" boolean DEFAULT true NOT NULL;
