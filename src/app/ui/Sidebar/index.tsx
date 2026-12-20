import type { Facets } from '../../logic/facets';
import type { ViewState } from '../../logic/viewState';
import { modalActions } from '../state';
import { FiltersSection } from './FiltersSection';
import { HideFilterSection } from './HideFilterSection';
import { SavedSearchesSection, type SavedSearchesProps } from './SavedSearchesSection';
import { SettingsSection } from './SettingsSection';
import { catalogShortcuts } from './shortcuts';

interface Props {
  view: ViewState;
  facets: Facets;
  matchedTotal: number;
  pickup: string;
  authed: boolean;
  saved: SavedSearchesProps;
}

/** Left sidebar: saved searches, filters, hide/filter summary and settings. */
export function Sidebar(props: Props) {
  return (
    <div class="sidebar-inner" ref={catalogShortcuts}>
      <SavedSearchesSection {...props.saved} />
      <FiltersSection {...props} />
      <HideFilterSection matchedTotal={props.matchedTotal} />
      <SettingsSection />
      <button
        type="button"
        class="btn-text"
        onClick={modalActions.showShortcuts}
        title="Keyboard shortcuts (?)"
        aria-keyshortcuts="Shift+/"
      >
        Keyboard shortcuts (?)
      </button>
    </div>
  );
}
