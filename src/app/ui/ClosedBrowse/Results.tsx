import { useState } from 'preact/hooks';

import type { ClosedBrowseItem, ClosedBrowseResult } from '../../../shared/closed';
import { CDN } from '../../../shared/constants';
import { DEFAULT_LOT_FEE, retailBreakdown, retailWithTax } from '../../../shared/cost';
import * as format from '../../../shared/format';
import { lotHref } from '../../../shared/keys';
import {
  closedItemBadge,
  closedItemTransferFee,
  closedRetailPct,
  closedThumbPath,
} from '../../logic/closedBrowse';
import { CostLine } from '../CostLine';
import { openHandler } from '../dom';
import { Icon } from '../icons';
import { formatClosedDate, MarkTerms } from './text';

function ClosedThumb({
  item,
  href,
  onClick,
}: {
  item: ClosedBrowseItem;
  href: string;
  onClick: (e: MouseEvent) => void;
}) {
  const path = closedThumbPath(item);
  const [failed, setFailed] = useState(false);
  return (
    <a
      class="closed-img closed-browse-img"
      href={href}
      onClick={onClick}
      tabIndex={-1}
      aria-hidden="true"
    >
      {path && !failed ? (
        <img
          src={`${CDN}/${path}`}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
        />
      ) : (
        <span class="noimg" />
      )}
    </a>
  );
}

/** One closed lot in the results list. */
export function ClosedBrowseRow(props: {
  item: ClosedBrowseItem;
  pickup: string;
  highlightRe: RegExp | null;
  onOpen: () => void;
  onBrand: (brand: string) => void;
  onItemType: (type: string) => void;
}) {
  const { item, pickup, highlightRe, onOpen, onBrand, onItemType } = props;
  const now = Date.now();
  const badge = closedItemBadge(item, now);
  const fee = closedItemTransferFee(item.location, pickup);
  const lotFee = item.lotFee ?? DEFAULT_LOT_FEE;
  const pct = closedRetailPct(item.price, item.retail);
  const href = item.auctionPeriod ? lotHref(item.auctionPeriod, item.id) : `#lot-${item.id}`;
  const click = openHandler(onOpen);
  const dateLabel = badge === 'removed' ? 'Scheduled' : 'Closed';
  const showEstimatedTotal = item.price != null && item.sold && badge !== 'removed';

  return (
    <li class={`closed-row closed-browse-row ${badge ? `closed-row-${badge}` : ''}`}>
      <div class="closed-browse-main">
        <ClosedThumb item={item} href={href} onClick={click} />
        <div class="closed-what">
          <div class="closed-browse-title-line">
            <a class="closed-title" href={href} onClick={click}>
              <MarkTerms text={format.lotTitle(item.title)} regex={highlightRe} />
            </a>
            {badge === 'removed' && (
              <span
                class="pill closed-pill-removed"
                title="Removed from the site before a final closing result was confirmed"
              >
                Removed
              </span>
            )}
            {badge === 'pending' && (
              <span
                class="pill closed-pill-pending"
                title="Final closing result hasn’t been confirmed yet"
              >
                Pending
              </span>
            )}
            {!badge && !item.sold && <span class="pill closed-pill-unsold">Unsold</span>}
          </div>
          <div class="closed-browse-meta muted small">
            {item.brand && (
              <>
                <button
                  type="button"
                  class="link-button"
                  title={`Filter by brand: ${item.brand}`}
                  onClick={() => onBrand(item.brand!)}
                >
                  <MarkTerms text={item.brand} regex={highlightRe} />
                </button>
                {item.model && (
                  <>
                    {' '}
                    <span class="closed-model">
                      <MarkTerms text={item.model} regex={highlightRe} />
                    </span>
                  </>
                )}
                {' · '}
              </>
            )}
            {item.itemType && (
              <>
                <button
                  type="button"
                  class="link-button"
                  title={`Filter closed lots by type “${item.itemType}”`}
                  onClick={() => onItemType(item.itemType!)}
                >
                  <MarkTerms text={item.itemType} regex={highlightRe} />
                </button>
                {' · '}
              </>
            )}
            {item.condition && <>{item.condition} · </>}
            {item.location && <>{item.location} · </>}
            {(item.categoryLabel || item.category) && <>{item.categoryLabel || item.category} · </>}
            {item.quantity != null && item.quantity > 1 && <>Qty {format.num(item.quantity)} · </>}
            {item.endsAt != null && (
              <span title={format.dateTime(item.endsAt)}>
                {dateLabel} {formatClosedDate(item.endsAt)}
              </span>
            )}
          </div>
        </div>
        <div class="closed-price">
          <span class="price">
            {item.price != null ? format.dollars(item.price) : '—'}
            {item.price != null && badge && (
              <span
                class="muted small"
                title={
                  badge === 'removed'
                    ? 'Last bid seen before the lot was removed (not a confirmed sale)'
                    : 'Last price seen before closing (awaiting confirmation)'
                }
              >
                {' '}
                last seen
              </span>
            )}
          </span>
          {showEstimatedTotal && (
            <CostLine class="muted small" price={item.price!} transferFee={fee} lotFee={lotFee} />
          )}
          <span class="muted small">
            {item.bidCount != null && format.plural(item.bidCount, 'bid')}
            {item.retail != null && item.retail > 0 && (
              <>
                {item.bidCount != null && ' · '}
                <span title={retailBreakdown(item.retail)}>
                  {format.money(retailWithTax(item.retail))} retail
                </span>
                {pct != null && ` (${Math.round(pct * 100)}%)`}
              </>
            )}
          </span>
        </div>
      </div>
    </li>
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
