// The parts shared by the open-lot popup (LotModal) and the closed-lot popup on /closed: the box with
// its prev / next / close bar and keyboard shortcuts, the image gallery and the bid history.
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';

import { CDN } from '../../shared/constants';
import * as format from '../../shared/format';
import type { LotImage } from '../../shared/lot';
import { Icon } from './icons';

export function LotTitle({
  id,
  title,
  quantity,
}: {
  id: string;
  title: string;
  quantity: number | null | undefined;
}) {
  return (
    <h2 id={id}>
      {quantity != null && (
        <span class={`lot-quantity${quantity > 1 ? ' multi' : ''}`}>
          Qty {format.num(quantity)}
        </span>
      )}
      <span>{format.lotTitle(title)}</span>
    </h2>
  );
}

export interface LotPosition {
  index: number;
  total: number;
}

interface ShellProps {
  heading: ComponentChildren;
  /** Accessible label of the prev / next group. */
  navLabel: string;
  onClose: () => void;
  onPrev?: (() => void) | undefined;
  onNext?: (() => void) | undefined;
  position?: LotPosition | undefined;
  /**
   * Shift+← / Shift+→: step through the images by `delta`. Returns false when that doesn't apply,
   * so the arrow moves between lots instead.
   */
  onStepImage: (delta: number) => boolean;
  /** Ignore keys while this is true (e.g. another popup is open on top). */
  paused?: (() => boolean) | undefined;
  /** Ignore auto-repeat for the letter shortcuts (the arrows always repeat). */
  ignoreRepeat?: boolean | undefined;
  /** The lot on the site, opened in a new tab by `o`. */
  siteHref?: string | null | undefined;
  /** Further letter shortcuts, after the shared ones. */
  onKey?: ((e: KeyboardEvent) => void) | undefined;
  /** Extra action controls rendered in the sticky top bar before the close button. */
  barActions?: ComponentChildren;
  children: ComponentChildren;
}

const focusContent = (element: HTMLDivElement | null) => element?.focus({ preventScroll: true });

const isTyping = (target: EventTarget | null) =>
  target !== null &&
  'closest' in target &&
  typeof target.closest === 'function' &&
  Boolean(
    target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])'),
  );

/**
 * The lot popup's box: a bar with prev / next (and the position) and close, then `children`.
 * Handles ← / → and j / k to move between lots, Shift+← / Shift+→ for images and o to open the lot
 * on the site.
 */
export function LotDialogShell({
  heading,
  navLabel,
  onClose,
  onPrev,
  onNext,
  position,
  onStepImage,
  paused,
  ignoreRepeat = false,
  siteHref,
  onKey,
  barActions,
  children,
}: ShellProps) {
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing || e.defaultPrevented || paused?.()) {
      return;
    }
    if (isTyping(e.target)) {
      return;
    }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      const delta = e.key === 'ArrowLeft' ? -1 : 1;
      if (!e.shiftKey || !onStepImage(delta)) {
        (delta < 0 ? onPrev : onNext)?.();
      }
      return;
    }
    if (ignoreRepeat && e.repeat) {
      return;
    }
    if (e.key === 'j' && onNext) {
      e.preventDefault();
      onNext();
    } else if (e.key === 'k' && onPrev) {
      e.preventDefault();
      onPrev();
    } else if (e.key === 'o' && siteHref) {
      e.preventDefault();
      window.open(siteHref, '_blank', 'noopener');
    } else {
      onKey?.(e);
    }
  };
  const hasNav = Boolean(onPrev || onNext || position);
  return (
    <div class="modal" tabIndex={-1} ref={focusContent} onKeyDown={onKeyDown}>
      <div class="modal-bar">
        {hasNav && (
          <div class="modal-nav" role="group" aria-label={navLabel}>
            <button
              type="button"
              class="icon-btn"
              aria-label="Previous lot"
              title="Previous lot (←)"
              disabled={!onPrev}
              onClick={onPrev}
            >
              <Icon name="chevronLeft" size={22} />
            </button>
            {position && (
              <span class="modal-pos muted small">
                {format.num(position.index + 1)} / {format.num(position.total)}
              </span>
            )}
            <button
              type="button"
              class="icon-btn"
              aria-label="Next lot"
              title="Next lot (→)"
              disabled={!onNext}
              onClick={onNext}
            >
              <Icon name="chevronRight" size={22} />
            </button>
          </div>
        )}
        {heading}
        {barActions && <div class="modal-bar-actions">{barActions}</div>}
        <button type="button" class="icon-btn modal-close" aria-label="Close" onClick={onClose}>
          <Icon name="close" size={22} />
        </button>
      </div>
      {children}
    </div>
  );
}

/** The selected image of `count`, and stepping through them with wrap-around. */
export function useImageIndex(count: number) {
  const [index, setIndex] = useState(0);
  /** Move through the images by `delta`, wrapping around. */
  const step = (delta: number) => setIndex(i => (i + delta + count) % Math.max(count, 1));
  return { index, setIndex, step };
}

/**
 * A large image with prev / next buttons and a row of thumbnails; `fallback` shows when there is no
 * image.
 */
export function Gallery({
  images,
  index,
  onIndex,
  onStep,
  fallback,
}: {
  images: readonly LotImage[];
  index: number;
  onIndex: (index: number) => void;
  onStep: (delta: number) => void;
  fallback: ComponentChildren;
}) {
  const img = images[Math.min(index, images.length - 1)];
  return (
    <div class="gallery">
      <div class="gallery-main">
        {img ? <img fetchPriority="high" src={`${CDN}/${img.image_large}`} alt="" /> : fallback}
        {images.length > 1 && (
          <>
            <button
              type="button"
              class="icon-btn gal-prev"
              aria-label="Previous image"
              title="Previous image (Shift+←)"
              onClick={() => onStep(-1)}
            >
              <Icon name="chevronLeft" size={24} />
            </button>
            <button
              type="button"
              class="icon-btn gal-next"
              aria-label="Next image"
              title="Next image (Shift+→)"
              onClick={() => onStep(1)}
            >
              <Icon name="chevronRight" size={24} />
            </button>
          </>
        )}
      </div>
      {images.length > 1 && (
        <div class="thumbs">
          {images.map((im, i) => (
            <button
              key={im.position}
              type="button"
              class={i === index ? 'on' : ''}
              aria-label={`Image ${i + 1}`}
              onClick={() => onIndex(i)}
            >
              <img src={`${CDN}/${im.image_thumb}`} alt="" loading="lazy" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function LotSection({ title, children }: { title: string; children: ComponentChildren }) {
  return (
    <details class="lot-section">
      <summary class="collapse-head">
        {title}
        <Icon name="expandMore" size={18} />
      </summary>
      {children}
    </details>
  );
}

/** The bids on a lot, with yours marked. */
export function BidHistory({
  bids,
}: {
  bids: readonly { bidder_label: string; amount: number; is_you: boolean }[];
}) {
  if (!bids.length) {
    return null;
  }
  return (
    <div class="bid-history">
      <LotSection title="Bid history">
        <ol class="bids">
          {bids.map((b, i) => (
            <li key={`${b.bidder_label}:${b.amount}:${i}`} class={b.is_you ? 'you' : ''}>
              <span>{b.is_you ? 'You' : b.bidder_label}</span>
              <span>{format.dollars(b.amount)}</span>
            </li>
          ))}
        </ol>
      </LotSection>
    </div>
  );
}
