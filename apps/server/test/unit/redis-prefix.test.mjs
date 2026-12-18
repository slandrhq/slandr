// An instance's name in Redis (0.9.21, lib/redisPrefix.ts): its pub/sub channels start with it.
//   pnpm --filter @slandr/server test:unit
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { redisDatabase, defaultRedisPrefix } from '../../src/lib/redisPrefix.ts'

test('the database number from REDIS_URL, in its path or as ?db=', () => {
  assert.equal(redisDatabase('redis://localhost:6379'), 0)
  assert.equal(redisDatabase('redis://localhost:6379/'), 0)
  assert.equal(redisDatabase('redis://localhost:6379/11'), 11)
  assert.equal(redisDatabase('redis://:secret@redis:6379/3'), 3)
  assert.equal(redisDatabase('rediss://user:pw@example.com:6380?db=4'), 4)
  assert.equal(redisDatabase('redis://h:6379/11/'), 11)
  assert.equal(redisDatabase('redis+socket:///run/redis/redis.sock?db=3'), 3)
  assert.equal(redisDatabase('unix:///run/redis/redis.sock?db=5'), 5)
})

test('an address that names no number, or can\'t be read, is database 0', () => {
  assert.equal(redisDatabase('redis://localhost:6379/cache'), 0)
  assert.equal(redisDatabase('redis://localhost:6379/-1'), 0)
  assert.equal(redisDatabase('localhost:6379'), 0)
  assert.equal(redisDatabase('/run/redis/redis.sock'), 0)
  assert.equal(redisDatabase('redis+socket:///run/redis/redis.sock'), 0)
  assert.equal(redisDatabase(''), 0)
})

test('the prefix names the database, so two instances on one Redis differ', () => {
  assert.equal(defaultRedisPrefix('redis://redis:6379'), 'slandr:0:')
  assert.equal(defaultRedisPrefix('redis://redis:6379/2'), 'slandr:2:')
  assert.notEqual(defaultRedisPrefix('redis://redis:6379/1'), defaultRedisPrefix('redis://redis:6379/2'))
})
