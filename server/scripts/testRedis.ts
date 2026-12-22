import { CONFIG } from '../src/config';
import { RedisStore } from '../src/store/redisStore';
import { runSmokeTests } from './smokeTest';

async function deletePrefixKeys(store: RedisStore, prefix: string): Promise<number> {
  let cursor = '0';
  let deleted = 0;
  do {
    const [nextCursor, keys] = await store.client.scan(cursor, 'MATCH', `${prefix}*`, 'COUNT', 200);
    cursor = nextCursor;
    if (keys.length > 0) {
      await store.client.del(...keys);
      deleted += keys.length;
    }
  } while (cursor !== '0');
  return deleted;
}

async function countPrefixKeys(store: RedisStore, prefix: string): Promise<number> {
  let cursor = '0';
  let total = 0;
  do {
    const [nextCursor, keys] = await store.client.scan(cursor, 'MATCH', `${prefix}*`, 'COUNT', 200);
    cursor = nextCursor;
    total += keys.length;
  } while (cursor !== '0');
  return total;
}

async function main(): Promise<void> {
  const redisUrl = CONFIG.REDIS_URL;
  if (!redisUrl) {
    console.log(
      '[test:redis] REDIS_URL is not set — skipping live Redis smoke test.\n' +
        'Set REDIS_URL in server/.env (or pass it in the environment) and re-run `npm run test:redis`.'
    );
    process.exit(0);
  }

  const testPrefix = `prox:test:${Date.now()}:`;
  const store = new RedisStore(redisUrl, { keyPrefix: testPrefix });

  try {
    await store.client.ping();
    console.log(`[test:redis] Connected to Redis (using isolated prefix "${testPrefix}")`);
    await runSmokeTests({
      store,
      storeType: 'redis',
      label: 'RedisStore',
      eventTimeoutMs: 12_000,
    });
  } finally {
    // runSmokeTests closes `store`, so always clean up with a fresh connection
    // and never let cleanup errors mask a test failure.
    const cleanup = new RedisStore(redisUrl, { keyPrefix: testPrefix });
    try {
      const deleted = await deletePrefixKeys(cleanup, testPrefix);
      const remaining = await countPrefixKeys(cleanup, testPrefix);
      console.log(`[test:redis] Cleanup complete (deleted=${deleted}, remaining=${remaining})`);
    } catch (cleanupErr) {
      console.error('[test:redis] Cleanup warning:', cleanupErr);
    } finally {
      await cleanup.close();
    }
  }
}

main().catch((err) => {
  console.error('[test:redis] Failed:', err);
  process.exit(1);
});
