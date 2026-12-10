import { memo } from 'preact/compat';
import { useCallback, useState } from 'preact/hooks';

import { CDN } from '../../shared/constants';
import { costBreakdown } from '../../shared/cost';
import * as format from '../../shared/format';
import { lotHref } from '../../shared/keys';
import { endsAtMs } from '../../shared/lot';
import { bidBlocker, hasBidOn, isLeading, quickBidAmount } from '../logic/bid';
import { pastCloseText, pastPrice } from '../logic/catalog';
import { categorySelection } from '../logic/categories';
import { GROUP_PREVIEW_LIMIT, type CardGroupInfo } from '../logic/grouping';
import type { Row } from '../logic/rows';
import { timeLabel } from '../logic/util';
import { isAuthenticated } from '../server/auth';
import { bidPending } from '../server/bid';
import { lotQuantities } from '../server/catalog';
import { siteConditions } from '../server/conditions';
import { clock } from '../server/reactive';
import { canWatch, toggleWatch, watchPending } from '../server/watch';
import { LoginLink } from './Auth';
import { CardBrandModel } from './Brands';
import { openHandler } from './dom';
import { Highlight } from './Highlight';
import { Icon } from './icons';
import { ItemTypeActions } from './ItemType';
import {
  collapseGroup,
  expandGroup,
  filteredOnly,
  filterFacets,
  modalActions,
  openLot,
  setView,
  storedView,
  toggleHide,
} from './state';
import { observeLot } from './viewport';

/** Live countdown to a lot closing, highlighted in the last hour. */
export function TimeLeft({ endsAt }: { endsAt: number }) {
  const now = clock();
  const { text, soon } = timeLabel(endsAt, now);
  return (
    <span class={`time ${soon ? 'soon' : ''}`} title={format.dateTime(endsAt)}>
      {text}
    </span>
  );
}

/** Winning / Outbid pill for lots you have bid on. */
export function StandingBadge({ lot }: { lot: Lot }) {
  if (lot.your_standing?.is_leading) {
    return <span class="pill pill-good">Winning</span>;
  }
  return hasBidOn(lot) ? <span class="pill pill-bad">Outbid</span> : null;
}

/** Lot location, noting when it is pickup-only or needs a transfer. */
export function LocationText({ row }: { row: Row }) {
  const name = row.lot.location.name;
  if (row.pickupOnly) {
    return <span title="Not transferable – pick up at this location">{name} only</span>;
  }
  if (row.transferFee) {
    return (
      <span title={`Transfer to your pickup location for ${format.money(row.transferFee)}`}>
        {name} · transfer
      </span>
    );
  }
  return <span>{name}</span>;
}

