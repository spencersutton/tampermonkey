import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';

import type { ClosedBrowseItem, ClosedBrowseResult } from '../../../shared/closed';
import { CDN } from '../../../shared/constants';
import { DEFAULT_LOT_FEE } from '../../../shared/cost';
import * as format from '../../../shared/format';
import { lotHref } from '../../../shared/keys';
import {
  closedCardImagePath,
  closedItemBadge,
  closedItemTransferFee,
  closedRetailPct,
  closedBrandKey,
  closedThumbPath,
  closedTypeQuery,
  type ClosedItemBadge,
} from '../../logic/closedBrowse';
import { BrandModelList } from '../Brands';
import { CostLine } from '../CostLine';
import { openHandler } from '../dom';
import { Icon } from '../icons';
import { formatClosedDate, MarkTerms } from './text';

/** The card image: the hero image at card size, else its thumbnail, else a placeholder. */
function ClosedCardImage({ item }: { item: ClosedBrowseItem }) {
  const sources = [closedCardImagePath(item), closedThumbPath(item)].filter(p => p != null);
  const [failed, setFailed] = useState(0);
  const src = sources[failed];
  if (!src) {
    return <span class="noimg">No image</span>;
  }
  return (
    <img
      src={`${CDN}/${src}`}
      alt=""
      loading="lazy"
      decoding="async"
      onError={() => setFailed(n => n + 1)}
    />
  );
}

/** Removed / Pending / Unsold pill for a closed lot without a confirmed sale. */
export function ClosedStatusPill({
  item,
  badge,
}: {
  item: ClosedBrowseItem;
  badge: ClosedItemBadge;
}) {
  if (badge === 'removed') {
    return (
      <span
        class="pill closed-pill-removed"
        title="Removed from the site before a final closing result was confirmed"
      >
        Removed
      </span>
    );
  }
  if (badge === 'pending') {
    return (
      <span class="pill closed-pill-pending" title="Final closing result hasn’t been confirmed yet">
        Pending
      </span>
    );
  }
  return item.sold ? null : <span class="pill closed-pill-unsold">Unsold</span>;
}

/** Filter / search actions offered by a closed lot's card and popup. */
export interface ClosedLotActions {
  onBrand: (brand: string) => void;
  onSearch: (q: string) => void;
  onCondition: (condition: string) => void;
  onCategory: (category: string) => void;
}

/** One closed lot in the results grid, laid out like the catalog's lot cards. */
export function ClosedLotCard(
  props: {
    item: ClosedBrowseItem;
    pickup: string;
    highlightRe: RegExp | null;
    onOpen: () => void;
  } & ClosedLotActions,
) {
  const { item, pickup, highlightRe, onOpen } = props;
  const badge = closedItemBadge(item, Date.now());
  const fee = closedItemTransferFee(item.location, pickup);
  const pct = closedRetailPct(item.price, item.retail);
  const href = item.auctionPeriod ? lotHref(item.auctionPeriod, item.id) : `?lot=${item.id}`;
  const click = openHandler(onOpen);
  const category = item.category;
  const mark = (text: string) => <MarkTerms text={text} regex={highlightRe} />;

  return (
    <article class={`card ${badge ? `closed-card-${badge}` : ''}`} data-lot={item.id}>
      <div class="card-media">
        <a href={href} onClick={click} tabIndex={-1} aria-hidden="true">
          <ClosedCardImage item={item} />
        </a>
        <div class="media-tr">
          {item.quantity != null && item.quantity > 1 && (
            <span class="pill pill-qty" title={`Quantity: ${format.num(item.quantity)}`}>
              Qty {format.num(item.quantity)}
            </span>
          )}
          <ClosedStatusPill item={item} badge={badge} />
        </div>
      </div>
      <div class="card-body">
        <div class="card-kicker">
          {item.condition && (
            <button
              type="button"
              class="card-condition"
              title={`Filter by condition: ${item.condition}`}
              onClick={() => props.onCondition(item.condition!)}
            >
              {item.condition}
            </button>
          )}
          {item.location && (
            <span class="card-location">
              <ClosedLocation location={item.location} fee={fee} />
            </span>
          )}
        </div>
        <a class="card-title" href={href} title={item.title} onClick={click}>
          {mark(item.title)}
        </a>
        {(item.brand || item.model) && (
          <div class="card-identity">
            <ClosedBrandModel item={item} actions={props} mark={mark} />
          </div>
        )}
        <div class="card-chips">
          {category && (
            <span class="card-category">
              <button
                type="button"
                class="btn-text category-only"
                title={`Show only ${item.categoryLabel || category}`}
                onClick={() => props.onCategory(category)}
              >
                {item.categoryLabel || category}
              </button>
            </span>
          )}
          {item.itemType && (
            <ClosedItemType type={item.itemType} onSearch={props.onSearch} mark={mark} />
          )}
        </div>
        <div class="card-summary">
          <div class="card-price">
            <span class="price" title={closedPriceLabel(item, badge)}>
              {item.price != null ? format.dollars(item.price) : '—'}
            </span>
            {item.price != null && item.sold && badge !== 'removed' && (
              <CostLine
                class="card-total"
                price={item.price}
                transferFee={fee}
                lotFee={item.lotFee ?? DEFAULT_LOT_FEE}
                suffix=" total"
              />
            )}
          </div>
          <div class="card-sub">
            {item.endsAt != null && (
              <span title={format.dateTime(item.endsAt)}>
                {badge === 'removed' ? 'Scheduled' : 'Closed'} {formatClosedDate(item.endsAt)}
              </span>
            )}
            {item.bidCount != null && <span>{format.plural(item.bidCount, 'bid')}</span>}
            <ClosedRetail retail={item.retail} pct={pct} />
          </div>
        </div>
      </div>
    </article>
  );
}

