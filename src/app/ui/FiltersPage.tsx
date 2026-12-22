import { useCallback, useMemo, useState } from 'preact/hooks';

import { KEYS } from '../../shared/keys';
import { countFilterMatches, filtersPageHref, parseFiltersPageUrl } from '../logic/filtersModal';
import { loaded, lots } from '../server/catalog';
import { useSetting } from '../server/settings';
import { FiltersWorkspace } from './FiltersModal';
import { catalogFilterIndex, catalogSiteLabels, openLots } from './state';
import { Toasts } from './Toasts';

/** Dedicated /filters full-page filter management UI. */
export function FiltersPage() {
  const [urlParams] = useState(() => parseFiltersPageUrl(location.search));
  const [rules] = useSetting(KEYS.filters);
  const currentOpenLots = openLots.value;
  const siteLabels = catalogSiteLabels.value;
  const filterIndex = catalogFilterIndex.value;
  const catalogLoaded = loaded.value;
  const initialLot =
    urlParams.initialLotId != null ? lots.value.get(urlParams.initialLotId) : undefined;

  const { matchCounts, matchedTotal } = useMemo(
    () => countFilterMatches(filterIndex, rules),
    [filterIndex, rules],
  );

  const handleSelectionChange = useCallback(
    (state: { ruleId: string | null; createNew: boolean; lotId: number | null }) => {
      const nextUrl = filtersPageHref(state);
      const curUrl = `${location.pathname}${location.search}`;
      if (curUrl !== nextUrl) {
        history.replaceState(history.state, '', nextUrl);
      }
    },
    [],
  );

  if (urlParams.initialLotId != null && !initialLot && !catalogLoaded) {
    return <p class="muted lock-page">Loading catalog…</p>;
  }

  return (
    <>
      <FiltersWorkspace
        mode="page"
        openLots={currentOpenLots}
        siteLabels={siteLabels}
        filterIndex={filterIndex}
        matchCounts={matchCounts}
        matchedTotal={matchedTotal}
        initialRuleId={urlParams.initialRuleId}
        createNew={urlParams.createNew}
        initialLot={initialLot}
        onSelectionChange={handleSelectionChange}
      />
      <Toasts />
    </>
  );
}
