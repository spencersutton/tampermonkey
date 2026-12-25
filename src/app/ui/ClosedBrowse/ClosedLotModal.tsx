import { useEffect, useState } from 'preact/hooks';

import type { ClosedBrowseItem, ClosedLotDetailReply } from '../../../shared/closed';
import { CDN } from '../../../shared/constants';
import { DEFAULT_LOT_FEE, retailBreakdown, retailWithTax } from '../../../shared/cost';
import * as format from '../../../shared/format';
import { lotHref } from '../../../shared/keys';
import { cleanDescription } from '../../logic/catalog';
import {
  closedItemBadge,
  closedItemTransferFee,
  closedLargeImagePath,
  closedRetailPct,
  closedTypeQuery,
} from '../../logic/closedBrowse';
import { errorMessage } from '../../logic/util';
import { fetchClosedLotDetail, fetchLotDetail, saveLotInfo } from '../../server/api';
import type { LotDetail } from '../../types';
import { BrandModelList } from '../Brands';
import { EstimatedTotal } from '../CostLine';
import { Dialog } from '../Dialog';
import { Icon } from '../icons';
import {
  BidHistory,
  Gallery,
  LotDialogShell,
  LotSection,
  LotTitle,
  useImageIndex,
  type LotPosition,
} from '../LotDialog';
import { LotInfoEditor } from '../LotInfoEditor';
import { ItemReviewBadge } from '../ReviewScore';
import { formatClosedDate } from './text';

