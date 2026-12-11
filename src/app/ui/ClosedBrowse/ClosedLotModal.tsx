import { useEffect, useState } from 'preact/hooks';

import type { ClosedBrowseItem, ClosedLotDetailReply } from '../../../shared/closed';
import { CDN } from '../../../shared/constants';
import { DEFAULT_LOT_FEE } from '../../../shared/cost';
import * as format from '../../../shared/format';
import { lotHref } from '../../../shared/keys';
import { cleanDescription } from '../../logic/catalog';
import {
  closedItemBadge,
  closedItemTransferFee,
  closedLargeImagePath,
  closedRetailPct,
} from '../../logic/closedBrowse';
import { errorMessage } from '../../logic/util';
import { fetchClosedLotDetail, fetchLotDetail } from '../../server/api';
import type { LotDetail, PastCloseDetail } from '../../types';
import { EstimatedTotal } from '../CostLine';
import { Dialog } from '../Dialog';
import { Icon } from '../icons';
import { ListingLine } from '../ListingRow';
import { BidHistory, Gallery, LotDialogShell, useImageIndex, type LotPosition } from '../LotDialog';
import { PastCloseList } from '../PastCloses';
import {
  ClosedBrandModel,
  ClosedItemType,
  ClosedLocation,
  closedPriceLabel,
  ClosedRetail,
  ClosedStatusPill,
  type ClosedLotActions,
} from './Results';
import { formatClosedDate, MarkTerms } from './text';

interface Props {
  lotId: number;
  initial: ClosedBrowseItem | null;
  pickup: string;
  onClose: () => void;
  highlightRe: RegExp | null;
  onSelectLot: (id: number) => void;
  actions: ClosedLotActions;
  onPrev?: (() => void) | undefined;
  onNext?: (() => void) | undefined;
  position?: LotPosition | undefined;
}

/** Popup with a closed lot's saved details, its other closes and open relistings. */
export function ClosedLotModal(props: Props) {
  return (
    <Dialog onClose={props.onClose} aria-labelledby="closed-lot-title">
      <ClosedLotModalContent key={props.lotId} {...props} />
    </Dialog>
  );
}

