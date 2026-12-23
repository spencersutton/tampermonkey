import { costBreakdown } from '../../shared/cost';
import { dollars, lotTitle, money, plural } from '../../shared/format';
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
  const title = lotTitle(lot.title);
  const selectedClass = selected ? 'on' : '';
  return (
    <li>
      <button
        type="button"
        class={selected == null ? undefined : selectedClass}
        aria-current={selected ? 'true' : undefined}
        onClick={() => onOpen(lot)}
      >
        <span class="price" title={costBreakdown(lot.current_price, row.transferFee, row.lotFee)}>
          {dollars(lot.current_price)} <span class="muted small">≈ {money(row.total)}</span>
        </span>
        <span class="muted small">
          {title !== lotTitle(currentTitle) && <span class="dupe-title">{title}</span>}
          {showCondition && <>{lot.condition.display_name} · </>}
          <LocationText row={row} /> · {plural(lot.bid_count, 'bid')}
        </span>
        <TimeLeft endsAt={endsAtMs(lot)} status={lot.status} />
      </button>
    </li>
  );
}
