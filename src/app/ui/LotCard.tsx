import { memo } from 'preact/compat';
import { useCallback, useState } from 'preact/hooks';

import { CDN } from '../../shared/constants';
import { retailBreakdown, retailWithTax } from '../../shared/cost';
import * as format from '../../shared/format';
import { lotHref } from '../../shared/keys';
import { endsAtMs } from '../../shared/lot';
import { bidBlocker, hasBidOn, isLeading, overRetail, quickBidAmount } from '../logic/bid';
import { categorySelection } from '../logic/categories';
import { CATEGORY_PATH_SEP, fitCategoryLabel } from '../logic/categoryTree';
import type { Row } from '../logic/rows';
import { isAuthenticated } from '../server/auth';
import { bidPending } from '../server/bid';
import { cachedMetadata, lotBrands, lotModels, lotQuantities, lots } from '../server/catalog';
import { siteConditions } from '../server/conditions';
import { canWatch, toggleWatch, watchPending } from '../server/watch';
import { LoginLink } from './Auth';
import { CardBrandModel } from './Brands';
import { CostLine } from './CostLine';
import { openHandler } from './dom';
import { Highlight } from './Highlight';
import { Icon } from './icons';
import { ItemTypeActions } from './ItemType';
import { LocationText, StandingBadge, TimeLeft } from './LotInfo';
import { CardReviewBadge } from './ReviewScore';
import {
  filteredOnly,
  filterFacets,
  hideBrandModel,
  isLotHidden,
  modalActions,
  openLot,
  setView,
  storedView,
  toggleHide,
} from './state';
import { observeLot } from './viewport';

/** Watchlist toggle on the card image; hidden once you've bid, like the site. */
export function WatchStar({ lot }: { lot: Lot }) {
  const pending = watchPending(lot.id);
  if (hasBidOn(lot)) {
    return null;
  }
  if (!canWatch(lot)) {
    if (!lot.is_watchlisted) {
      return null;
    }
    return (
      <span class="pill pill-watch" title="On your watchlist">
        <Icon name="star" size={13} />
      </span>
    );
  }
  const label = lot.is_watchlisted ? 'Remove from watchlist' : 'Add to watchlist';
  return (
    <button
      type="button"
      class={`pill pill-watch watch-btn ${lot.is_watchlisted ? 'on' : ''}`}
      title={label}
      aria-label={label}
      aria-pressed={lot.is_watchlisted}
      disabled={pending}
      onClick={() => void toggleWatch(lot.id)}
    >
      <Icon name={lot.is_watchlisted ? 'star' : 'starBorder'} size={13} />
    </button>
  );
}

/** Semantic tone for a lot's condition pill. */
export function conditionTone(displayName: string): 'new' | 'likenew' | 'used' | 'asis' | 'other' {
  switch (displayName.trim().toLowerCase()) {
    case 'new':
      return 'new';
    case 'like new':
      return 'likenew';
    case 'used':
      return 'used';
    case 'as-is':
      return 'asis';
    default:
      return 'other';
  }
}

/** Semantic tone for total cost as a fraction of retail price. */
export function dealTone(retailPct: number | null): 'great' | 'ok' | 'high' | null {
  if (retailPct == null) {
    return null;
  }
  if (retailPct <= 0.3) {
    return 'great';
  }
  if (retailPct <= 0.55) {
    return 'ok';
  }
  return 'high';
}

export function addConditionFilter(value: number) {
  const { conditions } = storedView.peek();
  if (!conditions.includes(value)) {
    setView({ conditions: [...conditions, value] });
  }
}

/**
 * Elides leading levels of a nested category path ("A › B › C" -> "… › B › C") when showing them
 * would cause the card's category button to wrap onto multiple lines.
 */
function useElidedCategory(label: string) {
  const [shown, setShown] = useState({ forLabel: label, text: label });
  const multi = label.includes(CATEGORY_PATH_SEP);

  const ref = useCallback(
    (btn: HTMLButtonElement | null) => {
      if (!multi || !btn) {
        return;
      }
      const container = btn.closest('.card-chips') ?? btn.parentElement;
      if (!container) {
        return;
      }
      const update = () => {
        const maxWidth = container.getBoundingClientRect().width;
        if (maxWidth <= 0) {
          return;
        }
        const textNode = btn.firstChild;
        if (!textNode || textNode.nodeType !== 3) {
          return;
        }
        const range = btn.ownerDocument.createRange();
        const prevWhiteSpace = btn.style.whiteSpace;
        btn.style.whiteSpace = 'nowrap';
        const next = fitCategoryLabel(label, maxWidth, candidate => {
          textNode.nodeValue = candidate;
          range.selectNodeContents(textNode);
          return range.getBoundingClientRect().width;
        });
        btn.style.whiteSpace = prevWhiteSpace;
        textNode.nodeValue = next;
        setShown(prev =>
          prev.forLabel === label && prev.text === next ? prev : { forLabel: label, text: next },
        );
      };
      update();
      if (typeof ResizeObserver === 'undefined') {
        return;
      }
      const ro = new ResizeObserver(update);
      ro.observe(container);
      return () => ro.disconnect();
    },
    [label, multi],
  );

  const text = multi && shown.forLabel === label ? shown.text : label;
  return { ref, text };
}

