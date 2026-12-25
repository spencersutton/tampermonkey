// Item review score badges for lot popups (on-demand lookup) and cards (read-only cache).
import { useEffect, useState } from 'preact/hooks';

import { formatReviewCount, formatReviewSource, reviewKeyForItem } from '../../shared/reviews';
import { lotBrands, lotModels } from '../server/catalog';
import {
  amazonBridgeReady,
  ensureLotReview,
  getAmazonUrl,
  getReview,
  retryAmazonReview,
  reviewsEnabled,
  reviewStatus,
  taggedAmazonUrl,
} from '../server/reviews';
import { Icon } from './icons';

/** Modal review score line: fetches on demand when details are opened for an item with a model. */
export function ItemReviewBadge({
  lotId,
  brand,
  model,
  title,
}: {
  lotId: number;
  brand: string | null;
  model: string | null;
  title: string;
}) {
  const key = reviewKeyForItem(brand, model);
  const review = getReview(brand, model);
  const amazonUrl = getAmazonUrl(brand, model);
  const enabled = reviewsEnabled.value;
  const bridgeReady = amazonBridgeReady.value;
  const status = key ? (reviewStatus.value.get(key) ?? 'idle') : 'idle';
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!key || review || (!enabled && !amazonUrl)) {
      setLoading(false);
      return;
    }
    const ac = new AbortController();
    setLoading(true);
    ensureLotReview({ lotId, brand, model, title }, ac.signal)
      .catch(() => {
        // Ignore transient lookup failures in the UI.
      })
      .finally(() => {
        if (!ac.signal.aborted) {
          setLoading(false);
        }
      });
    return () => ac.abort();
  }, [lotId, key, enabled, Boolean(review), amazonUrl, bridgeReady]);

  if (review) {
    const sourceLabel = formatReviewSource(review.source);
    const count =
      review.reviewCount != null ? ` (${review.reviewCount.toLocaleString('en-US')})` : '';
    const tooltip = [
      `${review.rating.toFixed(1)} out of 5 on ${sourceLabel}${count}`,
      review.matchedTitle,
    ]
      .filter(Boolean)
      .join('\n');
    return (
      <div class="review-score">
        <a href={review.url} target="_blank" rel="noopener" title={tooltip}>
          <span class="review-stars" aria-hidden="true">
            ★
          </span>{' '}
          <strong>{review.rating.toFixed(1)}</strong>
          {count && <span class="review-count">{count}</span>}
          <span class="review-source"> · {sourceLabel}</span>
          <Icon name="open" size={13} />
        </a>
      </div>
    );
  }
  if (status === 'checking-amazon') {
    return <div class="review-score muted small">Checking Amazon reviews…</div>;
  }
  if (loading || status === 'checking') {
    return <div class="review-score muted small">Checking reviews…</div>;
  }
  if (amazonUrl) {
    return (
      <div class="review-score">
        <a
          href={taggedAmazonUrl(amazonUrl, brand, model)}
          target="_blank"
          rel="noopener"
          title="Open on Amazon (with the TLX Amazon userscript installed, opening captures the review score automatically)"
        >
          <span class="review-source">
            {status === 'amazon-failed'
              ? 'No Amazon rating read · Open on Amazon'
              : 'Check reviews on Amazon'}
          </span>
          <Icon name="open" size={13} />
        </a>
        {bridgeReady && (
          <>
            {' · '}
            <button
              type="button"
              class="btn-text small"
              onClick={() => {
                void retryAmazonReview({ brand, model }, amazonUrl);
              }}
            >
              Retry
            </button>
          </>
        )}
      </div>
    );
  }
  return null;
}

/** Card review pill: read-only from the cached reviews map (never triggers a network lookup). */
export function CardReviewBadge({ id }: { id: number }) {
  const brand = lotBrands.value.get(id) ?? null;
  const model = lotModels.value.get(id) ?? null;
  const review = getReview(brand, model);
  if (!review) {
    return null;
  }
  const sourceLabel = formatReviewSource(review.source);
  const count = review.reviewCount != null ? ` (${formatReviewCount(review.reviewCount)})` : '';
  const tooltip = [
    `${review.rating.toFixed(1)} out of 5 on ${sourceLabel}${review.reviewCount != null ? ` (${review.reviewCount.toLocaleString('en-US')} reviews)` : ''}`,
    review.matchedTitle,
  ]
    .filter(Boolean)
    .join('\n');
  return (
    <a
      class="card-review"
      href={review.url}
      target="_blank"
      rel="noopener"
      title={tooltip}
      onClick={e => e.stopPropagation()}
    >
      <span class="review-stars" aria-hidden="true">
        ★
      </span>{' '}
      {review.rating.toFixed(1)}
      {count}
    </a>
  );
}
