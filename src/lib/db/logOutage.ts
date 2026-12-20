/**
 * Reports a lost datastore connection once per outage. Without an `error`
 * listener ioredis prints a stack trace on every retry, and a pg Pool throws.
 * Callers already fall back, so only the kind of error is logged: messages can
 * contain the connection URL.
 */
export function logOutage(store: string): { down: (err: Error) => void; up: () => void } {
  let reported = false;
  return {
    down(err) {
      if (reported) return;
      reported = true;
      console.warn(`[db] ${store} unavailable (${(err as NodeJS.ErrnoException).code ?? err.name}); continuing without it and retrying`);
    },
    up() { reported = false; },
  };
}
