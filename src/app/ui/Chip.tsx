import { Icon } from './icons';

/** A removable filter chip above the results (catalog and /closed). */
export function Chip({
  label,
  title,
  onRemove,
}: {
  label: string;
  title?: string;
  onRemove: () => void;
}) {
  return (
    <button
      type="button"
      class="chip"
      title={title ?? `Remove filter: ${label}`}
      onClick={onRemove}
    >
      <span>{label}</span>
      <Icon name="close" size={14} />
    </button>
  );
}
