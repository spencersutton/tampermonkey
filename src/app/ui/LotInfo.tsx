// Small pieces of lot information shared by the cards, the lot popup and listing rows.
import * as format from '../../shared/format';
import { hasBidOn } from '../logic/bid';
import type { Row } from '../logic/rows';
import { timeLabel } from '../logic/util';
import { clock } from '../server/reactive';

/** Live countdown to a lot closing, highlighted in the last hour. */
export function TimeLeft({ endsAt, status }: { endsAt: number; status?: string | undefined }) {
  const now = clock();
  const { text, soon } = timeLabel(endsAt, now, status === 'live');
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
