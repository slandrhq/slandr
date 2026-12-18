import { getDb } from './index.js'
import { user } from './schema/auth.js'

async function seed() {
  const db = getDb()
  console.log('🌱 Seeding database...')

  // Better Auth manages password hashing — use the auth API to create users in production.
  // This seed just verifies the DB connection is alive.
  const rows = await db.select({ id: user.id }).from(user).limit(1)
  console.log(`  DB connected — ${rows.length} existing users found`)

  console.log('✅ Seed complete')
  process.exit(0)
}

seed().catch((err) => {
  console.error('Seed failed:', err)
  process.exit(1)
})
