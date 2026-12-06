import { batch } from '@preact/signals';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';

import { attrKey, extractAttrs } from '../../shared/attrs';
import { CDN } from '../../shared/constants';
import { costBreakdown, maxBidForTotal, totalCost } from '../../shared/cost';
import * as format from '../../shared/format';
import { brandModelKey, lookupNote } from '../../shared/identity';
import { KEYS, lotHref } from '../../shared/keys';
import { endsAtMs, type LotMetadata } from '../../shared/lot';
import { bidBlocker, isLeading, maxBidError, minMaxBid, quickBidAmount } from '../logic/bid';
import {
  cleanDescription,
  openSimilarLots,
  pastConditionSummary,
  pastPrice,
} from '../logic/catalog';
import { errorMessage, parseNum } from '../logic/util';
import type { Row } from '../logic/view';
import { isAuthenticated } from '../server/auth';
import { bidPending } from '../server/bid';
import {
  cachedDetail,
  cachedMetadata,
  getLot,
  loadDetail,
  loadMetadata,
  lotBrands,
  lotModels,
  lotQuantities,
} from '../server/catalog';
import { siteConditions } from '../server/conditions';
import { clock, EVERY_30_SECONDS } from '../server/reactive';
import { getSetting } from '../server/settings';
import { addManualAttr, deleteManualAttr, fetchPastCloses } from '../server/source';
import { toast } from '../server/toast';
import { canWatch, toggleWatch } from '../server/watch';
import type { LotDetail, PastCloseDetail } from '../types';
import { LoginLink } from './Auth';
import { BrandModel } from './Brands';
import { Dialog } from './Dialog';
import { openHandler } from './dom';
import { Highlight } from './Highlight';
import { Icon } from './icons';
import { ItemTypeActions } from './ItemType';
import { ListingRow } from './ListingRow';
import { LocationText, StandingBadge, TimeLeft, WatchButton } from './LotCard';
import { CollapseRail } from './Sidebar/Collapsible';
import {
  modal,
  modalActions,
  openId,
  openLot,
  saveItemNote,
  setView,
  sidebarFacets,
  storedView,
  toggleHide,
  toggleHideItemType,
} from './state';

interface Props {
  row: Row;
  onClose: () => void;
  group?: Row[] | undefined; // listings of the same item, best condition then cheapest total first
  onOpenLot?: (lot: Lot) => void; // a lot in the catalog
  onPrev?: (() => void) | undefined;
  onNext?: (() => void) | undefined;
  onAfterHideType?: ((type: string) => void) | undefined;
  position?: { index: number; total: number } | undefined;
}

