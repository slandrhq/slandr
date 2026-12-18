-- 0.10.0 (E3-4, S13's rest): turning encryption off in a conversation whose group has keys is a sealed event of its own
-- (`{ k: 'encryption', on: false }`, sealed at the group's current epoch by the device of the person who turned it off),
-- which every other device opens and checks before it sends anything plainly. The last turn-off's event is named on the
-- conversation (`e2ee_off_event`, cleared when it's turned on again; null for every conversation turned off before this
-- migration). It's a bare id, with no foreign key: when the event's row goes (its author's account erased), the
-- conversation still says a turn-off was stored, and the devices say they can't check it rather than that nobody in the
-- conversation turned it off. And when this instance took sealed turn-offs (`e2ee_sealed_off_since`, when this migration
-- ran, as 0121's `e2ee_format2_since`): a turn-off from before then couldn't carry one, and the devices say so in other
-- words. The partial index serves a conversation's newest encryption line (turned on, off, waiting), which a device asks
-- for while the conversation isn't encrypted, without reading back through every message there.
ALTER TABLE "channels" ADD COLUMN "e2ee_off_event" uuid;
--> statement-breakpoint
-- (fix round 3, R4-B1) The group's epoch when the conversation was last turned on: a turn-off sealed at that epoch or
-- before is refused, so a turn-off stored before a turn-on can't be sent again to count after it. 0 until then.
ALTER TABLE "channels" ADD COLUMN "e2ee_on_epoch" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "e2ee_sealed_off_since" timestamp with time zone DEFAULT now() NOT NULL;
--> statement-breakpoint
CREATE INDEX "messages_encryption_line_idx" ON "messages" USING btree ("channel_id","created_at") WHERE (event->>'kind') in ('unencrypted', 'encrypted', 'encryption-waiting');