interface Props {
  row: Row;
  isNew?: boolean;
  deferred?: boolean;
  closed?: boolean | undefined;
  fading?: boolean | undefined;
}

/** One lot in the grid: quiet photo stage, identity block, and deal-first action footer. */
export const LotCard = memo(function LotCard({ row, isNew, deferred, closed, fading }: Props) {
  const { lot, matched, category } = row;
  const hidden = isLotHidden(lot.id);
  const [imgIdx, setImgIdx] = useState(0);
  const [placeholder, setPlaceholder] = useState<number | null>(deferred ? 0 : null);
  const categoryDisplay = useElidedCategory(category.label);
  const observe = useCallback(
    (element: HTMLElement | null) =>
      observeLot(element, entry => {
        if (entry.isIntersecting) {
          setPlaceholder(null);
        } else if (!entry.target.matches(':focus-within')) {
          setPlaceholder(previous => previous ?? entry.boundingClientRect.height);
        }
      }),
    [],
  );
  if (placeholder != null) {
    const placeholderClasses = ['card', closed ? 'closed' : '', fading ? 'fading' : '']
      .filter(Boolean)
      .join(' ');
    return (
      <article
        class={placeholderClasses}
        aria-hidden="true"
        data-lot={lot.id}
        ref={observe}
        style={{ height: placeholder || '440px' }}
      />
    );
  }
  const href = lotHref(lot.auction_period, lot.id);
  const dim = !filteredOnly.value && Boolean(matched);
  const winning = isLeading(lot);
  const cardClasses = [
    'card',
    dim ? 'dim' : '',
    winning ? 'is-winning' : '',
    closed ? 'closed' : '',
    fading ? 'fading' : '',
  ]
    .filter(Boolean)
    .join(' ');
  const images = lot.images;
  const idx = images.length ? ((imgIdx % images.length) + images.length) % images.length : 0;
  const img = images[idx];
  const stepImg = (delta: number) =>
    setImgIdx(i => (i + delta + images.length) % Math.max(images.length, 1));
  const open = !closed || lots.peek().has(lot.id) ? openHandler(() => openLot(lot)) : undefined;
  const conditions = siteConditions();
  const title = format.lotTitle(lot.title);
  const pct = row.retailPct != null ? Math.round(row.retailPct * 100) : null;
  const tone = dealTone(row.retailPct);
  const condTone = conditionTone(lot.condition.display_name);
  let media = <span class="noimg">No image</span>;
  if (img) {
    media = <img src={`${CDN}/${img.image_card}`} alt="" loading="lazy" decoding="async" />;
  }
  return (
    <article class={cardClasses} data-lot={lot.id} ref={observe}>
      <div class="card-media">
        <a href={href} onClick={open} tabIndex={-1} aria-hidden="true">
          {media}
        </a>
        {images.length > 1 && (
          <>
            <button
              type="button"
              class="icon-btn card-img-prev"
              aria-label="Previous image"
              title="Previous image"
              onClick={() => stepImg(-1)}
            >
              <Icon name="chevronLeft" size={20} />
            </button>
            <button
              type="button"
              class="icon-btn card-img-next"
              aria-label="Next image"
              title="Next image"
              onClick={() => stepImg(1)}
            >
              <Icon name="chevronRight" size={20} />
            </button>
            <span class="card-img-count" aria-hidden="true">
              {idx + 1} / {images.length}
            </span>
          </>
        )}
        <div class="media-tl">
          <button
            type="button"
            class="icon-btn hide-btn"
            title={`${hidden ? 'Unhide this lot' : 'Hide this lot'} (Alt/Option+click to filter brand + model, or exact title)`}
            aria-label={hidden ? 'Unhide this lot' : 'Hide this lot'}
            onClick={(e?: MouseEvent) => {
              if (!e?.altKey) {
                toggleHide(lot);
                return;
              }
              const meta = cachedMetadata(lot.id);
              const brand = meta
                ? meta.brand
                : ((lotBrands.peek().has(lot.id) ? lotBrands.peek().get(lot.id) : lot.brand) ??
                  null);
              const model = meta
                ? meta.model
                : ((lotModels.peek().has(lot.id) ? lotModels.peek().get(lot.id) : lot.model) ??
                  null);
              hideBrandModel(brand, model, lot.title, e.currentTarget);
            }}
          >
            <Icon name={hidden ? 'visibility' : 'visibilityOff'} size={15} />
          </button>
          <StandingBadge lot={lot} />
          {isNew && <span class="pill pill-new">New</span>}
        </div>
        <div class="media-tr">
          <WatchStar lot={lot} />
        </div>
        {matched && (
          <span class="media-badge" title={`Filtered: ${matched}`}>
            Filtered: {matched}
          </span>
        )}
      </div>

      <div class="card-body">
        <CardBrandModel id={lot.id} title={lot.title} />
        <a class="card-title" href={href} title={title} onClick={open}>
          <Highlight text={title} />
        </a>
        <div class="card-chips">
          <span class="card-category">
            <button
              ref={categoryDisplay.ref}
              type="button"
              class="btn-text category-only"
              title={`Show only ${category.label}`}
              aria-label={`Show only ${category.label}`}
              onClick={() =>
                setView({ categories: categorySelection(category.value, filterFacets.value) })
              }
            >
              {categoryDisplay.text}
            </button>
          </span>
          <ItemTypeActions lot={lot} popover />
        </div>
        <CardReviewBadge id={lot.id} />
      </div>

      <div class="card-summary">
        <div class="card-price">
          <div class="card-amounts">
            <span class="price" title="Current bid">
              {format.dollars(lot.current_price)}
            </span>
            <CostLine
              class="card-total"
              price={lot.current_price}
              transferFee={row.transferFee}
              lotFee={row.lotFee}
              suffix=" total"
            />
          </div>
          {pct != null && tone && (
            <span
              class={`pct-pill pct-${tone}`}
              title="Estimated total as a share of retail with tax"
            >
              {pct}%
            </span>
          )}
        </div>

        <div class="card-deal-meter">
          {lot.estimated_retail_price > 0 ? (
            <>
              {pct != null && tone && (
                <span class="meter-track" aria-hidden="true">
                  <span
                    class={`meter-fill meter-${tone}`}
                    style={{ width: `${Math.min(100, Math.max(4, pct))}%` }}
                  />
                </span>
              )}
              <span class="card-retail" title={retailBreakdown(lot.estimated_retail_price)}>
                {format.money(retailWithTax(lot.estimated_retail_price))} retail
              </span>
            </>
          ) : (
            <span class="muted">No retail estimate</span>
          )}
        </div>

        <div class="card-sub">
          <button
            type="button"
            class={`card-condition cond-${condTone}`}
            title={[
              conditions.get(lot.condition.value)?.description,
              `Filter by condition: ${lot.condition.display_name}`,
            ]
              .filter(Boolean)
              .join('\n')}
            onClick={() => addConditionFilter(lot.condition.value)}
          >
            {lot.condition.display_name}
          </button>
          <InlineQuantity lot={lot} />
          <span class="card-location">
            <LocationText row={row} />
          </span>
          <TimeLeft endsAt={endsAtMs(lot)} status={lot.status} />
          {lot.bid_count === 0 ? (
            <span class="zero-bids">No bids</span>
          ) : (
            <span>{format.plural(lot.bid_count, 'bid')}</span>
          )}
        </div>

        <div class="card-cta">
          <CardBidButton row={row} full />
        </div>
      </div>
    </article>
  );
});

