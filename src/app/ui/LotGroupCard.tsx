import { memo } from 'preact/compat';
import { useCallback, useState } from 'preact/hooks';

import { CDN } from '../../shared/constants';
import { costBreakdown, retailBreakdown } from '../../shared/cost';
import * as format from '../../shared/format';
import { lotHref } from '../../shared/keys';
import { endsAtMs } from '../../shared/lot';
import { hasBidOn, isLeading } from '../logic/bid';
import { categorySelection } from '../logic/categories';
import {
  nextLedgerSort,
  sortLedgerRows,
  type LedgerSort,
  type LedgerSortKey,
} from '../logic/grouping';
import type { Row } from '../logic/rows';
import { siteConditions } from '../server/conditions';
import { CardBrandModel } from './Brands';
import { CostLine } from './CostLine';
import { openHandler } from './dom';
import { Highlight } from './Highlight';
import { Icon } from './icons';
import { ItemTypeActions } from './ItemType';
import {
  addConditionFilter,
  CardBidButton,
  conditionTone,
  dealTone,
  InlineQuantity,
  WatchStar,
} from './LotCard';
import { StandingBadge, TimeLeft } from './LotInfo';
import {
  filteredOnly,
  filterFacets,
  hideLotBrandModel,
  isLotBrandModelHidden,
  isLotHidden,
  openLot,
  setView,
  toggleHide,
} from './state';
import { observeLot } from './viewport';

const MAX_VISIBLE_ROWS = 4;

const LEDGER_COLUMNS: ReadonlyArray<{ key: LedgerSortKey; label: string }> = [
  { key: 'condition', label: 'Condition' },
  { key: 'price', label: 'Bid · Total' },
  { key: 'location', label: 'Location' },
  { key: 'ends', label: 'Ends · Bids' },
];

function groupRetailPct(row: Row, retailPrice: number): number | null {
  if (retailPrice <= 0) {
    return null;
  }
  return Math.round((row.total / retailPrice) * 100) / 100;
}

interface Props {
  title: string;
  lead: Row;
  retailPrice: number;
  rows: readonly Row[];
  isNew: (lot: Lot) => boolean;
  deferred?: boolean;
}

