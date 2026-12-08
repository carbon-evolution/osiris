import net from 'node:net';

/**
 * Reachability of the services the DB-backed suites need, so they can skip
 * locally when Redis or Postgres isn't running instead of failing.
 *
 * In CI (CI=true) nothing is skipped: the workflow provides both services, so
 * an unreachable one must fail the run rather than hide behind a skip.
 * Start them locally with `npm run services:up`.
 */
function reachable(host: string, port: number, timeoutMs = 500): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (ok: boolean) => { socket.destroy(); resolve(ok); };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

const inCI = process.env.CI === 'true';

async function skipUnless(name: string, host: string, port: number): Promise<boolean> {
  if (inCI || (await reachable(host, port))) return false;
  console.warn(`[test] ${name} not reachable at ${host}:${port}; skipping (run \`npm run services:up\`)`);
  return true;
}

const redisUrl = new URL(process.env.REDIS_URL ?? 'redis://localhost:6379');

/** True when the Redis-backed suites should be skipped. */
export const skipRedis = await skipUnless('Redis', redisUrl.hostname, Number(redisUrl.port || 6379));

/** True when the Postgres-backed suites should be skipped. */
export const skipPostgres = await skipUnless('Postgres', process.env.PG_HOST ?? 'localhost', Number(process.env.PG_PORT ?? 5432));
