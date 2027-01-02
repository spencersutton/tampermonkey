import { useEffect, useState } from 'preact/hooks';

import { costBreakdown, totalCost } from '../../shared/cost';
import * as format from '../../shared/format';
import { lotHref } from '../../shared/keys';
import { pastConditionSummary, pastPrice } from '../logic/catalog';
import { errorMessage } from '../logic/util';
import { fetchPastCloses } from '../server/source';
import type { PastCloseDetail } from '../types';
import { Icon } from './icons';
import { CollapseRail } from './Sidebar/Collapsible';

/** What earlier matching items closed at, refreshed when the matched listings change. */
export function PastCloses({ lot, pastPct }: { lot: Lot; pastPct: number | null }) {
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
            Past results ({format.num(lot.pastCloses!.n)})
            {p ? (
              <>
                {' · '}Sold before for {format.dollars(p.median)}
                <span class="past-context muted small">
                  {p.count > 1 && `Median of ${p.count}${range} · `}
                  {p.sameCondition ? lot.condition.display_name : 'Other conditions'}
                  {pastPct != null && (
                    <span class={pastPct <= 0.6 ? 'past-deal' : ''}>
                      {' · '}Bid is {Math.round(pastPct * 100)}% of usual
                    </span>
                  )}
                </span>
              </>
            ) : (
              <span class="muted small"> · No recent sales</span>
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
                        <span class="muted small past-total" title={costBreakdown(c.price)}>
                          {' '}
                          ≈ {format.money(totalCost(c.price))}
                        </span>
                      )}
                    </span>
                    <span class="past-what muted small">
                      {format.lotTitle(c.title) !== format.lotTitle(lot.title) && (
                        <a
                          class="dupe-title"
                          href={lotHref(c.auctionPeriod, c.id)}
                          target="_blank"
                          rel="noopener"
                        >
                          {format.lotTitle(c.title)}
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