/** A group of identical open lots: compact shared header above an aligned lot comparison ledger. */
export const LotGroupCard = memo(function LotGroupCard({
  title,
  lead,
  retailPrice,
  rows,
  isNew,
  deferred,
}: Props) {
  const [expanded, setExpanded] = useState(false);
  const [sort, setSort] = useState<LedgerSort | null>(null);
  const [placeholder, setPlaceholder] = useState<number | null>(deferred ? 0 : null);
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
  const lotIds = rows.map(r => r.lot.id).join(',');
  if (placeholder != null) {
    return (
      <article
        class="card card-group"
        aria-hidden="true"
        data-lots={lotIds}
        ref={observe}
        style={{ height: placeholder || '320px' }}
      />
    );
  }

  const allDim = !filteredOnly.value && rows.every(r => Boolean(r.matched));
  const cardClasses = ['card', 'card-group', allDim ? 'dim' : ''].filter(Boolean).join(' ');

  const leadLot = lead.lot;
  const leadHref = lotHref(leadLot.auction_period, leadLot.id);
  const openLead = openHandler(() => openLot(leadLot));
  const heroImg = leadLot.images[0] ?? rows.find(r => r.lot.images.length)?.lot.images[0];
  let media = <span class="noimg">No image</span>;
  if (heroImg) {
    media = <img src={`${CDN}/${heroImg.image_card}`} alt="" loading="lazy" decoding="async" />;
  }

  let cheapestRow = rows[0]!;
  for (const r of rows) {
    if (r.total < cheapestRow.total) {
      cheapestRow = r;
    }
  }
  const bestRatio = groupRetailPct(cheapestRow, retailPrice);
  const bestPct = bestRatio != null ? Math.round(bestRatio * 100) : null;

  const bmHidden = isLotBrandModelHidden(leadLot);
  const hideAllLabel = bmHidden
    ? `Unhide all ${rows.length} lots (remove brand + model, or exact title filter)`
    : `Hide all ${rows.length} lots (filter brand + model, or exact title)`;
  const conditions = siteConditions();
  const bestLotId = !lead.pickupOnly && !lead.matched ? lead.lot.id : null;
  const sortedRows = sortLedgerRows(rows, sort);
  const visibleRows = expanded ? sortedRows : sortedRows.slice(0, MAX_VISIBLE_ROWS);
  const overflowRows = sortedRows.slice(MAX_VISIBLE_ROWS);
  let overflowRange = '';
  if (overflowRows.length) {
    let min = Infinity;
    let max = -Infinity;
    for (const r of overflowRows) {
      if (r.total < min) {
        min = r.total;
      }
      if (r.total > max) {
        max = r.total;
      }
    }
    overflowRange =
      Math.round(min) === Math.round(max)
        ? format.money(min)
        : `${format.dollars(Math.round(min))}–${format.dollars(Math.round(max))}`;
  }

  return (
    <article class={cardClasses} data-lots={lotIds} ref={observe}>
      <div class="group-header">
        <a class="group-thumb" href={leadHref} onClick={openLead} tabIndex={-1} aria-hidden="true">
          {media}
          <span class="group-count">{format.plural(rows.length, 'lot')}</span>
        </a>

        <div class="group-id">
          <CardBrandModel id={leadLot.id} />
          <a class="card-title" href={leadHref} title={title} onClick={openLead}>
            <Highlight text={title} />
          </a>
          <div class="card-chips">
            <span class="card-category">
              <button
                type="button"
                class="btn-text category-only"
                title={`Show only ${lead.category.label}`}
                aria-label={`Show only ${lead.category.label}`}
                onClick={() =>
                  setView({
                    categories: categorySelection(lead.category.value, filterFacets.value),
                  })
                }
              >
                {lead.category.label}
              </button>
            </span>
            <ItemTypeActions lot={leadLot} popover />
          </div>
        </div>

        <div class="group-summary">
          {retailPrice > 0 ? (
            <span class="group-msrp" title={retailBreakdown(retailPrice)}>
              Retail <strong>{format.money(retailPrice)}</strong>
            </span>
          ) : (
            <span class="group-msrp">No retail estimate</span>
          )}
          <span
            class="group-from"
            title={costBreakdown(
              cheapestRow.lot.current_price,
              cheapestRow.transferFee,
              cheapestRow.lotFee,
            )}
          >
            From {format.money(cheapestRow.total)} total
            {bestPct != null && ` (${bestPct}%)`}
          </span>
          <button
            type="button"
            class="hide-all-chip"
            title={hideAllLabel}
            aria-label={hideAllLabel}
            onClick={(e?: MouseEvent) => hideLotBrandModel(leadLot, e?.currentTarget)}
          >
            <Icon name={bmHidden ? 'visibility' : 'visibilityOff'} size={13} />
            <span>{bmHidden ? `Unhide all ${rows.length}` : `Hide all ${rows.length}`}</span>
          </button>
        </div>
      </div>

      <div class="group-ledger">
        <div class="ledger-grid">
          <div class="ledger-cols">
            {LEDGER_COLUMNS.map(col => {
              const active = sort?.key === col.key;
              let glyph = '↕';
              if (active) {
                glyph = sort.dir === 'asc' ? '▲' : '▼';
              }
              let titleText = `Sort by ${col.label}`;
              if (active) {
                titleText =
                  sort.dir === 'asc'
                    ? `Sorted by ${col.label} (ascending) — click to reverse`
                    : `Sorted by ${col.label} (descending) — click to reset`;
              }
              return (
                <button
                  key={col.key}
                  type="button"
                  class={`ledger-sort ${active ? 'active' : ''}`}
                  aria-pressed={active}
                  title={titleText}
                  onClick={() => setSort(cur => nextLedgerSort(cur, col.key))}
                >
                  <span>{col.label}</span>
                  <span class="ledger-sort-icon" aria-hidden="true">
                    {glyph}
                  </span>
                </button>
              );
            })}
            <span class="ledger-cols-action">Action</span>
          </div>

          {visibleRows.map(row => (
            <LedgerRow
              key={row.lot.id}
              row={row}
              retailPrice={retailPrice}
              isBest={row.lot.id === bestLotId}
              isNew={isNew(row.lot)}
              conditionDesc={conditions.get(row.lot.condition.value)?.description}
            />
          ))}
        </div>

        {overflowRows.length > 0 && (
          <button
            type="button"
            class="ledger-more"
            aria-expanded={expanded}
            onClick={() => setExpanded(open => !open)}
          >
            <span>
              {expanded ? 'Show fewer' : `Show ${format.plural(overflowRows.length, 'more lot')}`}
            </span>
            {!expanded && overflowRange && <span class="ledger-more-range">{overflowRange}</span>}
          </button>
        )}
      </div>
    </article>
  );
});

