import { effect, signal } from '@preact/signals';

import { ms } from '../../shared/time';
import { gridEntries, onScreen, page, PAGE_SIZE } from './state';

/** How long scrolling must settle before the on-screen lots are published. */
const PUBLISH_DEBOUNCE = Duration.from({ milliseconds: 150 });

const nearby = new Map<Element, number[]>();
const visibility = new WeakMap<Element, (entry: IntersectionObserverEntry) => void>();
let cards: IntersectionObserver | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;

function lotIdsOf(element: Element): number[] {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const { lot, lots } = (element as HTMLElement).dataset;
  if (lots) {
    return lots
      .split(',')
      .map(Number)
      .filter(id => Number.isFinite(id));
  }
  const id = Number(lot);
  return Number.isFinite(id) ? [id] : [];
}

export function observeLot(
  element: HTMLElement | null,
  onChange: (entry: IntersectionObserverEntry) => void,
) {
  if (!element) {
    return;
  }
  cards ??= new IntersectionObserver(
    entries => {
      for (const entry of entries) {
        const notify = visibility.get(entry.target);
        if (!notify || !entry.target.isConnected) {
          continue;
        }
        notify(entry);
        if (entry.isIntersecting) {
          nearby.set(entry.target, lotIdsOf(entry.target));
        } else {
          nearby.delete(entry.target);
        }
      }
      publish();
    },
    { rootMargin: '600px 0px' },
  );
  visibility.set(element, onChange);
  cards.observe(element);
  return () => {
    visibility.delete(element);
    cards!.unobserve(element);
    nearby.delete(element);
    publish();
  };
}

function publish() {
  clearTimeout(timer);
  timer = setTimeout(() => {
    const ids = new Set<number>();
    for (const list of nearby.values()) {
      for (const id of list) {
        ids.add(id);
      }
    }
    onScreen.value = ids
      .values()
      .toArray()
      .toSorted((first, second) => first - second);
  }, ms(PUBLISH_DEBOUNCE));
}

const nearEnd = signal(false);
let endObserver: IntersectionObserver | undefined;

export function observeEnd(element: HTMLElement | null) {
  if (!element) {
    return;
  }
  endObserver ??= new IntersectionObserver(
    entries => {
      nearEnd.value = entries.some(entry => entry.isIntersecting);
    },
    { rootMargin: '0px 0px 1200px 0px' },
  );
  endObserver.observe(element);
  const dispose = effect(() => {
    const current = page.value;
    if (!nearEnd.value || current * PAGE_SIZE >= gridEntries.value.length) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      page.value = current + 1;
    });
    return () => cancelAnimationFrame(frame);
  });
  return () => {
    dispose();
    endObserver!.unobserve(element);
    nearEnd.value = false;
  };
}
