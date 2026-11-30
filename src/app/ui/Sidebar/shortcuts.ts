import { KEYS } from '../../../shared/keys';
import { collapsedCategoriesUpdate } from '../../logic/categories';
import { getSetting, setSetting } from '../../server/settings';
import { filterFacets, modal, modalActions, openId } from '../state';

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
    if (event.code === 'KeyF') {
      event.preventDefault();
      setSetting(KEYS.filterOn, !getSetting(KEYS.filterOn));
    } else if (event.code === 'KeyE' || event.code === 'KeyC') {
      event.preventDefault();
      setSetting(
        KEYS.collapsed,
        collapsedCategoriesUpdate(
          getSetting(KEYS.collapsed),
          filterFacets.value,
          event.code === 'KeyC',
        ),
      );
    }
  };
  doc.addEventListener('keydown', onKeyDown);
  return () => doc.removeEventListener('keydown', onKeyDown);
}
