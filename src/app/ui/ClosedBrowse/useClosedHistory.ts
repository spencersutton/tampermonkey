import { useEffect, useRef, useState } from 'preact/hooks';

import {
  CLOSED_BROWSE_PATH,
  closedNavFromUrl,
  closedNavToUrl,
  isClosedHistoryEntry,
  nextClosedHistoryAction,
  type ClosedBrowseNav,
} from '../../logic/closedBrowse';
import { HistorySync } from '../historySync';

/**
 * Keep the /closed page's URL and browser history in step with its state: `record` a navigation,
 * close the open lot with `closeLot`, and back / forward call `onPop` with the entry's state and
 * put its scroll position back.
 */
export function useClosedHistory(
  navRef: { readonly current: ClosedBrowseNav },
  onPop: (nav: ClosedBrowseNav) => void,
) {
  const [sync] = useState(() => new HistorySync(isClosedHistoryEntry));
  const onPopRef = useRef(onPop);
  onPopRef.current = onPop;

  useEffect(() => {
    history.scrollRestoration = 'manual';
    if (!isClosedHistoryEntry(history.state)) {
      const { entry } = nextClosedHistoryAction(history.state, navRef.current, 'init');
      history.replaceState(
        { ...entry, scrollY: window.scrollY },
        '',
        location.pathname + location.search,
      );
    }
    const pop = (e: PopStateEvent) => {
      sync.reset();
      onPopRef.current(closedNavFromUrl(location.search));
      const y = isClosedHistoryEntry(e.state) ? (e.state.scrollY ?? 0) : 0;
      requestAnimationFrame(() => window.scrollTo(0, y));
    };
    window.addEventListener('popstate', pop);
    window.addEventListener('scroll', sync.onScroll, { passive: true });
    return () => {
      sync.reset();
      window.removeEventListener('popstate', pop);
      window.removeEventListener('scroll', sync.onScroll);
    };
  }, []);

  /** Record a move to `next`, pushing or replacing the entry depending on what changed. */
  const record = (next: ClosedBrowseNav, intent: 'lot' | 'search' | 'other') => {
    sync.reset();
    const url = closedNavToUrl(next, location.pathname || CLOSED_BROWSE_PATH);
    if (url === location.pathname + location.search && isClosedHistoryEntry(history.state)) {
      return;
    }
    const { mode, entry } = nextClosedHistoryAction(history.state, next, intent);
    sync.write(mode, entry, url);
  };

  /** Close the open lot by going back when opening it made the current entry, else by `close`. */
  const closeLot = (close: () => void) => {
    const cur: unknown = history.state;
    sync.closeLot(
      isClosedHistoryEntry(cur) && cur.kind === 'lot' && cur.openId === navRef.current.openId,
      close,
    );
  };

  return { record, closeLot };
}
