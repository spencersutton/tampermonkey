// Browser back/forward for the /tlx app. Delegates URL encoding/parsing and
// push-vs-replace decisions to logic/history.ts; this file only touches
// window.history, location and scroll.
import { batch, computed, effect } from '@preact/signals';

import { KEYS } from '../../shared/keys';
import {
  isHistoryEntry,
  navFromUrl as parseNavUrl,
  navKey,
  navToUrl,
  nextHistoryAction,
  type NavState,
} from '../logic/history';
import { activeFilterCount, normalizeView } from '../logic/viewState';
import { setSetting } from '../server/settings';
import { HistorySync } from './historySync';
import {
  closed,
  filteredOnly,
  filteredPattern,
  includeExcluded,
  modal,
  openId,
  page,
  storedView,
} from './state';

/** The state a /tlx URL describes, or null when it has no parameters. */
export const navFromUrl = (search = location.search) => parseNavUrl(search);

const sync = new HistorySync(isHistoryEntry);

function record(nav: NavState) {
  const { mode, entry } = nextHistoryAction(history.state, nav);
  sync.write(mode, entry, navToUrl(nav, location.pathname));
}

const current = computed((): NavState => ({
  view: storedView.value,
  page: page.value,
  openId: openId.value,
  closed: closed.value,
  filteredOnly: filteredOnly.value,
  filteredPattern: filteredPattern.value,
}));

function restore(nav: Omit<NavState, 'view'> & { view: unknown }) {
  batch(() => {
    const prev = storedView.peek();
    const next = normalizeView(nav.view);
    if (
      next.search.trim() !== prev.search.trim() ||
      next.mine !== prev.mine ||
      nav.filteredOnly !== filteredOnly.peek() ||
      (nav.filteredPattern ?? null) !== filteredPattern.peek() ||
      (activeFilterCount(next) === 0 && !nav.filteredOnly)
    ) {
      includeExcluded.value = false;
    }
    setSetting(KEYS.view, next);
    page.value = nav.page;
    openId.value = nav.openId;
    closed.value = nav.closed;
    filteredOnly.value = nav.filteredOnly;
    filteredPattern.value = nav.filteredPattern ?? null;
    modal.value = null;
  });
}

/**
 * Keep browser history in step with the view, page, open lot and closed page: changes are recorded,
 * and back / forward restore the entry's state and put the scroll position back. Call once.
 */
export function startHistory() {
  history.scrollRestoration = 'manual';
  effect(() => {
    const nav = current.value;
    const cur: unknown = history.state;
    if (!isHistoryEntry(cur) || navKey(cur) !== navKey(nav)) {
      record(nav);
    }
  });

  window.addEventListener('popstate', e => {
    sync.reset();
    if (!isHistoryEntry(e.state)) {
      return;
    }
    const y = e.state.scrollY ?? 0;
    if (navKey(e.state) === navKey(current.peek())) {
      window.scrollTo(0, y);
    } else {
      restore(e.state);
      // Once the restored page has rendered.
      requestAnimationFrame(() => window.scrollTo(0, y));
    }
  });

  window.addEventListener('scroll', sync.onScroll, { passive: true });
}

/**
 * Close the open lot, by going back when opening it made the current entry, so back after closing
 * doesn't reopen it.
 */
export function closeLot() {
  const cur: unknown = history.state;
  sync.closeLot(isHistoryEntry(cur) && cur.kind === 'lot' && cur.openId === openId.peek(), () => {
    openId.value = null;
  });
}
