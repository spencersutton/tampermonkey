import { KEYS } from '../../../shared/keys';
import { collapsedCategoriesUpdate } from '../../logic/categories';
import { DEFAULT_VIEW } from '../../logic/viewState';
import { getSetting, setSetting } from '../../server/settings';
import {
  closed,
  filteredOnly,
  filterFacets,
  gridView,
  includeExcluded,
  modal,
  modalActions,
  openFiltered,
  openId,
  setView,
  toggleIncludeExcluded,
} from '../state';

/** Global catalog keyboard shortcuts; attach as a ref on a mounted element. */
export function catalogShortcuts(element: HTMLDivElement | null) {
  if (!element) {
    return;
  }
  const doc = element.ownerDocument;
  const onKeyDown = (event: KeyboardEvent) => {
    if (
      event.ctrlKey ||
      event.metaKey ||
      event.repeat ||
      event.isComposing ||
      event.defaultPrevented ||
      modal.peek() ||
      openId.peek() != null
    ) {
      return;
    }
    const inField = () =>
      doc.activeElement?.closest(
        'input, textarea, select, [contenteditable]:not([contenteditable="false"])',
      );
    if (!event.altKey && (event.key === '?' || (event.shiftKey && event.code === 'Slash'))) {
      if (inField()) {
        return;
      }
      event.preventDefault();
      modalActions.showShortcuts();
      return;
    }
    if (!event.altKey && !event.shiftKey && event.key === '/') {
      const search = doc.querySelector<HTMLInputElement>('input.search');
      if (inField() || !search) {
        return;
      }
      event.preventDefault();
      search.focus();
      search.select();
      return;
    }
    if (!event.altKey && !event.shiftKey && (event.key === 'j' || event.key === 'k')) {
      if (inField() || closed.peek() != null) {
        return;
      }
      const cards = [...doc.querySelectorAll<HTMLElement>('article[data-lot]')];
      if (!cards.length) {
        return;
      }
      const activeCard = doc.activeElement?.closest<HTMLElement>('article[data-lot]') ?? null;
      const curIndex = activeCard ? cards.indexOf(activeCard) : -1;
      let nextIndex = 0;
      if (event.key === 'j') {
        nextIndex = curIndex < 0 ? 0 : Math.min(cards.length - 1, curIndex + 1);
      } else {
        nextIndex = curIndex <= 0 ? 0 : curIndex - 1;
      }
      const link = cards[nextIndex]?.querySelector<HTMLElement>('.card-title');
      if (link) {
        event.preventDefault();
        link.focus({ preventScroll: true });
        cards[nextIndex]?.scrollIntoView({ block: 'nearest' });
      }
      return;
    }
    if (!event.altKey || !event.shiftKey) {
      return;
    }
    switch (event.code) {
      case 'KeyF':
        event.preventDefault();
        setSetting(KEYS.filterOn, !getSetting(KEYS.filterOn));
        break;
      case 'KeyR':
        event.preventDefault();
        setSetting(KEYS.removeFiltered, !getSetting(KEYS.removeFiltered));
        break;
      case 'KeyV':
        event.preventDefault();
        openFiltered(!filteredOnly.peek());
        break;
      case 'KeyS':
        if (
          closed.peek() != null ||
          (gridView.peek().excludedMatches === 0 && !includeExcluded.peek())
        ) {
          return;
        }
        event.preventDefault();
        toggleIncludeExcluded();
        break;
      case 'KeyX':
        event.preventDefault();
        setView(DEFAULT_VIEW);
        break;
      case 'KeyE':
      case 'KeyC':
        event.preventDefault();
        setSetting(
          KEYS.collapsed,
          collapsedCategoriesUpdate(
            getSetting(KEYS.collapsed),
            filterFacets.value,
            event.code === 'KeyC',
          ),
        );
        break;
    }
  };
  doc.addEventListener('keydown', onKeyDown);
  return () => doc.removeEventListener('keydown', onKeyDown);
}
