// App bootstrap, loaded dynamically from src/web.tsx after Temporal, Duration,
// Instant and monkeypatch globals are installed.
import { signal } from '@preact/signals';
import { render, type ComponentType } from 'preact';

import './app/ui/app.css';
import { isClosedBrowsePath } from './app/logic/closedBrowse';
import { isFiltersPagePath } from './app/logic/filtersModal';
import { fetchBrandRatings, fetchReviews } from './app/server/api';
import { appUnlocked, me, startAuth } from './app/server/auth';
import { error, lots, setBrandRatings } from './app/server/catalog';
import { setReviews } from './app/server/reviews';
import { setSetting } from './app/server/settings';
import { settingsLoaded, settingsReady, startCatalog } from './app/server/source';
import { App } from './app/ui/App';
import { AppLock, LoginDialog } from './app/ui/Auth';
import { navFromUrl, startHistory, closeLot } from './app/ui/history';
import {
  closed,
  closingSoonIds,
  filteredOnly,
  filteredRuleId,
  onScreen,
  openId,
  page,
  startApp,
  watchOpenLot,
} from './app/ui/state';
import { CDN } from './shared/constants';
import { KEYS } from './shared/keys';

const isClosedPage = isClosedBrowsePath(location.pathname);
const isBrandsPage = /^\/brands\/?$/.test(location.pathname);
const isFiltersPage = isFiltersPagePath(location.pathname);
const routePage = signal<ComponentType | null>(null);

void appUnlocked
  .then(fetchBrandRatings)
  .then(setBrandRatings)
  .catch(reason => {
    console.warn('Could not load brand ratings', reason);
  });

void appUnlocked
  .then(fetchReviews)
  .then(setReviews)
  .catch(reason => {
    console.warn('Could not load item reviews', reason);
  });

if (isBrandsPage) {
  document.title = 'Brands – TL Catalog';
  void import('./app/ui/BrandsPage').then(m => {
    routePage.value = m.BrandsPage;
  });
} else if (isClosedPage) {
  document.title = 'Closed Lots – TL Catalog';
  void import('./app/ui/ClosedBrowsePage').then(m => {
    routePage.value = m.ClosedBrowsePage;
  });
} else if (isFiltersPage) {
  document.title = 'Filters – TL Catalog';
  void import('./app/ui/FiltersPage').then(m => {
    routePage.value = m.FiltersPage;
  });
  void appUnlocked.then(() => {
    startCatalog();
  });
} else {
  // A URL with parameters (/tlx?search=foo&sort=...) overrides the saved view, pages shown and open lot.
  const fromUrl = navFromUrl();
  if (fromUrl) {
    // A link to just the Won / Lost page (/tlx?closed=won) keeps the current view.
    if (new URLSearchParams(location.search).keys().some(k => k !== 'closed')) {
      setSetting(KEYS.view, fromUrl.view);
    }
    page.value = fromUrl.page;
    openId.value = fromUrl.openId;
    closed.value = fromUrl.closed;
    filteredOnly.value = fromUrl.filteredOnly;
    filteredRuleId.value = fromUrl.filteredRuleId ?? null;
  }

  // The app starts once the server is unlocked, so its first requests aren't refused.
  void appUnlocked.then(async () => {
    const initialLot = openId.peek();
    const stop =
      initialLot == null
        ? undefined
        : lots.subscribe(catalog => {
            const image = catalog.get(initialLot)?.images[0];
            if (image) {
              const preview = new Image();
              preview.fetchPriority = 'high';
              preview.src = `${CDN}/${image.image_large}`;
            }
          });
    startCatalog();
    await settingsReady;
    stop?.();
    startApp();
    startHistory();
    watchOpenLot(closeLot);
    void import('./app/server/live').then(({ startLiveWatch }) => {
      startLiveWatch(onScreen, openId, closingSoonIds);
    });
  });
}

function Root() {
  const state = me.value;
  if (!state) {
    return <p class="muted lock-page">Connecting…</p>;
  }
  if (state.app.locked) {
    return <AppLock />;
  }
  const Page = routePage.value;
  if (isBrandsPage) {
    return Page ? <Page /> : <p class="muted lock-page">Loading…</p>;
  }
  if (isClosedPage) {
    return (
      <>
        {Page ? <Page /> : <p class="muted lock-page">Loading…</p>}
        <LoginDialog />
      </>
    );
  }
  if (isFiltersPage) {
    if (!settingsLoaded.value) {
      return <p class="muted lock-page">{error.value || 'Loading settings…'}</p>;
    }
    return Page ? <Page /> : <p class="muted lock-page">Loading…</p>;
  }
  if (!settingsLoaded.value) {
    return <p class="muted lock-page">{error.value || 'Loading settings…'}</p>;
  }
  return (
    <>
      <App />
      <LoginDialog />
    </>
  );
}

startAuth();
render(<Root />, document.getElementById('app')!);
