import pkg from '../package.json' with { type: 'json' }

/**
 * Where everything is, as deploy/compose.yml mounts it. The container has no Docker socket and no host access: the
 * database over the Compose network, the uploads volume read-only, deploy/backups to write into, and deploy/ itself
 * read-only for its .env (a folder, not the file: deploy/.env is rewritten by renaming a new file over it, and a file
 * mounted by itself would stay the old one until the container was made again).
 */
const env = process.env

function required(name: string) {
  const value = env[name]
  if (!value) {
    console.error(`${name} isn't set. deploy/compose.yml sets it for the backup service.`)
    process.exit(2)
  }
  return value
}

export const config = {
  // Read when it's first wanted: the healthcheck needs none of it
  get databaseUrl() { return required('DATABASE_URL') },
  backupsDir: env.BACKUPS_DIR ?? '/backups',
  uploadsDir: env.UPLOADS_DIR ?? '/uploads',
  envFile: env.ENV_FILE ?? '/deploy/.env',
  // The service's own: that it's alive (the healthcheck), and its keys and where copies off the machine go
  stateDir: env.STATE_DIR ?? '/state',
  // restic, for copies off the machine (the image's own; development can name another)
  resticBin: env.RESTIC_BIN ?? 'restic',
  // With S3 the uploads are in a bucket, and the provider's tools back them up
  storageDriver: env.STORAGE_DRIVER === 's3' ? 's3' : 'disk',
}

/** The Slandr this belongs to: the release's tag Compose was started with, or the version it was built from. */
export const VERSION = env.SLANDR_TAG && env.SLANDR_TAG !== 'local' ? env.SLANDR_TAG : pkg.version
