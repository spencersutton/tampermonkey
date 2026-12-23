import { SOFT_CLOSE_GRACE_MS } from '../../shared/lot';

const duration = new Intl.DurationFormat([], { style: 'narrow' });

/**
 * Time left until `endsAt` as a short label ("2d 3h", "1h 5m", "4m 9s"); `soon` is true within the
 * last hour. When `live` is true and `endsAt` just passed within the soft-close grace window,
 * returns "Closing…" instead of prematurely claiming "Closed".
 */
export function timeLabel(endsAt: number, now: number, live = false) {
  const left = Duration.from({ milliseconds: endsAt - now }).round({ largestUnit: 'day' });
  if (left.sign <= 0) {
    if (live && now - endsAt < SOFT_CLOSE_GRACE_MS) {
      return { text: 'Closing…', soon: true };
    }
    return { text: 'Closed', soon: true };
  }
  let smallestUnit: Temporal.TimeUnit = 'second';
  if (left.days > 0) {
    smallestUnit = 'hour';
  } else if (left.hours > 0) {
    smallestUnit = 'minute';
  }
  const rounded = left.round({ smallestUnit, roundingMode: 'trunc' });
  return {
    text: duration.format(rounded),
    soon: Duration.compare(left, { hours: 1 }) <= 0,
  };
}

const relative = new Intl.RelativeTimeFormat([], { numeric: 'auto' });

/**
 * How long ago `ts` was, in its largest whole unit: "now", "12 minutes ago", "5 hours ago",
 * "yesterday".
 */
export function ago(ts: number, now: number) {
  const elapsed = Duration.from({ milliseconds: now - ts }).round({ largestUnit: 'day' });
  if (elapsed.days > 0) {
    return relative.format(-elapsed.days, 'day');
  }
  if (elapsed.hours > 0) {
    return relative.format(-elapsed.hours, 'hour');
  }
  if (elapsed.minutes > 0) {
    return relative.format(-elapsed.minutes, 'minute');
  }
  return relative.format(0, 'second');
}

/** Remaining time as "m:ss", or "Ns" under a minute. */
export function countdown(ms: number) {
  const left = Duration.from({ milliseconds: Math.max(0, ms) }).round({
    largestUnit: 'minute',
    smallestUnit: 'second',
    roundingMode: 'ceil',
  });
  if (left.minutes === 0) {
    return `${left.seconds}s`;
  }
  return `${left.minutes}:${String(left.seconds).padStart(2, '0')}`;
}

/** Message from an Error, or the thrown value as text. */
export const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** A plain amount: optional $, digits with or without correct thousands commas, optional decimals. */
const AMOUNT = /^\$?\s*(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/;

/**
 * Parse user-typed money/number input ("$1,200") into a number, or null if it isn't exactly one, so
 * typos like "150 200", "1,50" or "15O" are rejected rather than read as some other amount.
 */
export function parseNum(s: string): number | null {
  const text = s.trim();
  return AMOUNT.test(text) ? Number(text.replace(/[$,\s]/g, '')) : null;
}

/** `fn`, cached per argument forever: only for keys from a small or short-lived set. */
export function memoize<T, R>(fn: (arg: T) => R): (arg: T) => R {
  const cache = new Map<T, R>();
  return arg => cache.getOrInsertComputed(arg, fn);
}

/**
 * `fn`, recomputed only when any argument changes (by identity), e.g. to compile a settings list
 * once.
 */
export function memoLast<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  let last: { args: A; result: R } | null = null;
  return (...args) => {
    if (last && last.args.length === args.length && args.every((a, i) => a === last!.args[i])) {
      return last.result;
    }
    const result = fn(...args);
    last = { args, result };
    return result;
  };
}
