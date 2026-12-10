import { CDN } from '../../shared/constants';
import * as format from '../../shared/format';
import { lotHref } from '../../shared/keys';
import { endsAtMs } from '../../shared/lot';
import { openSimilarLots } from '../logic/catalog';
import { getLot } from '../server/catalog';
import { clock, EVERY_30_SECONDS } from '../server/reactive';
import { openHandler } from './dom';
import { TimeLeft } from './LotInfo';

/**
 * The site's "Similar Auctions" for this lot that are still open, with the catalog's copy where it
 * has one (fresher price). A lot in the catalog opens here; any other opens on the site.
 */
export function Similar({
  lots,
  current,
  onOpen,
}: {
  lots: Lot[];
  current: Lot;
  onOpen: (lot: Lot) => void;
}) {
  const now = clock(EVERY_30_SECONDS);
  const open = openSimilarLots(lots, current.id, getLot, now);
  if (!open.length) {
    return null;
  }
  return (
    <div>
      <h3>Similar auctions</h3>
      <ol class="similar">
        {open.map(l => {
          const img = l.images[0];
          const inCatalog = getLot(l.id) != null;
          let thumb = <span class="noimg" />;
          if (img) {
            thumb = <img src={`${CDN}/${img.image_thumb}`} alt="" loading="lazy" />;
          }
          return (
            <li>
              <a
                href={lotHref(l.auction_period, l.id)}
                target="_blank"
                rel="noopener"
                title={l.title}
                onClick={inCatalog ? openHandler(() => onOpen(getLot(l.id)!)) : undefined}
              >
                <span class="similar-img">{thumb}</span>
                <span class="similar-title">{l.title}</span>
                <span class="similar-meta">
                  <span class="price">{format.dollars(l.current_price)}</span>
                  <TimeLeft endsAt={endsAtMs(l)} />
                </span>
              </a>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
