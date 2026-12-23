// Live updates over the site's own Centrifugo websocket. Like the site, we
// subscribe only to the lots currently on screen (`lot:{id}`); when logged in,
// the server also pushes this account's outbid/winning events.
import { computed, effect, type ReadonlySignal } from '@preact/signals';
import { Centrifuge, type SubscribedContext, type Subscription } from 'centrifuge';

import { endsAtMs, type Standing } from '../../shared/lot';
import { ms } from '../../shared/time';
import { notifyOutbid } from './alerts';
import { fetchWsToken } from './api';
import { isAuthenticated, onAuthChange } from './auth';
import { bidPending } from './bid';
import {
  getLot,
  invalidateDetail,
  lifecycleRev,
  liveState,
  loadDetail,
  loaded,
  updateLot,
  type LiveState,
} from './catalog';
import { clock, EVERY_30_SECONDS } from './reactive';

export { liveState, type LiveState };

/**
 * The tlx server's relay to the site's Centrifugo websocket, which only accepts the site's own
 * Origin.
 */
const WS_URL = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;

/** Active `lot:{id}` channel subscriptions, by lot id. */
const subs = new Map<number, Subscription>();
/** Pending post-end verification timers for subscribed live lots, by lot id. */
const endTimers = new Map<number, ReturnType<typeof setTimeout>>();
/** Last `endsAtMs` verified via detail fetch for each lot, so each end time is checked once. */
const checkedEndAt = new Map<number, number>();
/** How long the set of watched lots must settle before subscriptions change. */
const WATCH_DEBOUNCE = Duration.from({ milliseconds: 300 });
/**
 * Wait briefly past `ends_at` before verifying with the site, giving WS soft-close updates first
 * shot.
 */
const END_CHECK_DELAY = Duration.from({ seconds: 3 });
/** Only arm timers for lots ending within this horizon; a 30 s effect arms nearer ones later. */
const END_TIMER_HORIZON_MS = 2 * 60_000;

function clearEndTimer(id: number) {
  const timer = endTimers.get(id);
  if (timer !== undefined) {
    clearTimeout(timer);
    endTimers.delete(id);
  }
}

function enqueueDetailCheck(id: number) {
  if (!behind.includes(id)) {
    behind.push(id);
    pump();
  }
}

/**
 * Schedule a one-shot site verification shortly after a watched `live` lot's `ends_at` passes,
 * catching soft-close extensions or closes that WS didn't deliver.
 */
function scheduleEndCheck(id: number) {
  clearEndTimer(id);
  if (!subs.has(id)) {
    return;
  }
  const lot = getLot(id);
  if (!lot || lot.status !== 'live') {
    return;
  }
  const end = endsAtMs(lot);
  if (Number.isNaN(end) || checkedEndAt.get(id) === end) {
    return;
  }
  const delay = end + ms(END_CHECK_DELAY) - Date.now();
  if (delay > END_TIMER_HORIZON_MS) {
    return;
  }
  endTimers.set(
    id,
    setTimeout(
      () => {
        endTimers.delete(id);
        const cur = getLot(id);
        if (!cur || !subs.has(id) || cur.status !== 'live') {
          return;
        }
        if (endsAtMs(cur) !== end) {
          scheduleEndCheck(id);
          return;
        }
        checkedEndAt.set(id, end);
        enqueueDetailCheck(id);
      },
      Math.max(0, delay),
    ),
  );
}

const setState = (s: LiveState) => void (liveState.value = s);

/** The websocket client, created on first use (null after a login change). */
let connecting: Promise<Centrifuge> | null = null;
/** Get the shared websocket client, connecting if needed. */
const connect = () => (connecting ??= open());
/** Lot ids currently on screen, re-subscribed after reconnecting. */
let watched: number[] = [];

/** Unsubscribe from a lot channel and drop it from the client. */
function drop(c: Centrifuge, sub: Subscription) {
  sub.unsubscribe();
  c.removeSubscription(sub);
}

// The connection token decides whether we get this account's outbid/winning
// events, so log in/out means a new connection (with the same lot channels).
onAuthChange(() => {
  const old = connecting;
  if (!old) {
    return;
  }
  const oldSubs = subs.values().toArray();
  subs.clear();
  connecting = null;
  void old.then(c => {
    oldSubs.forEach(sub => drop(c, sub));
    c.disconnect();
  });
  void watchLots(watched).catch(() => {});
});

/** Create and connect a websocket client; with a login, it also receives this account's bid events. */
async function open(): Promise<Centrifuge> {
  const token = isAuthenticated() ? await fetchWsToken().catch(() => null) : null;
  // Without a token the site's server still allows public lot channels.
  const c = new Centrifuge(WS_URL, token ? { token, getToken: () => fetchWsToken() } : {});
  c.on('connecting', () => setState('connecting'));
  c.on('connected', () => setState('connected'));
  c.on('disconnected', () => setState('disconnected'));
  // Server-side subscriptions (user:…) arrive as client-level publications.
  c.on('publication', ctx => {
    if (ctx.channel.startsWith('user:')) {
      void onUserPublication(ctx.data ?? {});
    }
  });
  c.connect();
  return c;
}

