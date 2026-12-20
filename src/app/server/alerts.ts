// In-app and optional browser notifications for real-time outbid events and ending-soon lots.
import { effect } from '@preact/signals';

import { hasLotIdFilter } from '../../shared/filters';
import * as format from '../../shared/format';
import { KEYS } from '../../shared/keys';
import { endsAtMs } from '../../shared/lot';
import { ms } from '../../shared/time';
import { closingSoonLots, hasBidOn, shortTitle } from '../logic/bid';
import { timeLabel } from '../logic/util';
import { isAuthenticated } from './auth';
import { lots, rev } from './catalog';
import { clock, EVERY_30_SECONDS } from './reactive';
import { getSetting, setSetting } from './settings';
import { toast } from './toast';

const ENDING_SOON_WINDOW = Duration.from({ minutes: 5 });

let onOpenLot: ((lot: Lot) => void) | null = null;
const warnedEnding = new Set<number>();

/** Whether the browser supports desktop/system notifications. */
export const notificationsSupported = () => typeof Notification !== 'undefined';

/** Enable or disable browser notifications (requesting permission when enabling). */
export async function setBrowserAlerts(enable: boolean): Promise<boolean> {
  if (!enable) {
    setSetting(KEYS.alertsEnabled, false);
    return false;
  }
  if (!notificationsSupported()) {
    toast('bad', 'This browser does not support notifications.');
    setSetting(KEYS.alertsEnabled, false);
    return false;
  }
  let perm = Notification.permission;
  if (perm === 'default') {
    perm = await Notification.requestPermission();
  }
  const ok = perm === 'granted';
  setSetting(KEYS.alertsEnabled, ok);
  if (!ok) {
    toast('bad', 'Browser notification permission was not granted.');
  }
  return ok;
}

function sendBrowserNotification(title: string, body: string, tag: string, lot?: Lot) {
  if (
    !getSetting(KEYS.alertsEnabled) ||
    !notificationsSupported() ||
    Notification.permission !== 'granted'
  ) {
    return;
  }
  try {
    const n = new Notification(title, { body, tag });
    if (lot) {
      n.addEventListener('click', () => {
        if (typeof window !== 'undefined') {
          window.focus();
        }
        onOpenLot?.(lot);
        n.close();
      });
    }
  } catch {
    // Ignore environments where Notification constructor is restricted.
  }
}

/** Notify the user that they were just outbid on `lot`. */
export function notifyOutbid(lot: Lot) {
  if (hasLotIdFilter(getSetting(KEYS.filters), lot.id)) {
    return;
  }
  const title = shortTitle(lot.title);
  const body = `Outbid on “${title}” (now ${format.dollars(lot.current_price)})`;
  toast('bad', body);
  sendBrowserNotification('Outbid on TL Catalog', body, `outbid:${lot.id}`, lot);
}

/** Monitor bid/watchlisted lots and alert once when they enter the final 5 minutes. */
export function startAlerts(open: (lot: Lot) => void): () => void {
  onOpenLot = open;
  const windowMs = ms(ENDING_SOON_WINDOW);
  return effect(() => {
    void rev.value;
    const now = clock(EVERY_30_SECONDS);
    if (!isAuthenticated()) {
      return;
    }
    const filters = getSetting(KEYS.filters);
    const all = lots.value;
    for (const id of warnedEnding) {
      const lot = all.get(id);
      if (!lot || endsAtMs(lot) <= now) {
        warnedEnding.delete(id);
      }
    }
    for (const lot of closingSoonLots(all.values(), now, filters, windowMs)) {
      if (!warnedEnding.has(lot.id)) {
        warnedEnding.add(lot.id);
        const { text } = timeLabel(endsAtMs(lot), now);
        const title = shortTitle(lot.title);
        let status = 'watching';
        if (lot.your_standing?.is_leading) {
          status = 'winning';
        } else if (hasBidOn(lot)) {
          status = 'outbid';
        }
        const body = `Ending in ${text} (${status}, ${format.dollars(lot.current_price)}): “${title}”`;
        toast('info', body);
        sendBrowserNotification('Lot ending soon', body, `ending:${lot.id}`, lot);
      }
    }
  });
}
