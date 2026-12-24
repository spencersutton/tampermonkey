import { batch } from '@preact/signals';
import { useEffect, useState } from 'preact/hooks';

import { retailBreakdown, retailWithTax } from '../../shared/cost';
import * as format from '../../shared/format';
import { lotHref } from '../../shared/keys';
import { endsAtMs } from '../../shared/lot';
import { cleanDescription } from '../logic/catalog';
import { categorySelection } from '../logic/categories';
import type { Row } from '../logic/rows';
import { errorMessage } from '../logic/util';
import { DEFAULT_VIEW } from '../logic/viewState';
import { isAuthenticated } from '../server/auth';
import {
  cachedDetail,
  cachedMetadata,
  getLot,
  loadDetail,
  loadMetadata,
  lotBrands,
  lotDescriptions,
  lotModels,
  lotQuantities,
} from '../server/catalog';
import { siteConditions } from '../server/conditions';
import { toast } from '../server/toast';
import { canWatch, toggleWatch, watchPending } from '../server/watch';
import type { LotDetail } from '../types';
import { BidPanel } from './BidPanel';
import { BrandModel } from './Brands';
import { EstimatedTotal } from './CostLine';
import { Dialog } from './Dialog';
import { Highlight } from './Highlight';
import { Icon } from './icons';
import { ItemTypeActions } from './ItemType';
import { ListingRow } from './ListingRow';
import { LotAttrs } from './LotAttrs';
import {
  BidHistory,
  Gallery,
  LotDialogShell,
  LotSection,
  LotTitle,
  useImageIndex,
  type LotPosition,
} from './LotDialog';
import { LocationText, StandingBadge, TimeLeft } from './LotInfo';
import { PastCloses } from './PastCloses';
import {
  addHideBrandModel,
  closed,
  filterFacets,
  filteredOnly,
  filteredRuleId,
  highlight,
  isBrandHidden,
  isLotHidden,
  modal,
  modalActions,
  openId,
  openLot,
  setView,
  storedView,
  toggleHide,
  toggleHideBrand,
  toggleHideItemType,
} from './state';
import { WatchButton } from './WatchButton';

interface Props {
  row: Row;
  onClose: () => void;
  group?: Row[] | undefined; // listings of the same item, best condition then cheapest total first
  onOpenLot?: (lot: Lot) => void; // a lot in the catalog
  onPrev?: (() => void) | undefined;
  onNext?: (() => void) | undefined;
  onAfterHideType?: ((type: string) => void) | undefined;
  onAfterHideBrandModel?: ((brand: string, model: string) => void) | undefined;
  position?: LotPosition | undefined;
}

/** Popup with full lot details, images, bid history and bidding. */
export function LotModal(props: Props) {
  return (
    <Dialog onClose={props.onClose} aria-labelledby="lot-title">
      <LotContent key={props.row.lot.id} {...props} />
    </Dialog>
  );
}

