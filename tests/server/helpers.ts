// Small helpers for the server tests.

/** Resolve once `check()` is true, polling every few ms; fail after `timeoutMs`. */
export async function until(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (!check()) {
    if (performance.now() > deadline) {
      throw new Error(`timed out after ${timeoutMs}ms waiting for ${check.toString()}`);
    }
    await Bun.sleep(2);
  }
}

/** A stand-in for fetch (Bun's type also wants `preconnect`, which nothing here uses). */
export const fakeFetch = (
  fn: (input: string | URL | Request, init?: RequestInit) => Promise<Response>,
): typeof fetch => Object.assign(fn, { preconnect: () => {} });
