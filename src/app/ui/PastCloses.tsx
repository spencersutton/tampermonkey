import { useEffect, useState } from 'preact/hooks';

import { totalCost } from '../../shared/cost';
import * as format from '../../shared/format';
import { lotHref } from '../../shared/keys';
import { pastConditionSummary, pastPrice } from '../logic/catalog';
import { errorMessage } from '../logic/util';
import { fetchPastCloses } from '../server/source';
import type { PastCloseDetail } from '../types';
import { openHandler } from './dom';
import { Icon } from './icons';
import { CollapseRail } from './Sidebar/Collapsible';

/** What earlier matching items closed at, refreshed when the matched listings change. */
export function PastCloses({ lot }: { lot: Lot }) {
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
          {closes && <PastCloseList closes={closes} currentTitle={lot.title} />}
        </CollapseRail>
      )}
    </div>
  );
}

/**
 * Closed lots of the same item, newest first: price and total, the title where it differs,
 * condition, location and bids, and the date, which opens the lot (`onOpen`, else on the site).
 */
export function PastCloseList({
  closes,
  currentTitle,
  onOpen,
}: {
  closes: readonly PastCloseDetail[];
  currentTitle: string;
  onOpen?: ((id: number) => void) | undefined;
}) {
  const condSummary = pastConditionSummary(closes);
  const link = (c: PastCloseDetail) =>
    onOpen
      ? { href: `?lot=${c.id}`, title: 'Open this lot', onClick: openHandler(() => onOpen(c.id)) }
      : {
          href: lotHref(c.auctionPeriod, c.id),
          target: '_blank',
          rel: 'noopener',
          title: 'Open on Triangle Liquidators',
        };
  return (
    <>
      {condSummary.length > 1 && (
        <p class="past-summary muted small">
          {condSummary
            .map(s => `${s.condition}: ${format.dollars(s.median)} (${s.count})`)
            .join(' · ')}
        </p>
      )}
      <ol class="past">
        {closes.map(c => {
          let priceTitle: string | undefined;
          if (!c.final) {
            priceTitle = 'The last price seen before it closed; the site no longer has the lot';
          }
          return (
            <li key={c.id}>
              <span class="price" title={priceTitle}>
                {c.sold ? format.dollars(c.price) : 'No sale'}
                {!c.final && '*'}
                {c.sold && (
                  <span class="muted small past-total"> ≈ {format.money(totalCost(c.price))}</span>
                )}
              </span>
              <span class="past-what muted small">
                {c.title !== currentTitle && (
                  <a class="dupe-title" {...link(c)}>
                    {c.title}
                  </a>
                )}
                {c.condition ?? 'Unknown'} · {c.location ?? 'Unknown'} ·{' '}
                {format.plural(c.bidCount, 'bid')}
              </span>
              <a class="muted small" {...link(c)}>
                {format.shortDate(c.endsAt)}
              </a>
            </li>
          );
        })}
      </ol>
    </>
  );
}
