// Apply the database migrations (production: `node dist/db/migrate.js`, run
// by the container before the server starts). Development uses drizzle-kit.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { closeDb, getDb } from './index.js'

const folder = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations')
// With none of the timeouts requests have (db/index.ts): a migration takes as long as it needs
await migrate(getDb({ timeouts: false }), { migrationsFolder: folder })
await closeDb()
console.log('Database migrations are up to date.')
