import { memo } from 'preact/compat';
import { useCallback, useState } from 'preact/hooks';

import { CDN } from '../../shared/constants';
import { retailBreakdown, retailWithTax } from '../../shared/cost';
import * as format from '../../shared/format';
import { lotHref } from '../../shared/keys';
import { endsAtMs } from '../../shared/lot';
import { categorySelection } from '../logic/categories';
import type { Row } from '../logic/rows';
import { siteConditions } from '../server/conditions';
import { CardBrandModel } from './Brands';
import { CostLine } from './CostLine';
import { openHandler } from './dom';
import { Highlight } from './Highlight';
import { Icon } from './icons';
import { ItemTypeActions } from './ItemType';
import { addConditionFilter, CardBidButton, CardQuantity, WatchStar } from './LotCard';
import { LocationText, StandingBadge, TimeLeft } from './LotInfo';
import {
  filteredOnly,
  filterFacets,
  isLotHidden,
  openLot,
  setView,
  toggleHide,
  toggleHideAll,
} from './state';
import { observeLot } from './viewport';

const MAX_VISIBLE_STRIPS = 4;

interface Props {
  title: string;
  lead: Row;
  rows: readonly Row[];
  isNew: (lot: Lot) => boolean;
  deferred?: boolean;
}

/** A group of identical open lots: one shared item anchor with slim attached lot cards beside it. */
export const LotGroupCard = memo(function LotGroupCard({
  title,
  lead,
  rows,
  isNew,
  deferred,
}: Props) {
  const [expanded, setExpanded] = useState(false);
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
        style={{ height: placeholder || '440px' }}
      />
    );
  }

  const groupLots = rows.map(r => r.lot);
  const allHidden = groupLots.every(lot => isLotHidden(lot.id));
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

  let minPrice = Infinity;
  let maxPrice = -Infinity;
  for (const r of rows) {
    if (r.lot.current_price < minPrice) {
      minPrice = r.lot.current_price;
    }
    if (r.lot.current_price > maxPrice) {
      maxPrice = r.lot.current_price;
    }
  }
  const priceRange =
    minPrice === maxPrice
      ? format.dollars(minPrice)
      : `${format.dollars(minPrice)}–${format.dollars(maxPrice)}`;

  let retail = <span class="muted">No retail estimate</span>;
  if (leadLot.estimated_retail_price) {
    retail = (
      <span class="card-retail" title={retailBreakdown(leadLot.estimated_retail_price)}>
        Retail {format.money(retailWithTax(leadLot.estimated_retail_price))}
      </span>
    );
  }

  const hideAllLabel = allHidden
    ? `Unhide all ${rows.length} lots`
    : `Hide all ${rows.length} lots`;
  const conditions = siteConditions();
  const visibleRows = expanded ? rows : rows.slice(0, MAX_VISIBLE_STRIPS);
  const hiddenCount = rows.length - visibleRows.length;

  return (
    <article class={cardClasses} data-lots={lotIds} ref={observe}>
      <div class="card-group-anchor">
        <div class="card-media">
          <a href={leadHref} onClick={openLead} tabIndex={-1} aria-hidden="true">
            {media}
          </a>
          <button
            type="button"
            class="icon-btn hide-btn hide-all-btn"
            title={hideAllLabel}
            aria-label={hideAllLabel}
            onClick={() => toggleHideAll(groupLots)}
          >
            <Icon name={allHidden ? 'visibility' : 'visibilityOff'} size={15} />
            <span>All</span>
          </button>
          <div class="media-tr">
            <span class="pill pill-group">{format.plural(rows.length, 'lot')}</span>
          </div>
        </div>
        <div class="card-body">
          <a class="card-title" href={leadHref} title={title} onClick={openLead}>
            <Highlight text={title} />
          </a>
          <CardBrandModel id={leadLot.id} />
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
            <ItemTypeActions lot={leadLot} />
          </div>
          <div class="card-group-meta">
            <span class="card-group-range">{priceRange}</span>
            {retail}
          </div>
        </div>
      </div>

      <div class="card-group-lots">
        {visibleRows.map(row => (
          <LotStrip
            key={row.lot.id}
            row={row}
            isNew={isNew(row.lot)}
            conditionDesc={conditions.get(row.lot.condition.value)?.description}
          />
        ))}
        {rows.length > MAX_VISIBLE_STRIPS && (
          <button
            type="button"
            class="btn-text lot-strip-more"
            aria-expanded={expanded}
            onClick={() => setExpanded(open => !open)}
          >
            {expanded ? 'Show fewer' : `Show ${format.plural(hiddenCount, 'more lot')}`}
          </button>
        )}
      </div>
    </article>
  );
});

function LotStrip({
  row,
  isNew,
  conditionDesc,
}: {
  row: Row;
  isNew: boolean;
  conditionDesc: string | undefined;
}) {
  const { lot, matched } = row;
  const hidden = isLotHidden(lot.id);
  const dim = !filteredOnly.value && Boolean(matched);
  const href = lotHref(lot.auction_period, lot.id);
  const open = openHandler(() => openLot(lot));
  const hideLabel = hidden ? 'Unhide this lot' : 'Hide this lot';
  const conditionTitle = [conditionDesc, `Filter by condition: ${lot.condition.display_name}`]
    .filter(Boolean)
    .join('\n');

  return (
    <div class={dim ? 'lot-strip dim' : 'lot-strip'} data-lot={lot.id}>
      <div class="lot-strip-head">
        <button
          type="button"
          class="card-condition"
          title={conditionTitle}
          onClick={() => addConditionFilter(lot.condition.value)}
        >
          {lot.condition.display_name}
        </button>
        <span class="card-location">
          <LocationText row={row} />
        </span>
        <div class="lot-strip-actions">
          {isNew && <span class="pill pill-new">New</span>}
          <CardQuantity lot={lot} />
          <StandingBadge lot={lot} />
          <WatchStar lot={lot} />
          <button
            type="button"
            class="icon-btn strip-hide-btn"
            title={hideLabel}
            aria-label={hideLabel}
            onClick={() => toggleHide(lot)}
          >
            <Icon name={hidden ? 'visibility' : 'visibilityOff'} size={15} />
          </button>
        </div>
      </div>

      <div class="lot-strip-main">
        <a class="lot-strip-link" href={href} onClick={open}>
          <div class="lot-strip-prices">
            <span class="strip-price" title="Current bid">
              {format.dollars(lot.current_price)}
            </span>
            <CostLine
              class="card-total"
              price={lot.current_price}
              transferFee={row.transferFee}
              lotFee={row.lotFee}
              suffix=" total"
            />
            {row.retailPct != null && (
              <span class="card-retail-pct" title="Estimated total as a share of retail with tax">
                ({Math.round(row.retailPct * 100)}%)
              </span>
            )}
          </div>
          <div class="lot-strip-sub">
            <TimeLeft endsAt={endsAtMs(lot)} />
            <span>{format.plural(lot.bid_count, 'bid')}</span>
          </div>
        </a>
        <CardBidButton row={row} />
      </div>

      {matched && (
        <span class="strip-filtered" title={`Filtered: ${matched}`}>
          Filtered: {matched}
        </span>
      )}
    </div>
  );
}
