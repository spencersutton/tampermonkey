import { canWatch, toggleWatch, watchPending } from '../server/watch';
import { Icon } from './icons';

/** Watchlist toggle for the lot popup; hidden when the lot can't be watched. */
export function WatchButton({ lot, onToggle }: { lot: Lot; onToggle?: (() => void) | undefined }) {
  const pending = watchPending(lot.id);
  if (!canWatch(lot)) {
    return null;
  }
  return (
    <button
      type="button"
      class="btn btn-text"
      aria-pressed={lot.is_watchlisted}
      title={lot.is_watchlisted ? 'Remove from watchlist (w)' : 'Add to watchlist (w)'}
      aria-keyshortcuts="w"
      disabled={pending}
      onClick={() => (onToggle ? onToggle() : void toggleWatch(lot.id))}
    >
      <Icon name={lot.is_watchlisted ? 'star' : 'starBorder'} />{' '}
      {lot.is_watchlisted ? 'Watchlisted' : 'Watch'}
    </button>
  );
}
