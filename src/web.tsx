// Entry point of the web app (the tlx server serves it; see src/server/): the
// catalog UI behind the server's password prompt, with the site login form
// available from anywhere.
import 'temporal-polyfill/global';
import './shared/monkeypatch';
import './shared/globals';
import { render } from 'preact';

import './app/ui/app.css';
import { isClosedBrowsePath } from './app/logic/closedBrowse';
import { isFiltersPath } from './app/logic/filtersPage';
import { fetchBrandRatings } from './app/server/api';
import { appUnlocked, me, startAuth } from './app/server/auth';
import { error, lots, setBrandRatings } from './app/server/catalog';
import { startLiveWatch } from './app/server/live';
import { setSetting } from './app/server/settings';
import { settingsLoaded, settingsReady, startCatalog } from './app/server/source';
import { App } from './app/ui/App';
import { AppLock, LoginDialog } from './app/ui/Auth';
import { BrandsPage } from './app/ui/BrandsPage';
import { ClosedBrowsePage } from './app/ui/ClosedBrowsePage';
import { FiltersPage } from './app/ui/FiltersPage';
import { navFromUrl, startHistory } from './app/ui/history';
import {
  closed,
  filteredOnly,
  filteredPattern,
  onScreen,
  openId,
  page,
  startApp,
} from './app/ui/state';
import { CDN } from './shared/constants';
import { KEYS } from './shared/keys';

const isClosedPage = isClosedBrowsePath(location.pathname);
const isBrandsPage = /^\/brands\/?$/.test(location.pathname);
const isFiltersPage = isFiltersPath(location.pathname);

void appUnlocked
  .then(fetchBrandRatings)
  .then(setBrandRatings)
  .catch(reason => {
    console.warn('Could not load brand ratings', reason);
  });

if (isBrandsPage) {
  document.title = 'Brands – TL Catalog';
} else if (isClosedPage) {
  document.title = 'Closed Lots – TL Catalog';
} else if (isFiltersPage) {
  document.title = 'Filters – TL Catalog';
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
    filteredPattern.value = fromUrl.filteredPattern ?? null;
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
    startLiveWatch(onScreen, openId);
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
  if (isBrandsPage) {
    return <BrandsPage />;
  }
  if (isClosedPage) {
    return (
      <>
        <ClosedBrowsePage />
        <LoginDialog />
      </>
    );
  }
  if (!settingsLoaded.value) {
    return <p class="muted lock-page">{error.value || 'Loading settings…'}</p>;
  }
  if (isFiltersPage) {
    return <FiltersPage />;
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