/** Inline multi-unit quantity badge shown alongside condition; hidden for qty <= 1. */
export function InlineQuantity({ lot }: { lot: Lot }) {
  const qty = lotQuantities.value.has(lot.id) ? lotQuantities.value.get(lot.id) : lot.quantity;
  if (qty == null || qty <= 1) {
    return null;
  }
  return (
    <span class="qty-inline" title={`Quantity: ${format.num(qty)}`}>
      Qty {format.num(qty)}
    </span>
  );
}

/** The card's bid button: next-increment bid, raise max, or a disabled/login state. */
export function CardBidButton({ row, full = false }: { row: Row; full?: boolean }) {
  const { lot } = row;
  const pending = bidPending(lot.id);
  const authed = isAuthenticated();
  const blocker = bidBlocker(row, authed);
  const fullClass = full ? ' btn-full' : '';
  if (blocker && !authed && !row.matched) {
    return (
      <LoginLink
        class={`btn btn-small${fullClass}`}
        title="Log in to Triangle Liquidators to bid here"
      >
        Bid
      </LoginLink>
    );
  }
  if (blocker || pending) {
    return (
      <span class={`btn btn-small${fullClass}`} aria-disabled="true" title={blocker ?? undefined}>
        {blocker ? 'Bid' : 'Bidding…'}
      </span>
    );
  }
  // While winning, a quick bid would only raise your own price; raising the max happens in the popup.
  if (isLeading(lot)) {
    return (
      <button
        type="button"
        class={`btn btn-small btn-outline${fullClass}`}
        onClick={() => openLot(lot)}
        title="Raise your max bid"
      >
        Raise max
      </button>
    );
  }
  const amount = quickBidAmount(lot);
  const over = overRetail(lot, amount);
  if (over) {
    return (
      <span class={`btn btn-small${fullClass}`} aria-disabled="true" title={over}>
        Over retail
      </span>
    );
  }
  return (
    <button
      type="button"
      class={`btn btn-small${fullClass}`}
      onClick={() => modalActions.startBid({ lotId: lot.id, amount, type: 'next_increment' })}
      title="Bid the next increment (asks to confirm)"
    >
      Bid {format.dollars(amount)}
    </button>
  );
}