function LedgerRow({
  row,
  retailPrice,
  isBest,
  isNew,
  conditionDesc,
}: {
  row: Row;
  retailPrice: number;
  isBest: boolean;
  isNew: boolean;
  conditionDesc: string | undefined;
}) {
  const { lot, matched } = row;
  const hidden = isLotHidden(lot.id);
  const dim = !filteredOnly.value && Boolean(matched);
  const winning = isLeading(lot);
  const outbid = hasBidOn(lot) && !winning;
  const href = lotHref(lot.auction_period, lot.id);
  const open = openHandler(() => openLot(lot));
  const hideLabel = hidden ? 'Unhide this lot' : 'Hide this lot';
  const ratio = groupRetailPct(row, retailPrice);
  const pct = ratio != null ? Math.round(ratio * 100) : null;
  const tone = dealTone(ratio);
  const condTone = conditionTone(lot.condition.display_name);
  const conditionTitle = [conditionDesc, `Filter by condition: ${lot.condition.display_name}`]
    .filter(Boolean)
    .join('\n');
  const rowClasses = [
    'ledger-row',
    dim ? 'dim' : '',
    outbid ? 'row-outbid' : '',
    winning ? 'row-winning' : '',
    isBest && !outbid && !winning ? 'best-pick' : '',
  ]
    .filter(Boolean)
    .join(' ');

  let locSub = <span class="loc-sub">Free pickup</span>;
  if (row.pickupOnly) {
    locSub = (
      <span class="loc-pickup" title="Not transferable – pick up at this location">
        Pickup only
      </span>
    );
  } else if (row.transferFee > 0) {
    locSub = (
      <span
        class="loc-sub"
        title={`Transfer to your pickup location for ${format.money(row.transferFee)}`}
      >
        +{format.dollars(row.transferFee)} transfer
      </span>
    );
  }

  return (
    <div class={rowClasses} data-lot={lot.id}>
      <div class="col-cond">
        <div class="col-cond-top">
          <button
            type="button"
            class={`card-condition cond-${condTone}`}
            title={conditionTitle}
            onClick={() => addConditionFilter(lot.condition.value)}
          >
            {lot.condition.display_name}
          </button>
          <InlineQuantity lot={lot} />
        </div>
        <div class="col-cond-sub">
          <StandingBadge lot={lot} />
          {isNew && <span class="pill pill-new">New</span>}
          {isBest && !outbid && !winning && !isNew && <span class="best-tag">★ Best deal</span>}
        </div>
      </div>

      <a class="col-price" href={href} onClick={open}>
        <span class="col-price-top">
          <span class="row-bid" title="Current bid">
            {format.dollars(lot.current_price)}
          </span>
          {pct != null && tone && (
            <span class={`pct-pill pct-${tone}`} title="Estimated total as a share of retail">
              {pct}%
            </span>
          )}
        </span>
        <CostLine
          class="row-total"
          price={lot.current_price}
          transferFee={row.transferFee}
          lotFee={row.lotFee}
          suffix=" total"
        />
      </a>

      <a class="col-loc" href={href} onClick={open}>
        <span class="loc-city">{lot.location.name}</span>
        {locSub}
      </a>

      <a class="col-time" href={href} onClick={open}>
        <TimeLeft endsAt={endsAtMs(lot)} />
        {lot.bid_count === 0 ? (
          <span class="zero-bids">No bids</span>
        ) : (
          <span class="row-bids">{format.plural(lot.bid_count, 'bid')}</span>
        )}
      </a>

      <div class="col-actions">
        <WatchStar lot={lot} />
        <button
          type="button"
          class="icon-btn mini-act"
          title={hideLabel}
          aria-label={hideLabel}
          onClick={() => toggleHide(lot)}
        >
          <Icon name={hidden ? 'visibility' : 'visibilityOff'} size={14} />
        </button>
        <CardBidButton row={row} />
      </div>

      {matched && (
        <span class="ledger-filtered" title={`Filtered: ${matched}`}>
          Filtered: {matched}
        </span>
      )}
    </div>
  );
}