function LotContent({
  row,
  onClose,
  group,
  onOpenLot = openLot,
  onPrev,
  onNext,
  onAfterHideType,
  onAfterHideBrandModel,
  position,
}: Props) {
  const { lot } = row;
  const [detail, setDetail] = useState<LotDetail | null>(() => cachedDetail(lot.id) ?? null);
  const metadata = cachedMetadata(lot.id);
  const [error, setError] = useState<string | null>(null);
  const [metadataError, setMetadataError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [addAttrRequest, setAddAttrRequest] = useState(0);
  const conditions = siteConditions();
  const authed = isAuthenticated();

  useEffect(() => {
    let active = true;
    setError(null);
    setMetadataError(null);
    setRefreshing(true);
    setDetail(cachedDetail(lot.id) ?? null);
    loadMetadata(lot).catch(reason => {
      if (active) {
        setMetadataError(errorMessage(reason));
      }
    });
    // The cache shares this request with other callers; only detach this reader.
    loadDetail(lot).then(
      data => {
        if (!active) {
          return;
        }
        setDetail(data);
        setRefreshing(false);
      },
      e => {
        if (!active) {
          return;
        }
        setError(errorMessage(e));
        setRefreshing(false);
      },
    );
    return () => {
      active = false;
    };
  }, [lot.id, lot.version, lot.your_standing?.your_max_bid, lot.your_standing?.is_leading, authed]);

  const field = <Value,>(cache: ReadonlyMap<number, Value | null>, fallback: Nullable<Value>) =>
    (cache.has(lot.id) ? cache.get(lot.id) : fallback) ?? null;
  const {
    brand,
    model,
    quantity,
    description: rawDescription,
  } = metadata ?? {
    brand: field(lotBrands.value, lot.brand),
    model: field(lotModels.value, lot.model),
    quantity: field(lotQuantities.value, lot.quantity),
    description: field(lotDescriptions.value, lot.description),
  };
  const images = lot.images;
  const description = rawDescription ? cleanDescription(rawDescription) : '';
  const auction = detail && detail.version >= lot.version ? detail : null;
  const gallery = useImageIndex(images.length);

  const advanceOrClose = () => {
    if (onNext) {
      onNext();
    } else if (onPrev) {
      onPrev();
    } else {
      onClose();
    }
  };

  const hidden = isLotHidden(lot.id);

  const handleToggleHide = () => {
    const hiding = !hidden;
    batch(() => {
      toggleHide(lot);
      if (hiding) {
        advanceOrClose();
      }
    });
  };

  const handleToggleWatch = () => {
    if (!canWatch(lot) || watchPending(lot.id) || !getLot(lot.id)) {
      return;
    }
    const unwatching = lot.is_watchlisted;
    batch(() => {
      void toggleWatch(lot.id);
      const view = storedView.peek();
      if (
        !closed.peek() &&
        ((unwatching && (view.mine === 'watch' || view.mine === 'tracked')) ||
          (!unwatching && view.excludeWatchlisted))
      ) {
        advanceOrClose();
      }
    });
  };

  const handleHideItemType = (temporary = false) => {
    const type = lot.itemType;
    if (!type) {
      return;
    }
    batch(() => {
      const hidden = toggleHideItemType(type, null, temporary);
      if (hidden) {
        toast(
          'info',
          temporary ? `Excluded “${type}” from this view` : `Filtered item type “${type}”`,
        );
        if (onAfterHideType) {
          onAfterHideType(type);
        } else {
          advanceOrClose();
        }
      } else {
        toast('info', `Restored item type “${type}”`);
      }
    });
  };

  const handleHideBrand = (b: string) => {
    const clean = b.trim();
    if (!clean) {
      return;
    }
    batch(() => {
      const hiddenBrand = toggleHideBrand(clean);
      if (hiddenBrand) {
        toast('info', `Filtered brand “${clean}”`);
        advanceOrClose();
      } else {
        toast('info', `Restored brand “${clean}”`);
      }
    });
  };

  const handleHideBrandModel = () => {
    const cleanBrand = brand?.trim() || null;
    const cleanModel = model?.trim() || null;
    if (!cleanBrand || !cleanModel) {
      let missing = 'brand or model';
      if (cleanBrand) {
        missing = 'model';
      } else if (cleanModel) {
        missing = 'brand';
      }
      toast('bad', `Can’t filter brand + model: this lot has no ${missing}`);
      return;
    }
    batch(() => {
      const added = addHideBrandModel(cleanBrand, cleanModel);
      if (added) {
        toast('info', `Filtered ${cleanBrand} ${cleanModel}`);
        if (onAfterHideBrandModel) {
          onAfterHideBrandModel(cleanBrand, cleanModel);
        } else {
          advanceOrClose();
        }
      } else {
        toast('info', `Already filtered: ${cleanBrand} ${cleanModel}`);
      }
    });
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'w' && canWatch(lot)) {
      e.preventDefault();
      handleToggleWatch();
    } else if (e.key === 'h' && !e.shiftKey) {
      e.preventDefault();
      handleToggleHide();
    } else if ((e.key === 'H' || e.key === 'h') && e.shiftKey) {
      e.preventDefault();
      handleHideBrandModel();
    } else if (e.key === 'f' && !e.shiftKey) {
      e.preventDefault();
      modalActions.openFilters({ lot });
    } else if ((e.key === 'x' || (e.key === 'X' && e.shiftKey)) && lot.itemType) {
      e.preventDefault();
      handleHideItemType(e.shiftKey);
    } else if (e.key === 'b') {
      const box =
        e.currentTarget instanceof HTMLElement
          ? e.currentTarget.querySelector<HTMLInputElement>('input[data-bid-input]')
          : null;
      if (box) {
        e.preventDefault();
        box.focus();
        box.select();
      }
    } else if (e.key === 'e' && getLot(lot.id)) {
      e.preventDefault();
      modalActions.editLot(lot);
    } else if (e.key === 't' && getLot(lot.id)) {
      e.preventDefault();
      modalActions.editType(lot);
    } else if (e.key === 'c' && lot.itemType) {
      e.preventDefault();
      modalActions.addType(lot);
    } else if (e.key === 'a' && getLot(lot.id)) {
      e.preventDefault();
      setAddAttrRequest(n => n + 1);
    }
  };

  return (
    <LotDialogShell
      navLabel="Browse lots"
      heading={<LotTitle id="lot-title" title={lot.title} quantity={quantity} />}
      onClose={onClose}
      onPrev={onPrev}
      onNext={onNext}
      position={position}
      onStepImage={delta => {
        gallery.step(delta);
        return true;
      }}
      paused={() => Boolean(modal.peek())}
      ignoreRepeat
      siteHref={lotHref(lot.auction_period, lot.id)}
      onKey={onKey}
      barActions={
        <>
          <WatchButton lot={lot} onToggle={handleToggleWatch} />
          <button
            type="button"
            class="btn btn-text"
            title={hidden ? 'Unhide lot (h)' : 'Hide lot (h)'}
            aria-keyshortcuts="h"
            onClick={handleToggleHide}
          >
            <Icon name={hidden ? 'visibility' : 'visibilityOff'} /> {hidden ? 'Unhide' : 'Hide'}
          </button>
          <button
            type="button"
            class="btn btn-text"
            title="Create filter from this lot (f)"
            aria-keyshortcuts="f"
            onClick={() => modalActions.openFilters({ lot })}
          >
            <Icon name="filter" size={16} /> Filter…
          </button>
          {getLot(lot.id) && (
            <button
              type="button"
              class="btn btn-text"
              title="Edit brand, model & title (e)"
              aria-keyshortcuts="e"
              onClick={() => modalActions.editLot(lot)}
            >
              <Icon name="edit" size={16} /> Edit
            </button>
          )}
        </>
      }
    >
      <div class="modal-grid">
        <Gallery
          images={images}
          index={gallery.index}
          onIndex={gallery.setIndex}
          onStep={gallery.step}
          fallback={<span class="noimg">No image</span>}
        />

        <div class="modal-info">
          <BrandModel
            brand={brand}
            model={model}
            brandAction={b => {
              const filtered = isBrandHidden(b);
              return (
                <button
                  type="button"
                  class="icon-btn brand-filter-btn"
                  title={filtered ? `Remove brand filter: ${b}` : `Filter brand: ${b}`}
                  aria-label={filtered ? `Remove brand filter: ${b}` : `Filter brand: ${b}`}
                  aria-pressed={filtered}
                  onClick={() => handleHideBrand(b)}
                >
                  <Icon name={filtered ? 'visibility' : 'visibilityOff'} size={14} />
                </button>
              );
            }}
          />
          <div class="card-meta">
            <LocationText row={row} />
            <span title={conditions.get(lot.condition.value)?.description}>
              {lot.condition.display_name}
            </span>
            <span>
              <button
                type="button"
                class="btn-text category-only"
                title={`Show only ${row.category.label}`}
                onClick={() =>
                  batch(() => {
                    setView({
                      ...DEFAULT_VIEW,
                      sort: storedView.value.sort,
                      categories: categorySelection(row.category.value, filterFacets.value),
                    });
                    openId.value = null;
                    filteredOnly.value = false;
                    filteredRuleId.value = null;
                    highlight.value = null;
                  })
                }
              >
                {row.category.label}
              </button>
            </span>
            <span>Lot #{lot.lot_number}</span>
          </div>
          {getLot(lot.id) && <ItemTypeActions lot={lot} onHide={handleHideItemType} />}
          <section class="auction-summary" aria-label="Bidding">
            <div class="modal-price">
              <div>
                <div class="price big">{format.dollars(lot.current_price)}</div>
                <div class="muted small">Current bid · {format.plural(lot.bid_count, 'bid')}</div>
              </div>
              <EstimatedTotal
                price={lot.current_price}
                transferFee={row.transferFee}
                lotFee={row.lotFee}
              />
              <div>
                <div class="big">
                  <TimeLeft endsAt={endsAtMs(lot)} status={lot.status} />
                </div>
                <div class="muted small">{format.shortTime(endsAtMs(lot))}</div>
              </div>
            </div>
            <div class="row-gap">
              <StandingBadge lot={lot} />
              {lot.your_standing?.your_max_bid != null && (
                <span class="muted small">
                  Your max bid {format.dollars(lot.your_standing.your_max_bid)}
                </span>
              )}
              <span
                class="muted small"
                title={
                  lot.estimated_retail_price
                    ? retailBreakdown(lot.estimated_retail_price)
                    : undefined
                }
              >
                {lot.estimated_retail_price
                  ? `Retail ${format.money(retailWithTax(lot.estimated_retail_price))}`
                  : 'No retail estimate'}
                {row.retailPct != null && ` (${Math.round(row.retailPct * 100)}%)`}
              </span>
              <span class="muted small">Next min bid {format.dollars(lot.next_min_increment)}</span>
            </div>
            <BidPanel key={`${lot.id}:${lot.your_standing?.your_max_bid}`} row={row} />
          </section>
          {lot.pastCloses && <PastCloses lot={lot} pastPct={row.pastPct} />}
          {group && group.length > 1 && (
            <SameListings group={group} current={lot} onOpen={onOpenLot} />
          )}

          {error && <p class="error">Couldn’t refresh auction data: {error}</p>}
          {refreshing && metadata && <p class="muted">Refreshing auction data…</p>}
        </div>
        <div class="modal-details">
          <div class="details-heading">
            <h3>Item details</h3>
            <a
              class="btn btn-text"
              href={lotHref(lot.auction_period, lot.id)}
              target="_blank"
              rel="noopener"
              title="Open on Triangle Liquidators (o)"
              aria-keyshortcuts="o"
            >
              Triangle Liquidators <Icon name="open" size={16} />
            </a>
          </div>

          <LotAttrs
            lot={lot}
            description={description || lot.description}
            allowEdit={Boolean(getLot(lot.id))}
            openAddRequest={addAttrRequest}
            onSelect={key => {
              const cur = storedView.value.attrs;
              if (cur.includes(key)) {
                onClose();
              } else {
                batch(() => {
                  setView({ attrs: [...cur, key] });
                  openId.value = null;
                });
              }
            }}
          />
          {metadataError && <p class="error">Couldn’t load saved item details: {metadataError}</p>}
          {!metadata && !error && !metadataError && <p class="muted">Loading details…</p>}
          {description && (
            <div class="description">
              <Highlight text={description} description />
            </div>
          )}
        </div>
        {auction && <BidHistory bids={auction.bid_history} />}
      </div>
    </LotDialogShell>
  );
}

/**
 * List of the listings in this lot's group (titles shown where they differ); click one to switch to
 * it.
 */
function SameListings({
  group,
  current,
  onOpen,
}: {
  group: Row[];
  current: Lot;
  onOpen: (lot: Lot) => void;
}) {
  const mixed = group.map(r => r.lot.condition.display_name).toSet().size > 1;
  return (
    <LotSection title={`${format.num(group.length)} listings of this item`}>
      <ol class="dupes">
        {group.map(r => (
          <ListingRow
            key={r.lot.id}
            row={r}
            currentTitle={current.title}
            selected={r.lot.id === current.id}
            showCondition={mixed}
            onOpen={onOpen}
          />
        ))}
      </ol>
    </LotSection>
  );
}
