// Logging to stderr with a timestamp.
import { ms } from '../shared/time';

let verbose = false;

export function setVerbose(on: boolean) {
  verbose = on;
}

const stamp = () =>
  Temporal.Now.instant().toString({ smallestUnit: 'second' }).replace('T', ' ').slice(0, 19);

export const log = {
  debug: (message: string) => {
    if (verbose) {
      console.error(`${stamp()} DEBUG ${message}`);
    }
  },
  info: (message: string) => console.error(`${stamp()} INFO ${message}`),
  warn: (message: string) => console.error(`${stamp()} WARNING ${message}`),
  error: (message: string, e?: unknown) =>
    console.error(`${stamp()} ERROR ${message}`, ...(e === undefined ? [] : [e])),
};

/** Event signal for a background loop: wake() makes the next (or current) wait() return. */
export class Waker {
  private pending = false;
  private resolve: (() => void) | null = null;

  wake() {
    this.pending = true;
    this.resolve?.();
  }

  /** Wait for wake(), `timeout`, or `signal` abort; clears the wake-up either way. */
  async wait(timeout?: Duration, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
      this.pending = false;
      return;
    }
    if (!this.pending) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await new Promise<void>(resolve => {
        const done = () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', done);
          this.resolve = null;
          resolve();
        };
        this.resolve = done;
        signal?.addEventListener('abort', done, { once: true });
        if (timeout !== undefined) {
          timer = setTimeout(done, ms(timeout));
        }
      });
    }
    this.pending = false;
  }
}