function ClosedLotModalContent({
  lotId,
  initial,
  pickup,
  onClose,
  highlightRe,
  onSelectLot,
  actions,
  onPrev,
  onNext,
  position,
}: Props) {
  const [reply, setReply] = useState<ClosedLotDetailReply | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [siteDetail, setSiteDetail] = useState<LotDetail | null>(null);
  const [fallbackImgFailed, setFallbackImgFailed] = useState(false);
  const images = siteDetail?.images ?? [];
  const gallery = useImageIndex(images.length);

  useEffect(() => {
    const ac = new AbortController();
    setReply(null);
    setLoadError(null);
    setSiteDetail(null);
    gallery.setIndex(0);
    setFallbackImgFailed(false);
    fetchClosedLotDetail(lotId, ac.signal).then(
      data => {
        if (!ac.signal.aborted) {
          setReply(data);
        }
      },
      e => {
        if (!ac.signal.aborted) {
          setLoadError(errorMessage(e) || String(e));
        }
      },
    );
    return () => ac.abort();
  }, [lotId]);

  const lot = reply?.lot ?? initial;
  const auctionPeriod = lot?.auctionPeriod ?? null;

  // Opportunistically fetch images & bid history from the site if still hosted.
  useEffect(() => {
    if (!auctionPeriod) {
      return;
    }
    const ac = new AbortController();
    fetchLotDetail(auctionPeriod, lotId, ac.signal).then(
      d => {
        if (!ac.signal.aborted) {
          setSiteDetail(d);
        }
      },
      () => {
        // Older closed lots routinely 404 on the site; saved DB details remain shown.
      },
    );
    return () => ac.abort();
  }, [lotId, auctionPeriod]);

  const fallbackLarge = lot && !fallbackImgFailed ? closedLargeImagePath(lot) : null;

  const now = Date.now();
  const badge = lot ? closedItemBadge(lot, now) : null;
  const fee = lot ? closedItemTransferFee(lot.location, pickup) : 0;
  const lotFee = lot?.lotFee ?? DEFAULT_LOT_FEE;
  const pct = lot ? closedRetailPct(lot.price, lot.retail) : null;
  const description = lot?.description ? cleanDescription(lot.description) : '';
  const siteHref = lot?.auctionPeriod ? lotHref(lot.auctionPeriod, lot.id) : null;

  return (
    <LotDialogShell
      navLabel="Browse closed lots"
      onClose={onClose}
      onPrev={onPrev}
      onNext={onNext}
      position={position}
      onStepImage={delta => {
        if (images.length <= 1) {
          return false;
        }
        gallery.step(delta);
        return true;
      }}
      ignoreRepeat
      siteHref={siteHref}
    >
      {loadError && !lot && (
        <div class="closed-modal-single">
          <p class="error">
            Couldn’t load closed lot #{lotId}: {loadError}
          </p>
        </div>
      )}
      {!lot && !loadError && (
        <div class="closed-modal-single">
          <p class="muted">Loading closed lot…</p>
        </div>
      )}

      {lot && (
        <div class="modal-grid">
          <Gallery
            images={images}
            index={gallery.index}
            onIndex={gallery.setIndex}
            onStep={gallery.step}
            fallback={
              fallbackLarge ? (
                <img
                  src={`${CDN}/${fallbackLarge}`}
                  alt=""
                  onError={() => setFallbackImgFailed(true)}
                />
              ) : (
                <span class="noimg">No image</span>
              )
            }
          />

          <div class="modal-info">
            <h2 id="closed-lot-title">{lot.title}</h2>
            {badge === 'removed' && (
              <p class="notice closed-notice-removed">
                Removed from Triangle Liquidators before a final closing result was recorded. The
                price shown is the last bid seen before it disappeared.
              </p>
            )}
            {badge === 'pending' && (
              <p class="notice">
                Final closing result hasn’t been confirmed from Triangle Liquidators yet.
              </p>
            )}
            <ClosedBrandModel item={lot} actions={actions} />
            <div class="card-meta">
              {lot.location && <ClosedLocation location={lot.location} fee={fee} />}
              {lot.condition && <span>{lot.condition}</span>}
              {lot.category && (
                <span>
                  <button
                    type="button"
                    class="btn-text category-only"
                    title={`Show only ${lot.categoryLabel || lot.category}`}
                    onClick={() => actions.onCategory(lot.category!)}
                  >
                    {lot.categoryLabel || lot.category}
                  </button>
                </span>
              )}
              <span>ID #{lot.id}</span>
              {lot.quantity != null && <span>Qty {format.num(lot.quantity)}</span>}
            </div>
            {lot.itemType && <ClosedItemType type={lot.itemType} onSearch={actions.onSearch} />}
            <div class="modal-price">
              <div>
                <div class="price big">{lot.price != null ? format.dollars(lot.price) : '—'}</div>
                <div class="muted small">
                  {closedPriceLabel(lot, badge)}
                  {lot.bidCount != null && ` · ${format.plural(lot.bidCount, 'bid')}`}
                </div>
              </div>
              {lot.price != null && lot.sold && badge !== 'removed' && (
                <EstimatedTotal price={lot.price} transferFee={fee} lotFee={lotFee} />
              )}
              {lot.endsAt != null && (
                <div>
                  <div class="big">{formatClosedDate(lot.endsAt)}</div>
                  <div class="muted small">
                    {badge === 'removed' ? 'Scheduled · ' : ''}
                    {format.dateTime(lot.endsAt)}
                  </div>
                </div>
              )}
            </div>
            <div class="row-gap">
              <ClosedStatusPill item={lot} badge={badge} />
              <span class="muted small">
                <ClosedRetail retail={lot.retail} pct={pct} />
              </span>
            </div>
            {siteHref && (
              <div class="row-gap">
                <a
                  class="btn btn-text"
                  href={siteHref}
                  target="_blank"
                  rel="noopener"
                  title="Open on Triangle Liquidators (o)"
                  aria-keyshortcuts="o"
                >
                  Open on Triangle Liquidators <Icon name="open" size={16} />
                </a>
              </div>
            )}

            {reply && reply.openMatches.length > 0 && (
              <div>
                <h3>{format.plural(reply.openMatches.length, 'listing')} open now</h3>
                <ol class="dupes">
                  {reply.openMatches.map(m => (
                    <ListingLine
                      key={m.id}
                      price={m.price}
                      transferFee={closedItemTransferFee(m.location, pickup)}
                      title={m.title}
                      currentTitle={lot.title}
                      condition={m.condition}
                      location={m.location}
                      bids={m.bidCount}
                      endsAt={m.endsAt}
                      onOpen={() => location.assign(`/?lot=${m.id}`)}
                    />
                  ))}
                </ol>
              </div>
            )}

            {description && (
              <div class="description">
                <MarkTerms text={description} regex={highlightRe} />
              </div>
            )}

            {reply && reply.otherCloses.length > 0 && (
              <div>
                <h3>Closed before ({format.num(reply.otherCloses.length)})</h3>
                <PastCloseList
                  closes={reply.otherCloses.map(pastCloseOf)}
                  currentTitle={lot.title}
                  onOpen={onSelectLot}
                />
              </div>
            )}

            {siteDetail && <BidHistory bids={siteDetail.bid_history} />}
          </div>
        </div>
      )}
    </LotDialogShell>
  );
}

/** Another close of the item as the open lot popup's "Closed before" list has it. */
const pastCloseOf = (c: ClosedBrowseItem): PastCloseDetail => ({
  id: c.id,
  title: c.title,
  auctionPeriod: c.auctionPeriod ?? '',
  price: c.price ?? 0,
  endsAt: c.endsAt ?? 0,
  condition: c.condition,
  location: c.location,
  category: c.category,
  retail: c.retail,
  bidCount: c.bidCount ?? 0,
  sold: c.sold && c.price != null,
  final: c.finalStatus === 'final',
});
