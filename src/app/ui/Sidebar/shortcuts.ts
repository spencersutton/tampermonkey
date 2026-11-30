import { KEYS } from '../../../shared/keys';
import { collapsedCategoriesUpdate } from '../../logic/categories';
import { DEFAULT_VIEW } from '../../logic/view';
import { getSetting, setSetting } from '../../server/settings';
import {
  filteredOnly,
  filterFacets,
  modal,
  modalActions,
  openFiltered,
  openId,
  setView,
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
      case 'KeyH':
        event.preventDefault();
        setSetting(KEYS.showHidden, !getSetting(KEYS.showHidden));
        break;
      case 'KeyV':
        event.preventDefault();
        openFiltered(!filteredOnly.peek());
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
