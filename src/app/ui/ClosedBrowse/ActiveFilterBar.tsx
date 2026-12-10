import type { ClosedBrowseFacets } from '../../../shared/closed';
import * as format from '../../../shared/format';
import { CLOSED_DATE_RANGES, type ClosedBrowseFilters } from '../../logic/closedBrowse';
import { Icon } from '../icons';

/** The active /closed filters as removable chips. */
export function ActiveFilterBar({
  filters,
  facets,
  onChange,
  onClear,
}: {
  filters: ClosedBrowseFilters;
  facets: ClosedBrowseFacets | null;
  onChange: (patch: Partial<ClosedBrowseFilters>) => void;
  onClear: () => void;
}) {
  const chips: { key: string; label: string; remove: () => void }[] = [];
  if (filters.q.trim()) {
    chips.push({
      key: 'q',
      label: `Search: “${filters.q.trim()}”${filters.searchDescriptions ? ' (+desc)' : ''}`,
      remove: () => onChange({ q: '' }),
    });
  }
  if (filters.days) {
    const label = CLOSED_DATE_RANGES.find(r => r.value === filters.days)?.label ?? filters.days;
    chips.push({ key: 'days', label, remove: () => onChange({ days: '' }) });
  }
  if (filters.sold !== 'all') {
    chips.push({
      key: 'sold',
      label: filters.sold === 'sold' ? 'Sold only' : 'Unsold only',
      remove: () => onChange({ sold: 'all' }),
    });
  }
  if (filters.includeUnconfirmed) {
    chips.push({
      key: 'includeUnconfirmed',
      label: 'Including removed / unconfirmed',
      remove: () => onChange({ includeUnconfirmed: false }),
    });
  }
  if (filters.priceMin != null) {
    chips.push({
      key: 'priceMin',
      label: `Min ${format.dollars(filters.priceMin)}`,
      remove: () => onChange({ priceMin: null }),
    });
  }
  if (filters.priceMax != null) {
    chips.push({
      key: 'priceMax',
      label: `Max ${format.dollars(filters.priceMax)}`,
      remove: () => onChange({ priceMax: null }),
    });
  }
  if (filters.retailMin != null) {
    chips.push({
      key: 'retailMin',
      label: `Retail ≥ ${format.dollars(filters.retailMin)}`,
      remove: () => onChange({ retailMin: null }),
    });
  }
  if (filters.retailPctMax != null) {
    chips.push({
      key: 'retailPctMax',
      label: `≤ ${filters.retailPctMax}% of retail`,
      remove: () => onChange({ retailPctMax: null }),
    });
  }
  if (filters.minBids != null) {
    chips.push({
      key: 'minBids',
      label: `≥ ${format.plural(filters.minBids, 'bid')}`,
      remove: () => onChange({ minBids: null }),
    });
  }
  for (const v of filters.locations) {
    chips.push({
      key: `loc:${v}`,
      label: v,
      remove: () => onChange({ locations: filters.locations.filter(x => x !== v) }),
    });
  }
  for (const v of filters.conditions) {
    chips.push({
      key: `cond:${v}`,
      label: v,
      remove: () => onChange({ conditions: filters.conditions.filter(x => x !== v) }),
    });
  }
  for (const v of filters.categories) {
    const label = facets?.categories.find(f => f.value === v)?.label ?? v;
    chips.push({
      key: `cat:${v}`,
      label,
      remove: () => onChange({ categories: filters.categories.filter(x => x !== v) }),
    });
  }
  for (const v of filters.brands) {
    const label = facets?.brands.find(f => f.value === v)?.label ?? v;
    chips.push({
      key: `brand:${v}`,
      label: `Brand: ${label}`,
      remove: () => onChange({ brands: filters.brands.filter(x => x !== v) }),
    });
  }
  if (!chips.length) {
    return null;
  }
  return (
    <div class="refinements" aria-label="Active filters">
      <div class="chips">
        {chips.map(c => (
          <button
            key={c.key}
            type="button"
            class="chip"
            onClick={c.remove}
            title={`Remove ${c.label}`}
          >
            <span>{c.label}</span>
            <Icon name="close" size={14} />
          </button>
        ))}
        {chips.length > 1 && (
          <button type="button" class="btn-text small" onClick={onClear}>
            Clear all
          </button>
        )}
      </div>
    </div>
  );
}
