-- UUIDv7 (RFC 9562): 48 bits of Unix time in milliseconds, then random bits,
-- so IDs sort by when they were made. Postgres 18 has uuidv7(); before it,
-- this one: a random (v4) UUID with the time written over its first 6 bytes
-- and its version bits turned from 4 (0100) to 7 (0111).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'uuidv7' AND pronargs = 0) THEN
    CREATE FUNCTION uuidv7() RETURNS uuid LANGUAGE sql VOLATILE AS $f$
      SELECT encode(
        set_bit(set_bit(
          overlay(uuid_send(gen_random_uuid())
            PLACING substring(int8send(floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3)
            FROM 1 FOR 6),
        52, 1), 53, 1),
      'hex')::uuid
    $f$;
  END IF;
END
$$;--> statement-breakpoint
ALTER TABLE "messages" ALTER COLUMN "id" SET DEFAULT uuidv7();
