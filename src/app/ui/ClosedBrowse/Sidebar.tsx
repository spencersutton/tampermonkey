import { useState } from 'preact/hooks';

import type { ClosedBrowseFacets, ClosedFacet, SoldFilter } from '../../../shared/closed';
import * as format from '../../../shared/format';
import {
  CLOSED_DATE_RANGES,
  type ClosedBrowseFilters,
  type ClosedDateRange,
} from '../../logic/closedBrowse';
import { parseNum } from '../../logic/util';
import { NumberInput } from '../Sidebar/NumberInput';

function parseNonNegInt(text: string): number | null {
  const n = parseNum(text);
  return n == null ? null : Math.max(0, Math.floor(n));
}

function parsePct(text: string): number | null {
  const n = parseNum(text);
  return n == null ? null : Math.max(1, Math.min(1000, n));
}

const toggleInList = (list: string[], value: string): string[] =>
  list.includes(value) ? list.filter(x => x !== value) : [...list, value];

const SOLD_OPTIONS: { value: SoldFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'sold', label: 'Sold' },
  { value: 'unsold', label: 'Unsold' },
];

function ClosedFacetGroup(props: {
  title: string;
  facets: ClosedFacet[];
  selected: string[];
  onToggle: (value: string) => void;
  searchable?: boolean;
}) {
  const { title, facets, selected, onToggle, searchable } = props;
  const [find, setFind] = useState('');
  const [expanded, setExpanded] = useState(false);
  const INITIAL = 10;
  const q = find.trim().toLowerCase();
  const picked = facets.filter(f => selected.includes(f.value));
  const rest = facets.filter(
    f => !selected.includes(f.value) && (!q || f.label.toLowerCase().includes(q)),
  );
  const shown =
    !searchable || expanded || q ? rest : rest.slice(0, Math.max(0, INITIAL - picked.length));

  return (
    <div class="closed-facet-group">
      <h3>{title}</h3>
      {searchable && facets.length > INITIAL && (
        <input
          class="facet-find"
          type="search"
          placeholder={`Find ${title.toLowerCase()}`}
          aria-label={`Find ${title.toLowerCase()}`}
          value={find}
          onInput={e => setFind(e.currentTarget.value)}
        />
      )}
      {[...picked, ...shown].map(f => (
        <label key={f.value} class={`check ${f.count || selected.includes(f.value) ? '' : 'zero'}`}>
          <input
            type="checkbox"
            checked={selected.includes(f.value)}
            onChange={() => onToggle(f.value)}
          />
          <span>{f.label}</span>
          <span class="count">{format.num(f.count)}</span>
        </label>
      ))}
      {searchable && q && !rest.length && (
        <p class="muted small">
          No {title.toLowerCase()} match “{find.trim()}”.
        </p>
      )}
      {searchable && !q && rest.length > shown.length && (
        <button type="button" class="btn-text" onClick={() => setExpanded(true)}>
          Show {format.num(rest.length - shown.length)} more
        </button>
      )}
      {searchable && !q && expanded && rest.length > INITIAL && (
        <button type="button" class="btn-text" onClick={() => setExpanded(false)}>
          Show fewer
        </button>
      )}
    </div>
  );
}

/** The /closed page's filters: date range, outcome, prices and facet checklists. */
export function ClosedSidebar({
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
  return (
    <div class="sidebar-inner">
      <section class="panel">
        <div class="panel-head">
          <h2>Filters</h2>
          <button type="button" class="btn-text" onClick={onClear}>
            Clear
          </button>
        </div>

        <label class="field">
          <span>Closed within</span>
          <select
            value={filters.days}
            onChange={e => {
              const val: ClosedDateRange =
                CLOSED_DATE_RANGES.find(r => r.value === e.currentTarget.value)?.value ?? '';
              onChange({ days: val });
            }}
          >
            {CLOSED_DATE_RANGES.map(r => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </select>
        </label>

        <div class="field">
          <span>Outcome</span>
          <div class="mine-links" role="group" aria-label="Outcome">
            {SOLD_OPTIONS.map(o => (
              <button
                type="button"
                key={o.value}
                class={`btn-text ${filters.sold === o.value ? 'on' : ''}`}
                aria-pressed={filters.sold === o.value}
                onClick={() => onChange({ sold: o.value })}
              >
                {o.label}
              </button>
            ))}
          </div>
        </div>

        <label class="check">
          <input
            type="checkbox"
            checked={filters.includeUnconfirmed}
            onChange={() => onChange({ includeUnconfirmed: !filters.includeUnconfirmed })}
          />
          <span>Include removed / unconfirmed</span>
        </label>

        <div class="closed-facet-group">
          <h3>Price &amp; retail</h3>
          <div class="field-row">
            <NumberInput
              label="Min price"
              value={filters.priceMin}
              parse={parseNum}
              type="text"
              inputMode="decimal"
              placeholder="$"
              onChange={priceMin => onChange({ priceMin })}
            />
            <NumberInput
              label="Max price"
              value={filters.priceMax}
              parse={parseNum}
              type="text"
              inputMode="decimal"
              placeholder="$"
              onChange={priceMax => onChange({ priceMax })}
            />
          </div>
          <div class="field-row">
            <NumberInput
              label="Min retail"
              value={filters.retailMin}
              parse={parseNum}
              type="text"
              inputMode="decimal"
              placeholder="$"
              onChange={retailMin => onChange({ retailMin })}
            />
            <NumberInput
              label="Max % retail"
              value={filters.retailPctMax}
              parse={parsePct}
              type="text"
              inputMode="decimal"
              placeholder="%"
              onChange={retailPctMax => onChange({ retailPctMax })}
            />
          </div>
          <NumberInput
            label="Min bids"
            value={filters.minBids}
            parse={parseNonNegInt}
            type="text"
            inputMode="numeric"
            placeholder="0"
            onChange={minBids => onChange({ minBids })}
          />
        </div>

        {facets && facets.locations.length > 0 && (
          <ClosedFacetGroup
            title="Location"
            facets={facets.locations}
            selected={filters.locations}
            onToggle={v => onChange({ locations: toggleInList(filters.locations, v) })}
          />
        )}

        {facets && facets.conditions.length > 0 && (
          <ClosedFacetGroup
            title="Condition"
            facets={facets.conditions}
            selected={filters.conditions}
            onToggle={v => onChange({ conditions: toggleInList(filters.conditions, v) })}
          />
        )}

        {facets && facets.categories.length > 0 && (
          <ClosedFacetGroup
            title="Category"
            facets={facets.categories}
            selected={filters.categories}
            onToggle={v => onChange({ categories: toggleInList(filters.categories, v) })}
          />
        )}

        {facets && facets.brands.length > 0 && (
          <ClosedFacetGroup
            title="Brand"
            facets={facets.brands}
            selected={filters.brands}
            onToggle={v => onChange({ brands: toggleInList(filters.brands, v) })}
            searchable
          />
        )}
      </section>
    </div>
  );
}