const focusContent = (element: HTMLDivElement | null) => element?.focus({ preventScroll: true });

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
  position,
}: Props) {
  const { lot } = row;
  const [detail, setDetail] = useState<LotDetail | null>(() => cachedDetail(lot.id) ?? null);
  const [metadata, setMetadata] = useState<LotMetadata | null>(
    () => cachedMetadata(lot.id) ?? null,
  );
  const [error, setError] = useState<string | null>(null);
  const [metadataError, setMetadataError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [imgIdx, setImgIdx] = useState(0);
  const conditions = siteConditions();
  const authed = isAuthenticated();

  useEffect(() => {
    let active = true;
    let refreshed = false;
    setError(null);
    setMetadataError(null);
    setRefreshing(true);
    setDetail(cachedDetail(lot.id) ?? null);
    loadMetadata(lot).then(
      saved => {
        if (active && !refreshed && saved) {
          setMetadata(saved);
        }
      },
      e => {
        if (active && !refreshed) {
          setMetadataError(errorMessage(e));
        }
      },
    );
    // The cache shares this request with other callers; only detach this reader.
    loadDetail(lot).then(
      data => {
        if (!active) {
          return;
        }
        refreshed = true;
        setDetail(data);
        setMetadata(cachedMetadata(lot.id) ?? null);
        setMetadataError(null);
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

  const pickField = <T,>(
    fromMeta: T | null | undefined,
    cache: ReadonlyMap<number, T | null>,
    fallback: Nullable<T>,
  ): T | null => {
    if (metadata !== null) {
      return fromMeta ?? null;
    }
    if (cache.has(lot.id)) {
      return cache.get(lot.id) ?? null;
    }
    return fallback ?? null;
  };
  const brand = pickField(metadata?.brand, lotBrands.value, lot.brand);
  const model = pickField(metadata?.model, lotModels.value, lot.model);
  const quantity = pickField(metadata?.quantity, lotQuantities.value, lot.quantity);
  const images = lot.images;
  const description = metadata?.description ? cleanDescription(metadata.description) : '';
  const auction = detail && detail.version >= lot.version ? detail : null;
  const img = images[Math.min(imgIdx, images.length - 1)];
  /** Move through the images by `delta`, wrapping around. */
  const step = (delta: number) =>
    setImgIdx(i => (i + delta + images.length) % Math.max(images.length, 1));

  const advanceOrClose = () => {
    if (onNext) {
      onNext();
    } else if (onPrev) {
      onPrev();
    } else {
      onClose();
    }
  };

  const handleToggleHide = () => {
    const hiding = !row.hidden;
    batch(() => {
      toggleHide(lot);
      if (hiding) {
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

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing || e.defaultPrevented || modal.peek()) {
      return;
    }
    if (
      e.target &&
      'closest' in e.target &&
      typeof e.target.closest === 'function' &&
      e.target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')
    ) {
      return;
    }
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (e.shiftKey) {
        step(-1);
      } else {
        onPrev?.();
      }
      return;
    }
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      if (e.shiftKey) {
        step(1);
      } else {
        onNext?.();
      }
      return;
    }
    if (e.repeat) {
      return;
    }
    if (e.key === 'j' && onNext) {
      e.preventDefault();
      onNext();
    } else if (e.key === 'k' && onPrev) {
      e.preventDefault();
      onPrev();
    } else if (e.key === 'w' && canWatch(lot)) {
      e.preventDefault();
      void toggleWatch(lot.id);
    } else if (e.key === 'h' || (e.key === 'H' && e.shiftKey)) {
      e.preventDefault();
      if (e.shiftKey && row.hidden) {
        advanceOrClose();
      } else {
        handleToggleHide();
      }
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
    } else if (e.key === 't' && getLot(lot.id)) {
      e.preventDefault();
      modalActions.editType(lot);
    } else if (e.key === 'o') {
      e.preventDefault();
      window.open(lotHref(lot.auction_period, lot.id), '_blank', 'noopener');
    }
  };
  let mainImage = <span class="noimg">No image</span>;
  if (img) {
    mainImage = <img src={`${CDN}/${img.image_large}`} alt="" />;
  }
  const hasNav = Boolean(onPrev || onNext || position);
  return (
    <div class="modal" tabIndex={-1} ref={focusContent} onKeyDown={onKeyDown}>
      <div class="modal-bar">
        {hasNav && (
          <div class="modal-nav" role="group" aria-label="Browse lots">
            <button
              type="button"
              class="icon-btn"
              aria-label="Previous lot"
              title="Previous lot (←)"
              disabled={!onPrev}
              onClick={onPrev}
            >
              <Icon name="chevronLeft" size={22} />
            </button>
            {position && (
              <span class="modal-pos muted small">
                {format.num(position.index + 1)} / {format.num(position.total)}
              </span>
            )}
            <button
              type="button"
              class="icon-btn"
              aria-label="Next lot"
              title="Next lot (→)"
              disabled={!onNext}
              onClick={onNext}
            >
              <Icon name="chevronRight" size={22} />
            </button>
          </div>
        )}
        <button type="button" class="icon-btn modal-close" aria-label="Close" onClick={onClose}>
          <Icon name="close" size={22} />
        </button>
      </div>
      <div class="modal-grid">
        <div class="gallery">
          <div class="gallery-main">
            {mainImage}
            {images.length > 1 && (
              <>
                <button
                  type="button"
                  class="icon-btn gal-prev"
                  aria-label="Previous image"
                  title="Previous image (Shift+←)"
                  onClick={() => step(-1)}
                >
                  <Icon name="chevronLeft" size={24} />
                </button>
                <button
                  type="button"
                  class="icon-btn gal-next"
                  aria-label="Next image"
                  title="Next image (Shift+→)"
                  onClick={() => step(1)}
                >
                  <Icon name="chevronRight" size={24} />
                </button>
              </>
            )}
          </div>
          {images.length > 1 && (
            <div class="thumbs">
              {images.map((im, i) => (
                <button
                  type="button"
                  class={i === imgIdx ? 'on' : ''}
                  aria-label={`Image ${i + 1}`}
                  onClick={() => setImgIdx(i)}
                >
                  <img src={`${CDN}/${im.image_thumb}`} alt="" loading="lazy" />
                </button>
              ))}
            </div>
          )}
        </div>

        <div class="modal-info">
          <h2 id="lot-title">{lot.title}</h2>
          <BrandModel brand={brand} model={model} />
          <div class="card-meta">
            <LocationText row={row} />
            <span title={conditions.get(lot.condition.value)?.description}>
              {lot.condition.display_name}
            </span>
            <span>{row.category.label}</span>
            <span>Lot #{lot.lot_number}</span>
            {quantity != null && <span>Qty {format.num(quantity)}</span>}
          </div>
          {getLot(lot.id) && (
            <ItemTypeActions lot={lot} allowRegenerate onHide={handleHideItemType} />
          )}
          <LotAttrs
            lot={lot}
            description={description || lot.description}
            allowEdit={Boolean(getLot(lot.id))}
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
          <div class="modal-price">
            <div>
              <div class="price big">{format.dollars(lot.current_price)}</div>
              <div class="muted small">Current bid · {format.plural(lot.bid_count, 'bid')}</div>
            </div>
            <div>
              <div class="total big" title={costBreakdown(lot.current_price, row.transferFee)}>
                ≈ {format.money(row.total)}
              </div>
              <div class="muted small">Estimated total</div>
            </div>
            <div>
              <div class="big">
                <TimeLeft endsAt={endsAtMs(lot)} />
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
            <span class="muted small">
              Retail {format.dollars(lot.estimated_retail_price)}
              {row.retailPct != null && ` (${Math.round(row.retailPct * 100)}%)`}
            </span>
            <span class="muted small">Next min bid {format.dollars(lot.next_min_increment)}</span>
          </div>
          <BidPanel key={`${lot.id}:${lot.your_standing?.your_max_bid}`} row={row} />
          <ItemNotePanel
            key={`${lot.id}:${brand ?? ''}:${model ?? ''}`}
            lot={lot}
            brand={brand}
            model={model}
          />
          <div class="row-gap">
            <a
              class="btn btn-text"
              href={lotHref(lot.auction_period, lot.id)}
              target="_blank"
              rel="noopener"
              title="Open on Triangle Liquidators (o)"
              aria-keyshortcuts="o"
            >
              Open on Triangle Liquidators <Icon name="open" size={16} />
            </a>
            <WatchButton lot={lot} />
            <button
              type="button"
              class="btn btn-text"
              title={row.hidden ? 'Unhide lot (h)' : 'Hide lot (h)'}
              aria-keyshortcuts="h"
              onClick={handleToggleHide}
            >
              <Icon name={row.hidden ? 'visibility' : 'visibilityOff'} />{' '}
              {row.hidden ? 'Unhide' : 'Hide'}
            </button>
          </div>

          {group && group.length > 1 && (
            <SameListings group={group} current={lot} onOpen={onOpenLot} />
          )}

          {metadataError && <p class="error">Couldn’t load saved item details: {metadataError}</p>}
          {error && <p class="error">Couldn’t refresh auction data: {error}</p>}
          {!metadata && !error && !metadataError && <p class="muted">Loading details…</p>}
          {refreshing && metadata && <p class="muted">Refreshing auction data…</p>}
          {description && (
            <div class="description">
              <Highlight text={description} description />
            </div>
          )}
          {lot.pastCloses && <PastCloses lot={lot} />}
          {auction && (
            <>
              {auction.bid_history.length > 0 && (
                <div>
                  <h3>Bid history</h3>
                  <ol class="bids">
                    {auction.bid_history.map(b => (
                      <li class={b.is_you ? 'you' : ''}>
                        <span>{b.is_you ? 'You' : b.bidder_label}</span>
                        <span>{format.dollars(b.amount)}</span>
                      </li>
                    ))}
                  </ol>
                </div>
              )}
              {auction.similar.length > 0 && (
                <Similar lots={auction.similar} current={lot} onOpen={onOpenLot} />
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** All attributes extracted from the lot title and description, regardless of dropdown facets. */
export function LotAttrs({
  lot,
  description,
  onSelect,
  allowEdit = false,
}: {
  lot: Lot;
  description?: Nullable<string>;
  onSelect: (key: string) => void;
  allowEdit?: boolean;
}) {
  const desc = description ?? lot.description;
  const entries = Object.entries(extractAttrs(lot, desc));
  const manualKeys = new Set<string>();
  if (lot.manualAttrs) {
    for (const [name, values] of Object.entries(lot.manualAttrs)) {
      for (const val of values) {
        manualKeys.add(attrKey(name, val));
      }
    }
  }
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const [adding, setAdding] = useState(false);
  const [attrName, setAttrName] = useState('');
  const [attrValue, setAttrValue] = useState('');
  const [saving, setSaving] = useState(false);
  const listRef = useRef<HTMLDListElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  useLayoutEffect(() => {
    setExpanded(false);
    setAdding(false);
    setAttrName('');
    setAttrValue('');
  }, [lot.id]);

  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el || expanded) {
      return;
    }
    const check = () => setOverflows(el.scrollHeight > el.clientHeight + 2);
    check();
    if (typeof ResizeObserver === 'undefined') {
      return;
    }
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [lot.id, desc, entries.length, expanded]);

  if (!entries.length && !allowEdit) {
    return null;
  }

  const clamped = !expanded;
  const onFocusIn = (e: FocusEvent) => {
    const el = listRef.current;
    if (!el || !clamped || !overflows || !(e.target instanceof HTMLElement)) {
      return;
    }
    if (e.target.getBoundingClientRect().bottom > el.getBoundingClientRect().bottom) {
      setExpanded(true);
    }
  };

  const submit = async () => {
    const name = attrName.trim();
    const value = attrValue.trim();
    if (saving || !name || !value) {
      return;
    }
    setSaving(true);
    try {
      await addManualAttr(lot.id, name, value);
      setAttrName('');
      setAttrValue('');
      nameRef.current?.focus();
    } catch (err) {
      toast('bad', `Couldn’t add attribute: ${errorMessage(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const remove = async (name: string, val: string) => {
    if (saving) {
      return;
    }
    setSaving(true);
    try {
      await deleteManualAttr(lot.id, name, val);
    } catch (err) {
      toast('bad', `Couldn’t remove attribute: ${errorMessage(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const attrSuggestions = allowEdit ? sidebarFacets.value.attrs.map(g => g.label) : [];

  return (
    <div class="lot-attrs-wrap">
      {entries.length > 0 && (
        <dl
          ref={listRef}
          class={`lot-attrs${clamped ? ' clamped' : ''}${clamped && overflows ? ' overflows' : ''}`}
          aria-label="Attributes"
          onFocusIn={onFocusIn}
        >
          {entries.map(([name, values]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>
                {values.map((val, i) => {
                  const key = attrKey(name, val);
                  const isManual = allowEdit && manualKeys.has(key);
                  return (
                    <>
                      {i > 0 && ', '}
                      <button
                        type="button"
                        class="lot-attr-val"
                        title={`Filter by ${name}: ${val}`}
                        onClick={() => onSelect(key)}
                      >
                        {val}
                      </button>
                      {isManual && (
                        <button
                          type="button"
                          class="lot-attr-del"
                          title={`Remove ${name}: ${val}`}
                          aria-label={`Remove ${name}: ${val}`}
                          disabled={saving}
                          onClick={() => void remove(name, val)}
                        >
                          <Icon name="close" size={12} />
                        </button>
                      )}
                    </>
                  );
                })}
              </dd>
            </div>
          ))}
        </dl>
      )}
      <div class="lot-attrs-actions">
        {(overflows || expanded) && (
          <button
            type="button"
            class="btn-text lot-attrs-toggle"
            aria-expanded={expanded}
            onClick={() => setExpanded(e => !e)}
          >
            {expanded ? 'Show less' : 'Show more'}
          </button>
        )}
        {allowEdit && !adding && (
          <button type="button" class="btn-text lot-attrs-add" onClick={() => setAdding(true)}>
            + Add attribute
          </button>
        )}
      </div>
      {allowEdit && adding && (
        <form
          class="lot-attr-form"
          onSubmit={e => {
            e.preventDefault();
            void submit();
          }}
          onKeyDown={e => {
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              setAdding(false);
            }
          }}
        >
          <input
            ref={nameRef}
            type="text"
            placeholder="Attribute"
            aria-label="Attribute name"
            maxLength={65}
            list="lot-attr-names"
            value={attrName}
            disabled={saving}
            autoFocus
            onInput={e => setAttrName(e.currentTarget.value)}
          />
          <datalist id="lot-attr-names">
            {attrSuggestions.map(label => (
              <option key={label} value={label} />
            ))}
          </datalist>
          <input
            type="text"
            placeholder="Value"
            aria-label="Attribute value"
            maxLength={100}
            value={attrValue}
            disabled={saving}
            onInput={e => setAttrValue(e.currentTarget.value)}
          />
          <button
            type="submit"
            class="btn"
            disabled={saving || !attrName.trim() || !attrValue.trim()}
          >
            Add
          </button>
          <button type="button" class="btn-text" disabled={saving} onClick={() => setAdding(false)}>
            Done
          </button>
        </form>
      )}
    </div>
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
    <div>
      <h3>{format.num(group.length)} listings of this item</h3>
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
    </div>
  );
}

/**
 * The site's "Similar Auctions" for this lot that are still open, with the catalog's copy where it
 * has one (fresher price). A lot in the catalog opens here; any other opens on the site.
 */
function Similar({
  lots,
  current,
  onOpen,
}: {
  lots: Lot[];
  current: Lot;
  onOpen: (lot: Lot) => void;
}) {
  const now = clock(EVERY_30_SECONDS);
  const open = openSimilarLots(lots, current.id, getLot, now);
  if (!open.length) {
    return null;
  }
  return (
    <div>
      <h3>Similar auctions</h3>
      <ol class="similar">
        {open.map(l => {
          const img = l.images[0];
          const inCatalog = getLot(l.id) != null;
          let thumb = <span class="noimg" />;
          if (img) {
            thumb = <img src={`${CDN}/${img.image_thumb}`} alt="" loading="lazy" />;
          }
          return (
            <li>
              <a
                href={lotHref(l.auction_period, l.id)}
                target="_blank"
                rel="noopener"
                title={l.title}
                onClick={inCatalog ? openHandler(() => onOpen(getLot(l.id)!)) : undefined}
              >
                <span class="similar-img">{thumb}</span>
                <span class="similar-title">{l.title}</span>
                <span class="similar-meta">
                  <span class="price">{format.dollars(l.current_price)}</span>
                  <TimeLeft endsAt={endsAtMs(l)} />
                </span>
              </a>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** What earlier matching items closed at, refreshed when the matched listings change. */
function PastCloses({ lot }: { lot: Lot }) {
  const [open, setOpen] = useState(false);
  const [closes, setCloses] = useState<PastCloseDetail[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const matchedIds = lot.pastCloses?.recent.map(close => close.id).join(',');
  useEffect(() => {
    setCloses(null);
    setError(null);
  }, [lot.id, lot.pastCloses?.n, matchedIds]);
  useEffect(() => {
    if (!open || closes || error) {
      return;
    }
    let live = true;
    fetchPastCloses(lot.id).then(
      c => live && setCloses(c),
      e => live && setError(errorMessage(e)),
    );
    return () => void (live = false);
  }, [open, closes, error, lot.id, lot.pastCloses?.n, matchedIds]);
  const p = pastPrice(lot);
  const condSummary = closes ? pastConditionSummary(closes) : [];
  const range =
    p && p.count > 1 && p.min !== p.max
      ? ` (${format.dollars(p.min)}–${format.dollars(p.max)})`
      : '';
  return (
    <div>
      <h3>
        <button
          type="button"
          class="collapse-head"
          aria-expanded={open}
          onClick={() => setOpen(o => !o)}
        >
          <span>
            Closed before ({format.num(lot.pastCloses!.n)})
            {p && (
              <span class="muted small">
                {' '}
                · usually {format.dollars(p.median)}
                {range}
                {p.sameCondition ? ` · ${lot.condition.display_name}` : ''}
              </span>
            )}
          </span>
          <Icon name="expandMore" size={18} />
        </button>
      </h3>
      {open && (
        <CollapseRail label="past closes" onCollapse={() => setOpen(false)}>
          {error && <p class="error">Couldn’t load past closes: {error}</p>}
          {!closes && !error && <p class="muted small">Loading…</p>}
          {condSummary.length > 1 && (
            <p class="past-summary muted small">
              {condSummary
                .map(s => `${s.condition}: ${format.dollars(s.median)} (${s.count})`)
                .join(' · ')}
            </p>
          )}
          {closes && (
            <ol class="past">
              {closes.map(c => {
                let priceTitle: string | undefined;
                if (!c.final) {
                  priceTitle =
                    'The last price seen before it closed; the site no longer has the lot';
                }
                return (
                  <li>
                    <span class="price" title={priceTitle}>
                      {c.sold ? format.dollars(c.price) : 'No sale'}
                      {!c.final && '*'}
                      {c.sold && (
                        <span class="muted small past-total">
                          {' '}
                          ≈ {format.money(totalCost(c.price))}
                        </span>
                      )}
                    </span>
                    <span class="past-what muted small">
                      {c.title !== lot.title && (
                        <a
                          class="dupe-title"
                          href={lotHref(c.auctionPeriod, c.id)}
                          target="_blank"
                          rel="noopener"
                        >
                          {c.title}
                        </a>
                      )}
                      {c.condition ?? 'Unknown'} · {c.location ?? 'Unknown'} ·{' '}
                      {format.plural(c.bidCount, 'bid')}
                    </span>
                    <a
                      class="muted small"
                      href={lotHref(c.auctionPeriod, c.id)}
                      target="_blank"
                      rel="noopener"
                      title="Open on Triangle Liquidators"
                    >
                      {format.shortDate(c.endsAt)}
                    </a>
                  </li>
                );
              })}
            </ol>
          )}
        </CollapseRail>
      )}
    </div>
  );
}

/** Personal note & target max bid panel, keyed by brand+model (survives relistings) or lot id. */
function ItemNotePanel({
  lot,
  brand,
  model,
}: {
  lot: Lot;
  brand: string | null;
  model: string | null;
}) {
  const notes = getSetting(KEYS.itemNotes);
  const saved = lookupNote(notes, { id: lot.id, brand, model });
  const [note, setNote] = useState(saved?.value.note ?? '');
  const [target, setTarget] = useState(
    saved?.value.targetMaxBid != null ? String(saved.value.targetMaxBid) : '',
  );
  const [open, setOpen] = useState(Boolean(saved));
  const shared = Boolean(brandModelKey({ brand, model }));
  const parsedTarget = parseNum(target);
  const cleanTarget = parsedTarget != null && parsedTarget > 0 ? Math.trunc(parsedTarget) : null;
  const dirty =
    note.trim() !== (saved?.value.note ?? '') ||
    cleanTarget !== (saved?.value.targetMaxBid ?? null);

  const commit = () => {
    saveItemNote({ id: lot.id, brand, model }, note, cleanTarget);
    toast('good', note.trim() || cleanTarget != null ? 'Note saved' : 'Note cleared');
  };

  if (!open) {
    return (
      <div class="item-note-collapsed">
        <button type="button" class="btn-text" onClick={() => setOpen(true)}>
          <Icon name="edit" size={14} /> Add note / target max bid
        </button>
      </div>
    );
  }

  const targetBid = saved?.value.targetMaxBid ?? cleanTarget;
  const under = targetBid != null && lot.current_price <= targetBid;
  return (
    <form
      class="item-note-panel"
      onSubmit={e => {
        e.preventDefault();
        commit();
      }}
    >
      <div class="item-note-head">
        <span class="small muted">
          Personal note {shared ? '(shared by brand + model)' : '(this lot)'}
        </span>
        {targetBid != null && (
          <span class={`small note-target ${under ? 'under' : 'over'}`}>
            {under
              ? `Under ${format.dollars(targetBid)} target`
              : `Over ${format.dollars(targetBid)} target`}
          </span>
        )}
      </div>
      <div class="item-note-inputs">
        <label class="bid-calc-field small">
          <span class="muted">Target max $</span>
          <input
            type="text"
            inputMode="numeric"
            aria-label="Target max bid"
            placeholder="e.g. 25"
            value={target}
            onInput={e => setTarget(e.currentTarget.value)}
          />
        </label>
        <input
          type="text"
          class="item-note-text"
          aria-label="Personal note"
          placeholder="e.g. $89 on Amazon, missing battery…"
          value={note}
          onInput={e => setNote(e.currentTarget.value)}
        />
        <button type="submit" class="btn btn-small" disabled={!dirty}>
          Save
        </button>
        {saved && (
          <button
            type="button"
            class="btn-text small"
            onClick={() => {
              setNote('');
              setTarget('');
              saveItemNote({ id: lot.id, brand, model }, '', null);
              setOpen(false);
            }}
          >
            Clear
          </button>
        )}
      </div>
    </form>
  );
}

/** Bid controls in the popup: next-increment bid and a custom max bid. */
function BidPanel({ row }: { row: Row }) {
  const { lot } = row;
  const now = clock();
  const pending = bidPending(lot.id);
  const authed = isAuthenticated();
  const [value, setValue] = useState('');
  const [targetTotal, setTargetTotal] = useState('');

  const blocker = bidBlocker(row, authed, now);
  if (blocker) {
    if (!authed) {
      return (
        <div class="bid-panel">
          <span class="muted">
            <LoginLink>Log in</LoginLink> to bid here.
          </span>
        </div>
      );
    }
    return (
      <div class="bid-panel">
        <span class="btn" aria-disabled="true">
          {blocker}
        </span>
      </div>
    );
  }

  const leading = isLeading(lot);
  const min = minMaxBid(lot);
  const quick = quickBidAmount(lot);
  const n = parseNum(value);
  const error = maxBidError(value, n, min);
  const targetNum = parseNum(targetTotal);
  const calcBid =
    targetNum != null && targetNum > 0 ? maxBidForTotal(targetNum, row.transferFee) : null;

  let hint = 'A max bid bids for you automatically, only as much as needed to keep you winning.';
  if (pending) {
    hint = 'Placing bid…';
  } else if (error) {
    hint = error;
  } else if (leading) {
    hint = `You’re winning. Raise your max to ${format.dollars(min)} or more.`;
  }

  const submit = (e: Event) => {
    e.preventDefault();
    if (n != null && !error && !pending) {
      modalActions.startBid({ lotId: lot.id, amount: n, type: 'max_bid' });
    }
  };

  return (
    <form class="bid-panel" onSubmit={submit} noValidate>
      <div class="bid-row">
        <label class={`bid-input ${error ? 'has-error' : ''}`}>
          <span aria-hidden="true">$</span>
          <input
            type="text"
            inputMode="numeric"
            data-bid-input="1"
            aria-label="Max bid amount"
            placeholder={`${min} or more`}
            value={value}
            onInput={e => setValue(e.currentTarget.value)}
          />
        </label>
        <button
          type="submit"
          class="btn"
          aria-disabled={n == null || error || pending ? 'true' : undefined}
        >
          {leading ? 'Raise max bid' : 'Set max bid'}
        </button>
        {!leading && (
          <button
            type="button"
            class="btn btn-outline"
            disabled={pending}
            onClick={() =>
              modalActions.startBid({ lotId: lot.id, amount: quick, type: 'next_increment' })
            }
            title="Bid the next increment now"
          >
            Bid {format.dollars(quick)}
          </button>
        )}
      </div>
      <div class="bid-calc small muted">
        <label class="bid-calc-field">
          <span>Target total $</span>
          <input
            type="text"
            inputMode="decimal"
            aria-label="Target out-the-door total"
            placeholder="e.g. 50"
            value={targetTotal}
            onInput={e => setTargetTotal(e.currentTarget.value)}
          />
        </label>
        {calcBid != null && calcBid >= min && (
          <span>
            → max bid <b>{format.dollars(calcBid)}</b> (≈{' '}
            {format.money(totalCost(calcBid, row.transferFee))}){' '}
            <button type="button" class="btn-text" onClick={() => setValue(String(calcBid))}>
              Use {format.dollars(calcBid)}
            </button>
          </span>
        )}
        {calcBid != null && calcBid < min && (
          <span>
            → max bid {calcBid > 0 ? format.dollars(calcBid) : '$0'} (below min{' '}
            {format.dollars(min)})
          </span>
        )}
      </div>
      <div class={`small ${error ? 'error' : 'muted'}`}>{hint}</div>
    </form>
  );
}