/** Apply this account's outbid/winning event to the lot it is about. */
export async function onUserPublication(d: {
  lot_id?: number | string;
  type?: string;
  relationship?: Standing | null;
}) {
  const lotId = Number(d.lot_id);
  const lot = getLot(lotId);
  if (!lot) {
    return;
  }
  let standing = d.relationship ?? null;
  if (!standing && (d.type === 'outbid' || d.type === 'winning')) {
    standing = {
      is_leading: d.type === 'winning',
      your_max_bid: lot.your_standing?.your_max_bid ?? null,
    };
  }
  if (standing) {
    const wasLeading = Boolean(lot.your_standing?.is_leading);
    const max = lot.your_standing?.your_max_bid;
    if (
      wasLeading &&
      !standing.is_leading &&
      (bidPending(lotId) || (max != null && lot.current_price < max))
    ) {
      invalidateDetail(lotId);
      try {
        await loadDetail(lot);
        const current = getLot(lotId);
        if (current?.your_standing?.is_leading === false) {
          notifyOutbid(current);
        }
        return;
      } catch {
        if (getLot(lotId) !== lot) {
          return;
        }
      }
    }
    updateLot(lotId, { your_standing: standing, has_bid: true }, { force: true });
    if (!standing.is_leading && (wasLeading || d.type === 'outbid')) {
      void alertOutbid(lotId);
    }
  }
}

/**
 * Alert an outbid with the lot's current price: lots off screen get no price updates, so refetch
 * them first (falling back to the price we have).
 */
async function alertOutbid(id: number) {
  const lot = getLot(id);
  if (lot && !subs.has(id)) {
    invalidateDetail(id);
    await loadDetail(lot).catch(() => {});
  }
  const now = getLot(id) ?? lot;
  if (now && !now.your_standing?.is_leading) {
    notifyOutbid(now);
  }
}

/** Apply a lot channel update (price, bids, end time, status) to the catalog. */
function onLotPublication(
  data:
    | {
        id?: number;
        current_price?: number;
        bid_count?: number;
        next_min_increment?: number;
        ends_at?: string;
        status?: string;
        version?: number;
      }
    | null
    | undefined,
) {
  if (typeof data?.id !== 'number') {
    return;
  }
  const patch: Partial<Lot> = {
    ...(data.current_price == null ? {} : { current_price: data.current_price }),
    ...(data.bid_count == null ? {} : { bid_count: data.bid_count }),
    ...(data.next_min_increment == null ? {} : { next_min_increment: data.next_min_increment }),
    ...(Number.isNaN(endsAtMs(data)) ? {} : { ends_at: data.ends_at }),
    ...(data.status == null ? {} : { status: data.status }),
    ...(data.version == null ? {} : { version: data.version }),
  };
  // Only the fields the message actually carried.
  updateLot(data.id, patch);
  scheduleEndCheck(data.id);
}

/** Keep subscriptions in sync with the lots on screen. */
async function watchLots(ids: number[]) {
  watched = ids;
  const conn = connect();
  const c = await conn;
  // Drop stale calls if auth changed and replaced the client while connecting.
  if (connecting !== conn) {
    return;
  }
  const want = watched.toSet();
  for (const [id, sub] of subs) {
    if (!want.has(id)) {
      clearEndTimer(id);
      drop(c, sub);
      subs.delete(id);
    }
  }
  // Lots on screen that aren't subscribed yet.
  for (const id of want.difference(subs)) {
    const sub = c.getSubscription(`lot:${id}`) ?? c.newSubscription(`lot:${id}`);
    sub.on('publication', ctx => onLotPublication(ctx.data));
    sub.on('subscribed', ctx => catchUp(id, ctx));
    sub.subscribe();
    subs.set(id, sub);
    scheduleEndCheck(id);
  }
}

/** Keep live prices for the lots on screen, the open lot, and bid/watchlisted closing-soon lots. */
export function startLiveWatch(
  onScreen: ReadonlySignal<number[]>,
  openId: ReadonlySignal<number | null>,
  closingSoonIds?: ReadonlySignal<number[]>,
) {
  const watchKey = computed(() => {
    const ids = new Set(onScreen.value);
    const id = openId.value;
    if (id != null) {
      ids.add(id);
    }
    if (closingSoonIds) {
      for (const soonId of closingSoonIds.value) {
        ids.add(soonId);
      }
    }
    return [...ids].join(',');
  });
  effect(() => {
    const key = watchKey.value;
    if (!loaded.value) {
      return;
    }
    const ids = key ? key.split(',').map(Number) : [];
    const t = setTimeout(() => void watchLots(ids).catch(() => {}), ms(WATCH_DEBOUNCE));
    return () => clearTimeout(t);
  });
  // Arm end-time checks as watched lots enter the final 2 minutes or when their end time changes.
  effect(() => {
    void lifecycleRev.value;
    void clock(EVERY_30_SECONDS);
    if (!loaded.value) {
      return;
    }
    for (const id of subs.keys()) {
      scheduleEndCheck(id);
    }
  });
}

// ---------------------------------------------------------------------------
// Catching up lots that changed before they came on screen
// ---------------------------------------------------------------------------
const CATCH_UP_CONCURRENCY = 2;
/** Lots waiting to be refetched, oldest first. */
const behind: number[] = [];
let fetching = 0;

/** Queue the lot for a refetch if the channel is ahead of our copy. */
function catchUp(id: number, ctx: SubscribedContext) {
  const lot = getLot(id);
  const offset = ctx.streamPosition?.offset;
  if (lot && offset != null && offset > lot.version) {
    enqueueDetailCheck(id);
  }
  scheduleEndCheck(id);
}

/** Refetch queued lots a couple at a time, skipping any that left the screen. */
function pump() {
  while (fetching < CATCH_UP_CONCURRENCY && behind.length) {
    const lot = getLot(behind.shift()!);
    if (!lot || !subs.has(lot.id)) {
      continue;
    }
    fetching++;
    invalidateDetail(lot.id);
    // loadDetail updates the catalog entry; failures just leave the old copy.
    void loadDetail(lot)
      .catch(() => {})
      .finally(() => {
        fetching--;
        scheduleEndCheck(lot.id);
        pump();
      });
  }
}