/** Watchlist toggle on the card image; hidden once you've bid, like the site. */
function WatchStar({ lot }: { lot: Lot }) {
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

/** Watchlist toggle for the lot popup; hidden when the lot can't be watched. */
export function WatchButton({ lot, onToggle }: { lot: Lot; onToggle?: (() => void) | undefined }) {
  const pending = watchPending(lot.id);
  if (!canWatch(lot)) {
    return null;
  }
  return (
    <button
      type="button"
      class="btn btn-text"
      aria-pressed={lot.is_watchlisted}
      disabled={pending}
      onClick={() => (onToggle ? onToggle() : void toggleWatch(lot.id))}
    >
      <Icon name={lot.is_watchlisted ? 'star' : 'starBorder'} />{' '}
      {lot.is_watchlisted ? 'On watchlist' : 'Add to watchlist'}
    </button>
  );
}

function addConditionFilter(value: number) {
  const { conditions } = storedView.peek();
  if (!conditions.includes(value)) {
    setView({ conditions: [...conditions, value] });
  }
}

interface Props {
  row: Row;
  group?: CardGroupInfo | null | undefined;
  isNew?: boolean;
}

/** One lot in the grid: image, title, price, total, time left and actions. */
export const LotCard = memo(function LotCard({ row, group = null, isNew }: Props) {
  const { lot, matched, hidden, category } = row;
  const href = lotHref(lot.auction_period, lot.id);
  const dim = !filteredOnly.value && (Boolean(matched) || hidden);
  const unfolded = group != null && !group.collapsed;
  const cardClasses = [
    'card',
    dim ? 'dim' : '',
    unfolded ? 'card-grouped' : '',
    unfolded && group.index === 0 ? 'card-group-first' : '',
    unfolded && group.index === group.visible - 1 ? 'card-group-last' : '',
    unfolded && group.alt ? 'card-group-alt' : '',
  ]
    .filter(Boolean)
    .join(' ');
  const showCheaper =
    row.cheaper != null &&
    (group == null || group.hiddenRows.some(r => r.lot.id === row.cheaper!.lot.id));
  const showExpandMore = unfolded && group.hidden > 0 && group.index === group.visible - 1;
  const [imgIdx, setImgIdx] = useState(0);
  const images = lot.images;
  const idx = images.length ? ((imgIdx % images.length) + images.length) % images.length : 0;
  const img = images[idx];
  const stepImg = (delta: number) =>
    setImgIdx(i => (i + delta + images.length) % Math.max(images.length, 1));
  const open = openHandler(() => openLot(lot));
  const conditions = siteConditions();
  // Preact stores ref cleanup on the callback, so each card needs its own.
  const observe = useCallback((element: HTMLElement | null) => observeLot(element), []);
  let media = <span class="noimg">No image</span>;
  if (img) {
    media = <img src={`${CDN}/${img.image_card}`} alt="" loading="lazy" decoding="async" />;
  }
  let retail = <span class="muted">No retail estimate</span>;
  if (lot.estimated_retail_price) {
    retail = (
      <span>
        Retail {format.dollars(lot.estimated_retail_price)}
        {row.retailPct != null && (
          <span class="card-retail-pct" title="Bid + fees (before tax) as a share of retail">
            {' '}
            ({Math.round(row.retailPct * 100)}%)
          </span>
        )}
      </span>
    );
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
        <button
          type="button"
          class="icon-btn hide-btn"
          title={hidden ? 'Unhide this lot' : 'Hide this lot'}
          aria-label={hidden ? 'Unhide this lot' : 'Hide this lot'}
          onClick={() => toggleHide(lot)}
        >
          <Icon name={hidden ? 'visibility' : 'visibilityOff'} />
        </button>
        <div class="media-tr">
          {isNew && <span class="pill pill-new">New</span>}
          <CardQuantity lot={lot} />
          {group && <GroupBadge group={group} />}
          <WatchStar lot={lot} />
          <StandingBadge lot={lot} />
        </div>
        {(hidden || matched) && (
          <span class="media-badge" title={hidden ? 'Hidden' : `Filtered: ${matched}`}>
            {hidden ? 'Hidden' : `Filtered: ${matched}`}
          </span>
        )}
      </div>
      <div class="card-body">
        <div class="card-kicker">
          <button
            type="button"
            class="card-condition"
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
          <span class="card-location">
            <LocationText row={row} />
          </span>
        </div>
        <a class="card-title" href={href} title={lot.title} onClick={open}>
          <Highlight text={lot.title} />
        </a>
        <CardBrandModel id={lot.id} />
        <div class="card-chips">
          <span class="card-category">
            <button
              type="button"
              class="btn-text category-only"
              title={`Show only ${category.label}`}
              aria-label={`Show only ${category.label}`}
              onClick={() =>
                setView({ categories: categorySelection(category.value, filterFacets.value) })
              }
            >
              {category.label}
            </button>
          </span>
          <ItemTypeActions lot={lot} />
        </div>
        <div class="card-summary">
          <div class="card-price">
            <span class="price" title="Current bid">
              {format.dollars(lot.current_price)}
            </span>
            <span
              class="card-total"
              title={costBreakdown(lot.current_price, row.transferFee, row.lotFee)}
            >
              ≈ {format.money(row.total)} total
            </span>
            <CardBidButton row={row} />
          </div>
          <div class="card-sub">
            <TimeLeft endsAt={endsAtMs(lot)} />
            <span>{format.plural(lot.bid_count, 'bid')}</span>
            {retail}
          </div>
          {lot.pastCloses && <PastCloses row={row} onOpen={open} />}
          {showCheaper && row.cheaper && <CheaperNote lead={row} cheaper={row.cheaper} />}
          {showExpandMore && <GroupMoreButton group={group} />}
        </div>
      </div>
    </article>
  );
});

/** Multi-unit quantity badge on the card image; hidden for single-unit or unknown quantities. */
function CardQuantity({ lot }: { lot: Lot }) {
  const qty = lotQuantities.value.has(lot.id) ? lotQuantities.value.get(lot.id) : lot.quantity;
  if (qty == null || qty <= 1) {
    return null;
  }
  return (
    <span class="pill pill-qty" title={`Quantity: ${format.num(qty)}`}>
      Qty {format.num(qty)}
    </span>
  );
}

function hiddenLotsSummary(rows: readonly Row[]): string {
  return rows
    .map(
      r =>
        `${format.money(r.total)} total · ${r.lot.condition.display_name} · ${r.lot.location.name} · ends ${format.shortTime(endsAtMs(r.lot))}`,
    )
    .join('\n');
}

/**
 * Group badge on the card image: "+N more" expand toggle when collapsed, or "i of N" when unfolded
 * (clickable to collapse on the first card, and on the last card of a large expanded group).
 */
function GroupBadge({ group }: { group: CardGroupInfo }) {
  if (group.collapsed) {
    const list = hiddenLotsSummary(group.hiddenRows);
    return (
      <button
        type="button"
        class="pill pill-dupes"
        aria-expanded={false}
        title={`Expand ${format.plural(group.hidden, 'more listing')} of this item:\n${list}`}
        onClick={e => expandGroup(group.id, e.currentTarget)}
      >
        +{group.hidden} more
        <Icon name="expandMore" size={14} />
      </button>
    );
  }
  const label = `${group.index + 1} of ${group.total}`;
  const canCollapse =
    group.index === 0 ||
    (group.hidden === 0 && group.total > GROUP_PREVIEW_LIMIT && group.index === group.visible - 1);
  if (canCollapse) {
    return (
      <button
        type="button"
        class="pill pill-group-pos pill-group-toggle"
        aria-expanded={true}
        title={`Collapse ${format.plural(group.total, 'grouped listing')}`}
        onClick={e => collapseGroup(group.id, e.currentTarget)}
      >
        {label}
        <Icon name="expandMore" size={14} />
      </button>
    );
  }
  return <span class="pill pill-group-pos">{label}</span>;
}

/** Inline expand button at the bottom of the last previewed card in a large group. */
function GroupMoreButton({ group }: { group: CardGroupInfo }) {
  const list = hiddenLotsSummary(group.hiddenRows);
  return (
    <button
      type="button"
      class="card-group-more"
      aria-expanded={false}
      title={`${format.plural(group.hidden, 'more listing')} in this group:\n${list}`}
      onClick={e => expandGroup(group.id, e.currentTarget)}
    >
      Show {format.plural(group.hidden, 'more listing')}
      <Icon name="expandMore" size={15} />
    </button>
  );
}

/**
 * "Used for ≈ $9 total (save $4)": the same item listed cheaper in a worse condition; opens that
 * lot.
 */
function CheaperNote({ lead, cheaper }: { lead: Row; cheaper: Row }) {
  const condition = cheaper.lot.condition.display_name;
  const where = cheaper.lot.location.name;
  return (
    <button
      type="button"
      class="card-cheaper"
      title={`Same item, ${condition.toLowerCase()}: ${format.dollars(cheaper.lot.current_price)} bid at ${where}, ends ${format.shortTime(endsAtMs(cheaper.lot))}`}
      onClick={() => openLot(cheaper.lot)}
    >
      {condition} for <b>≈ {format.money(cheaper.total)}</b> total (save{' '}
      {format.money(lead.total - cheaper.total)})
    </button>
  );
}

/**
 * "Sold before for $12 (median of 4) · 35% of usual", with the recent closes on hover; opens the
 * popup, which lists them all.
 */
function PastCloses({ row, onOpen }: { row: Row; onOpen: (e: MouseEvent) => void }) {
  const { lot, pastPct } = row;
  const { n, recent } = lot.pastCloses!;
  const p = pastPrice(lot);
  const more = n > recent.length ? `\n…and ${n - recent.length} more` : '';
  const title = `${format.plural(n, 'earlier matching lot')} closed:\n${recent.map(pastCloseText).join('\n')}${more}`;
  return (
    <button type="button" class="card-past" title={title} onClick={onOpen}>
      {p && (
        <>
          Sold before for <b>{format.dollars(p.median)}</b>
          {p.count > 1 && ` (median of ${p.count})`}
          {!p.sameCondition && ' in another condition'}
          {pastPct != null && (
            <span class={`past-pct ${pastPct <= 0.6 ? 'past-deal' : ''}`}>
              {' '}
              · {Math.round(pastPct * 100)}% of usual
            </span>
          )}
        </>
      )}
      {!p && `No sale the last ${recent.length === 1 ? 'time' : `${recent.length} times`}`}
    </button>
  );
}

/** The card's bid button: next-increment bid, raise max, or a disabled/login state. */
function CardBidButton({ row }: { row: Row }) {
  const { lot } = row;
  const pending = bidPending(lot.id);
  const authed = isAuthenticated();
  const blocker = bidBlocker(row, authed);
  if (blocker && !authed && !row.hidden && !row.matched) {
    return (
      <LoginLink class="btn btn-small" title="Log in to Triangle Liquidators to bid here">
        Bid
      </LoginLink>
    );
  }
  if (blocker || pending) {
    return (
      <span class="btn btn-small" aria-disabled="true" title={blocker ?? undefined}>
        {blocker ? 'Bid' : 'Bidding…'}
      </span>
    );
  }
  // While winning, a quick bid would only raise your own price; raising the max happens in the popup.
  if (isLeading(lot)) {
    return (
      <button
        type="button"
        class="btn btn-small btn-outline"
        onClick={() => openLot(lot)}
        title="Raise your max bid"
      >
        Raise max
      </button>
    );
  }
  const amount = quickBidAmount(lot);
  return (
    <button
      type="button"
      class="btn btn-small"
      onClick={() => modalActions.startBid({ lotId: lot.id, amount, type: 'next_increment' })}
      title="Bid the next increment (asks to confirm)"
    >
      Bid {format.dollars(amount)}
    </button>
  );
}
