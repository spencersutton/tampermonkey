import type { ComponentChildren } from 'preact';

import { costBreakdown, totalCost } from '../../shared/cost';
import { dollars, money, plural } from '../../shared/format';
import { endsAtMs } from '../../shared/lot';
import type { Row } from '../logic/rows';
import { LocationText, TimeLeft } from './LotInfo';

interface Props {
  row: Row;
  currentTitle: string;
  selected?: boolean;
  showCondition?: boolean;
  onOpen: (lot: Lot) => void;
}

/** A matching listing in a lot's group or a closed lot's relisted items. */
export function ListingRow({ row, currentTitle, selected, showCondition = false, onOpen }: Props) {
  const { lot } = row;
  // Called directly (it has no hooks) so the row renders as its <li>.
  return ListingLine({
    price: lot.current_price,
    transferFee: row.transferFee,
    lotFee: row.lotFee,
    title: lot.title,
    currentTitle,
    condition: showCondition ? lot.condition.display_name : null,
    location: <LocationText row={row} />,
    bids: lot.bid_count,
    endsAt: endsAtMs(lot),
    selected,
    onOpen: () => onOpen(lot),
  });
}

/** One open listing: bid and total, the title where it differs, where, bids and time left. */
export function ListingLine(props: {
  price: number;
  transferFee?: number | undefined;
  lotFee?: number | undefined;
  title: string;
  currentTitle: string;
  condition?: string | null;
  location: ComponentChildren;
  bids: number;
  endsAt: number;
  selected?: boolean | undefined;
  onOpen: () => void;
}) {
  const { price, transferFee, lotFee, selected } = props;
  const selectedClass = selected ? 'on' : '';
  return (
    <li>
      <button
        type="button"
        class={selected == null ? undefined : selectedClass}
        aria-current={selected ? 'true' : undefined}
        onClick={props.onOpen}
      >
        <span class="price" title={costBreakdown(price, transferFee, lotFee)}>
          {dollars(price)}{' '}
          <span class="muted small">≈ {money(totalCost(price, transferFee, lotFee))}</span>
        </span>
        <span class="muted small">
          {props.title !== props.currentTitle && <span class="dupe-title">{props.title}</span>}
          {props.condition && <>{props.condition} · </>}
          {props.location} · {plural(props.bids, 'bid')}
        </span>
        <TimeLeft endsAt={props.endsAt} />
      </button>
    </li>
  );
}