interface Props {
  lotId: number;
  initial: ClosedBrowseItem | null;
  pickup: string;
  brandSuggestions?: readonly string[] | undefined;
  onClose: () => void;
  onSelectLot: (id: number) => void;
  onFilterBrand: (brand: string) => void;
  onSearchQuery: (q: string) => void;
  onUpdated?:
    | ((id: number, update: { title: string; brand: string | null; model: string | null }) => void)
    | undefined;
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
  brandSuggestions,
  onClose,
  onSelectLot,
  onFilterBrand,
  onSearchQuery,
  onUpdated,
  onPrev,
  onNext,
  position,
}: Props) {
  const [reply, setReply] = useState<ClosedLotDetailReply | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [siteDetail, setSiteDetail] = useState<LotDetail | null>(null);
  const [fallbackImgFailed, setFallbackImgFailed] = useState(false);
  const [editing, setEditing] = useState(false);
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
  const hasGallery = images.length > 0 || fallbackLarge !== null;

  const now = Date.now();
  const badge = lot ? closedItemBadge(lot, now) : null;
  const fee = lot ? closedItemTransferFee(lot.location, pickup) : 0;
  const lotFee = lot?.lotFee ?? DEFAULT_LOT_FEE;
  const pct = lot ? closedRetailPct(lot.price, lot.retail) : null;
  const description = lot?.description ? cleanDescription(lot.description) : '';
  let priceLabel = 'Unsold';
  if (badge === 'removed') {
    priceLabel = 'Last seen before removal';
  } else if (badge === 'pending') {
    priceLabel = 'Last seen (unconfirmed)';
  } else if (lot?.sold) {
    priceLabel = 'Final price';
  }

  return (
    <>
      <LotDialogShell
        navLabel="Browse closed lots"
        heading={
          lot && <LotTitle id="closed-lot-title" title={lot.title} quantity={lot.quantity} />
        }
        onClose={onClose}
        onPrev={onPrev}
        onNext={onNext}
        position={position}
        paused={() => editing}
        onStepImage={delta => {
          if (images.length <= 1) {
            return false;
          }
          gallery.step(delta);
          return true;
        }}
        siteHref={lot?.auctionPeriod ? lotHref(lot.auctionPeriod, lot.id) : null}
        onKey={e => {
          if (e.key === 'e' && lot) {
            e.preventDefault();
            setEditing(true);
          }
        }}
        barActions={
          lot && (
            <button
              type="button"
              class="btn btn-text"
              title="Edit brand, model & title (e)"
              aria-keyshortcuts="e"
              onClick={() => setEditing(true)}
            >
              <Icon name="edit" size={16} /> Edit
            </button>
          )
        }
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
          <div class={hasGallery ? 'modal-grid' : 'closed-modal-single'}>
            {hasGallery && (
              <Gallery
                images={images}
                index={gallery.index}
                onIndex={gallery.setIndex}
                onStep={gallery.step}
                fallback={
                  fallbackLarge && (
                    <img
                      src={`${CDN}/${fallbackLarge}`}
                      alt=""
                      onError={() => setFallbackImgFailed(true)}
                    />
                  )
                }
              />
            )}

            <div class="modal-info">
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
              <BrandModelList
                brand={lot.brand}
                model={lot.model}
                title={lot.title}
                brandLink={brand => (
                  <button type="button" class="link-button" onClick={() => onFilterBrand(brand)}>
                    {brand}
                  </button>
                )}
                modelLink={model => (
                  <button
                    type="button"
                    class="link-button"
                    onClick={() => onSearchQuery([lot.brand, model].filter(Boolean).join(' '))}
                  >
                    {model}
                  </button>
                )}
              />
              <ItemReviewBadge
                lotId={lot.id}
                brand={lot.brand}
                model={lot.model}
                title={lot.title}
              />

              <div class="card-meta">
                {lot.location && <span>{lot.location}</span>}
                {lot.condition && <span>{lot.condition}</span>}
                {(lot.categoryLabel || lot.category) && (
                  <span>{lot.categoryLabel || lot.category}</span>
                )}
                <span>ID #{lot.id}</span>
                {lot.itemType && (
                  <span>
                    <button
                      type="button"
                      class="link-button"
                      onClick={() => onSearchQuery(closedTypeQuery(lot.itemType!))}
                    >
                      {lot.itemType}
                    </button>
                  </span>
                )}
              </div>

              <div class="modal-price">
                <div>
                  <div class="price big">{lot.price != null ? format.dollars(lot.price) : '—'}</div>
                  <div class="muted small">
                    {priceLabel}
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
                {lot.retail != null && lot.retail > 0 && (
                  <span class="muted small" title={retailBreakdown(lot.retail)}>
                    Retail {format.money(retailWithTax(lot.retail))}
                    {pct != null && ` (${Math.round(pct * 100)}%)`}
                  </span>
                )}
                {lot.auctionPeriod && (
                  <a
                    class="btn btn-text"
                    href={lotHref(lot.auctionPeriod, lot.id)}
                    target="_blank"
                    rel="noopener"
                    title="Open on Triangle Liquidators (o)"
                  >
                    Open on Triangle Liquidators <Icon name="open" size={16} />
                  </a>
                )}
              </div>

              {reply && reply.openMatches.length > 0 && (
                <LotSection
                  title={`Open listings right now (${format.num(reply.openMatches.length)})`}
                >
                  <ol class="dupes">
                    {reply.openMatches.map(m => (
                      <li key={m.id} class="closed-open-match">
                        <a href={`/?lot=${m.id}`} class="closed-open-match-link">
                          {m.thumb ? (
                            <img src={`${CDN}/${m.thumb}`} alt="" loading="lazy" />
                          ) : (
                            <span class="noimg" />
                          )}
                          <span class="closed-open-match-info">
                            <strong>{format.lotTitle(m.title)}</strong>
                            <span class="muted small">
                              {m.condition} · {m.location} · {format.plural(m.bidCount, 'bid')} ·
                              ends {format.shortTime(m.endsAt)}
                            </span>
                          </span>
                          <span class="price">{format.dollars(m.price)}</span>
                        </a>
                      </li>
                    ))}
                  </ol>
                </LotSection>
              )}

              {reply && reply.otherCloses.length > 0 && (
                <LotSection
                  title={`Other closed sales of this item (${format.num(reply.otherCloses.length)})`}
                >
                  <ol class="closed-other-list">
                    {reply.otherCloses.map(c => {
                      const otherBadge = closedItemBadge(c, now);
                      let otherPrice = 'Unsold';
                      if (otherBadge === 'removed') {
                        otherPrice =
                          c.price != null ? `${format.dollars(c.price)} (removed)` : 'Removed';
                      } else if (c.sold && c.price != null) {
                        otherPrice = format.dollars(c.price);
                      }
                      return (
                        <li key={c.id} class="closed-other-item">
                          <button
                            type="button"
                            class="link-button"
                            onClick={() => onSelectLot(c.id)}
                          >
                            {c.endsAt != null ? formatClosedDate(c.endsAt) : `#${c.id}`}
                          </button>
                          <span class="muted small">
                            {c.condition ?? ''}
                            {c.location ? ` · ${c.location}` : ''}
                          </span>
                          <span class={otherBadge === 'removed' ? 'muted small' : 'price'}>
                            {otherPrice}
                          </span>
                        </li>
                      );
                    })}
                  </ol>
                </LotSection>
              )}
            </div>
            {description && (
              <div class="modal-details">
                <h3>Description</h3>
                <div class="description">{description}</div>
              </div>
            )}
            {siteDetail && <BidHistory bids={siteDetail.bid_history} />}
          </div>
        )}
      </LotDialogShell>
      {editing && lot && (
        <LotInfoEditor
          key={lot.id}
          title={lot.title}
          brand={lot.brand}
          model={lot.model}
          brandSuggestions={brandSuggestions}
          onSave={async (nextTitle, nextBrand, nextModel) => {
            const saved = await saveLotInfo(lot.id, nextTitle, nextBrand, nextModel);
            setReply(prev =>
              prev
                ? {
                    ...prev,
                    lot: {
                      ...prev.lot,
                      title: saved.title,
                      brand: saved.brand,
                      model: saved.model,
                    },
                  }
                : prev,
            );
            onUpdated?.(lot.id, { title: saved.title, brand: saved.brand, model: saved.model });
            return saved;
          }}
          onClose={() => setEditing(false)}
        />
      )}
    </>
  );
}
