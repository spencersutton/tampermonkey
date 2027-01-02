import { useState } from 'preact/hooks';

import { costBreakdown, maxBidForTotal, totalCost } from '../../shared/cost';
import * as format from '../../shared/format';
import {
  bidBlocker,
  isLeading,
  maxBidError,
  minMaxBid,
  overRetail,
  quickBidAmount,
} from '../logic/bid';
import { filtersPageHref } from '../logic/filtersModal';
import type { Row } from '../logic/rows';
import { parseNum } from '../logic/util';
import { isAuthenticated } from '../server/auth';
import { bidPending } from '../server/bid';
import { clock } from '../server/reactive';
import { LoginLink } from './Auth';
import { openHandler } from './dom';
import { modalActions } from './state';

/** Bid controls in the popup: next-increment bid and a custom max bid. */
export function BidPanel({ row }: { row: Row }) {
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
    if (row.matched && row.matchedRule) {
      const ruleId = row.matchedRule.id;
      return (
        <div class="bid-panel">
          <a
            class="btn bid-blocker bid-blocker-link"
            href={filtersPageHref({ ruleId })}
            title={blocker}
            onClick={openHandler(() => modalActions.openFilters({ ruleId }))}
          >
            <span>{blocker}</span>
          </a>
        </div>
      );
    }
    return (
      <div class="bid-panel">
        <span class="btn bid-blocker" aria-disabled="true" title={blocker}>
          <span>{blocker}</span>
        </span>
      </div>
    );
  }

  const leading = isLeading(lot);
  const min = minMaxBid(lot);
  const quick = quickBidAmount(lot);
  const n = parseNum(value);
  const error = maxBidError(value, n, min, lot);
  const quickOver = overRetail(lot, quick);
  const targetNum = parseNum(targetTotal);
  const calcBid =
    targetNum != null && targetNum > 0
      ? maxBidForTotal(targetNum, row.transferFee, row.lotFee)
      : null;

  let hint = '';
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
            disabled={pending || quickOver != null}
            onClick={() =>
              modalActions.startBid({ lotId: lot.id, amount: quick, type: 'next_increment' })
            }
            title={quickOver ?? 'Bid the next increment now'}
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
            aria-label="Target total"
            placeholder="e.g. 50"
            value={targetTotal}
            onInput={e => setTargetTotal(e.currentTarget.value)}
          />
        </label>
        {calcBid != null && calcBid >= min && (
          <span>
            → max bid <b>{format.dollars(calcBid)}</b> (
            <span title={costBreakdown(calcBid, row.transferFee, row.lotFee)}>
              ≈ {format.money(totalCost(calcBid, row.transferFee, row.lotFee))}
            </span>
            ){' '}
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
      {hint && <div class={`small ${error ? 'error' : 'muted'}`}>{hint}</div>}
    </form>
  );
}
