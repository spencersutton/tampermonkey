// Browser history plumbing shared by the catalog (history.ts) and the /closed page.
import { ms } from '../../shared/time';

/** Scroll positions are saved this long after scrolling stops. */
const SCROLL_SAVE_DEBOUNCE = Duration.from({ milliseconds: 200 });

/**
 * The window.history plumbing shared by the catalog and the /closed page: pushing or replacing
 * entries while keeping each entry's scroll position, and closing a lot by going back.
 */
export class HistorySync<E extends { scrollY?: number | undefined }> {
  #scrollTimer: ReturnType<typeof setTimeout> | undefined;
  #closingLot = false;
  readonly #isEntry: (state: unknown) => state is E;

  constructor(isEntry: (state: unknown) => state is E) {
    this.#isEntry = isEntry;
  }

  /** Forget a pending scroll save and close (on any navigation). */
  reset() {
    this.#closingLot = false;
    clearTimeout(this.#scrollTimer);
  }

  /** Push or replace the current entry, saving the scroll position on the entry being left. */
  write(mode: 'push' | 'replace', entry: E, url: string) {
    this.reset();
    if (mode === 'push') {
      if (this.#isEntry(history.state)) {
        history.replaceState({ ...history.state, scrollY: window.scrollY }, '');
      }
      history.pushState(entry, '', url);
    } else {
      history.replaceState({ ...entry, scrollY: window.scrollY }, '', url);
    }
  }

  /** Remember the current entry's scroll position, debounced (browsers rate-limit replaceState). */
  readonly onScroll = () => {
    clearTimeout(this.#scrollTimer);
    this.#scrollTimer = setTimeout(() => {
      if (this.#isEntry(history.state)) {
        history.replaceState({ ...history.state, scrollY: window.scrollY }, '');
      }
    }, ms(SCROLL_SAVE_DEBOUNCE));
  };

  /**
   * Close the open lot: go back when opening it made the current entry (`openedHere`), so back
   * after closing doesn't reopen it, ignoring repeats until that lands; otherwise call `close`.
   */
  closeLot(openedHere: boolean, close: () => void) {
    if (!openedHere) {
      close();
    } else if (!this.#closingLot) {
      this.#closingLot = true;
      history.back();
    }
  }
}
