-- 0.9.18, part five (5c): a connected account keeps the OpenID Connect issuer it was connected through. A provider
-- re-pointed at another issuer under the same id (or removed and added again with the same name) no longer signs in
-- as the people who connected the old one: their connections are dropped instead (lib/providerLinks.ts). Connections
-- made before this take the issuer their provider has now; one whose provider is gone keeps none, so it never comes
-- back with a provider of that name, whatever its address.
ALTER TABLE "account" ADD COLUMN "issuer" text;
--> statement-breakpoint
UPDATE "account" SET "issuer" = p."issuer" FROM "sign_in_providers" p WHERE p."id" = "account"."provider_id" AND p."kind"::text = 'oidc';