/** What a closed lot's price is: the final price, or the last one seen. */
export function closedPriceLabel(item: ClosedBrowseItem, badge: ClosedItemBadge): string {
  if (badge === 'removed') {
    return 'Last seen before removal';
  }
  if (badge === 'pending') {
    return 'Last seen (unconfirmed)';
  }
  return item.sold ? 'Final price' : 'Unsold';
}

/** A closed lot's location, noting when it needs a transfer to your pickup location. */
export function ClosedLocation({ location, fee }: { location: string; fee: number }) {
  if (!fee) {
    return <span>{location}</span>;
  }
  return (
    <span title={`Transfer to your pickup location for ${format.money(fee)}`}>
      {location} · transfer
    </span>
  );
}

/** "Retail $40 (35%)", as on the catalog's cards. */
export function ClosedRetail({ retail, pct }: { retail: number | null; pct: number | null }) {
  if (retail == null || retail <= 0) {
    return <span class="muted">No retail estimate</span>;
  }
  return (
    <span>
      Retail {format.dollars(retail)}
      {pct != null && (
        <span class="card-retail-pct" title="Price as a share of retail">
          {' '}
          ({Math.round(pct * 100)}%)
        </span>
      )}
    </span>
  );
}

/** Brand (filters by it) and model (searches for it), with the Google link. */
export function ClosedBrandModel({
  item,
  actions,
  mark = text => text,
}: {
  item: Pick<ClosedBrowseItem, 'brand' | 'model'>;
  actions: Pick<ClosedLotActions, 'onBrand' | 'onSearch'>;
  mark?: (text: string) => ComponentChildren;
}) {
  return (
    <BrandModelList
      brand={item.brand}
      model={item.model}
      brandLink={brand => (
        <a
          href={`?${new URLSearchParams({ brand: closedBrandKey(brand) })}`}
          title={`Filter by brand: ${brand}`}
          onClick={openHandler(() => actions.onBrand(brand))}
        >
          {mark(brand)}
        </a>
      )}
      modelLink={model => {
        const q = [item.brand, model].filter(Boolean).join(' ');
        return (
          <a
            href={`?${new URLSearchParams({ q })}`}
            title={`Search closed lots for ${q}`}
            onClick={openHandler(() => actions.onSearch(q))}
          >
            {mark(model)}
          </a>
        );
      }}
    />
  );
}

/** The item type chip, as on the catalog's cards; searches closed lots of that type. */
export function ClosedItemType({
  type,
  onSearch,
  mark = text => text,
}: {
  type: string;
  onSearch: (q: string) => void;
  mark?: (text: string) => ComponentChildren;
}) {
  return (
    <div class="item-type-row">
      <button
        type="button"
        class="item-type"
        title={`Show only ${type}`}
        onClick={() => onSearch(closedTypeQuery(type))}
      >
        <span>{mark(type)}</span>
      </button>
    </div>
  );
}

/** Previous / next page buttons with the range shown. */
export function Pagination(props: {
  page: number;
  totalPages: number;
  total: number;
  perPage: number;
  onPage: (page: number) => void;
}) {
  const { page, totalPages, total, perPage, onPage } = props;
  const start = (page - 1) * perPage + 1;
  const end = Math.min(total, page * perPage);
  return (
    <nav class="closed-pagination" aria-label="Pagination">
      <button
        type="button"
        class="btn btn-outline btn-small"
        disabled={page <= 1}
        onClick={() => onPage(page - 1)}
      >
        <Icon name="chevronLeft" size={16} /> Previous
      </button>
      <span class="muted small">
        Showing {format.num(start)}–{format.num(end)} of {format.num(total)} · Page{' '}
        {format.num(page)} of {format.num(totalPages)}
      </span>
      <button
        type="button"
        class="btn btn-outline btn-small"
        disabled={page >= totalPages}
        onClick={() => onPage(page + 1)}
      >
        Next <Icon name="chevronRight" size={16} />
      </button>
    </nav>
  );
}

/** Counts and sold prices across all the results. */
export function ClosedSummary({
  summary,
  loading,
}: {
  summary: ClosedBrowseResult['summary'];
  loading: boolean;
}) {
  return (
    <div class={`closed-summary ${loading ? 'is-loading' : ''}`}>
      <div class="closed-summary-stat">
        <strong>{format.plural(summary.total, 'lot')}</strong>
        {summary.total > 0 && (
          <span class="muted small">
            {format.num(summary.soldCount)} sold (
            {Math.round((summary.soldCount / summary.total) * 100)}%)
          </span>
        )}
      </div>
      {summary.medianPrice != null && (
        <div class="closed-summary-stat">
          <strong>{format.dollars(Math.round(summary.medianPrice))}</strong>
          <span class="muted small">median sold</span>
        </div>
      )}
      {summary.avgPrice != null && (
        <div class="closed-summary-stat">
          <strong>{format.dollars(Math.round(summary.avgPrice))}</strong>
          <span class="muted small">avg sold</span>
        </div>
      )}
      {summary.minPrice != null && summary.maxPrice != null && (
        <div class="closed-summary-stat">
          <strong>
            {format.dollars(summary.minPrice)} – {format.dollars(summary.maxPrice)}
          </strong>
          <span class="muted small">sold range</span>
        </div>
      )}
      {loading && <span class="muted small closed-summary-loading">Updating…</span>}
    </div>
  );
}
