// oxlint-disable typescript/no-unsafe-type-assertion
import { useState } from 'preact/hooks';

import * as format from '../../../shared/format';
import { KEYS } from '../../../shared/keys';
import { CATEGORY_MENU_COLLAPSE_ID } from '../../logic/categories';
import { PRICE_BUCKETS, type Facet, type Facets } from '../../logic/facets';
import { parseNum } from '../../logic/util';
import { DEFAULT_VIEW, ENDING, MINE, type ViewState } from '../../logic/viewState';
import { siteConditions } from '../../server/conditions';
import { getSetting, useSetting } from '../../server/settings';
import { hasModifierKey } from '../dom';
import { Icon } from '../icons';
import { closed, modalActions, openClosed, setView, toggleHideItemType } from '../state';
import { CategoryTree } from './CategoryTree';
import { CollapseRail, Collapsible } from './Collapsible';
import { NumberInput } from './NumberInput';

/** A checkbox per facet value with its lot count; checking none means no filter. */
function CheckList<T>(props: {
  facets: Facet<T>[];
  selected: T[];
  onChange: (next: T[]) => void;
  titleOf?: (v: T) => string | undefined;
  onHide?: ((v: T, e?: MouseEvent) => void) | undefined;
}) {
  const { facets, selected, onChange, titleOf, onHide } = props;
  const toggle = (v: T) =>
    onChange(selected.includes(v) ? selected.filter(x => x !== v) : [...selected, v]);
  return (
    <>
      {facets.map(f => {
        const zero = f.count || selected.includes(f.value) ? '' : 'zero';
        if (onHide) {
          return (
            <div class={`check-row ${zero}`}>
              <label class="check" title={titleOf?.(f.value)}>
                <input
                  type="checkbox"
                  checked={selected.includes(f.value)}
                  onChange={() => toggle(f.value)}
                />
                <span>{f.label}</span>
              </label>
              <button
                type="button"
                class="icon-btn facet-hide"
                title={`Hide item type: ${f.label} (hold modifier key for this search only)`}
                aria-label={`Hide item type: ${f.label}`}
                onClick={e => onHide(f.value, e)}
              >
                <Icon name="visibilityOff" size={14} />
              </button>
              <span class="count">{format.num(f.count)}</span>
            </div>
          );
        }
        return (
          <label class={`check ${zero}`} title={titleOf?.(f.value)}>
            <input
              type="checkbox"
              checked={selected.includes(f.value)}
              onChange={() => toggle(f.value)}
            />
            <span>{f.label}</span>
            <span class="count">{format.num(f.count)}</span>
          </label>
        );
      })}
    </>
  );
}

/** The pickup choice for lots available at my pickup location (no location name looks like it). */
const REACHABLE = ':reachable';
/** Prefix of the choice for one location's lots that can't be transferred to my pickup location. */
const PICKUP_ONLY = ':pickup-only:';

/**
 * Where I can collect a lot, as one choice with its count: anywhere, available at my pickup
 * location (there already, or transferable to it for the fee), or at one location only.
 */
function PickupChoice({
  view,
  facets,
  pickup,
}: {
  view: ViewState;
  facets: Facets;
  pickup: string;
}) {
  let current = view.locations[0] ?? '';
  if (view.reachable) {
    current = REACHABLE;
  } else if (view.pickupOnly) {
    current = PICKUP_ONLY + current;
  }
  const choices = [
    { value: '', label: 'Anywhere', count: facets.pickup.anywhere },
    { value: REACHABLE, label: `Can pick up at ${pickup}`, count: facets.pickup.reachable },
    ...facets.locations.flatMap(f =>
      f.value === pickup
        ? [{ value: f.value, label: `At ${f.label} only (no transfer)`, count: f.count }]
        : [
            { value: f.value, label: `At ${f.label} only`, count: f.count },
            // Lots there that can't be transferred to my pickup location.
            {
              value: PICKUP_ONLY + f.value,
              label: `At ${f.label} only (no transfer)`,
              count: facets.pickup.pickupOnly.get(f.value) ?? 0,
            },
          ],
    ),
  ];
  const choose = (value: string) => {
    if (value === REACHABLE) {
      setView({ reachable: true, locations: [], pickupOnly: false });
    } else if (value.startsWith(PICKUP_ONLY)) {
      setView({ reachable: false, locations: [value.slice(PICKUP_ONLY.length)], pickupOnly: true });
    } else {
      setView({ reachable: false, locations: value ? [value] : [], pickupOnly: false });
    }
  };
  return (
    <div role="radiogroup" aria-label="Pickup location">
      {choices.map(c => (
        <label key={c.value} class={`check ${c.count || c.value === current ? '' : 'zero'}`}>
          <input
            type="radio"
            name="pickup-choice"
            checked={c.value === current}
            onChange={() => choose(c.value)}
          />
          <span>{c.label}</span>
          <span class="count">{format.num(c.count)}</span>
        </label>
      ))}
    </div>
  );
}

/**
 * A long facet (item types, brands): selected values first, then the most common, with a box to
 * find the rest.
 */
function FacetList(props: {
  name: string; // plural noun, e.g. "brands"
  facets: Facet<string>[];
  selected: string[];
  onChange: (next: string[]) => void;
  onHide?: (v: string, e?: MouseEvent) => void;
}) {
  const { name, facets, selected, onChange, onHide } = props;
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState(false);
  const INITIAL = 8;
  const q = query.trim().toLowerCase();
  const picked = facets.filter(f => selected.includes(f.value));
  const rest = facets.filter(
    f => !selected.includes(f.value) && (!q || f.label.toLowerCase().includes(q)),
  );
  const shown = expanded || q ? rest : rest.slice(0, Math.max(0, INITIAL - picked.length));
  return (
    <>
      {facets.length > INITIAL && (
        <input
          class="facet-find"
          type="search"
          placeholder={`Find ${name}`}
          aria-label={`Find ${name}`}
          value={query}
          onInput={e => setQuery(e.currentTarget.value)}
        />
      )}
      <CheckList
        facets={[...picked, ...shown]}
        selected={selected}
        onChange={onChange}
        onHide={onHide}
      />
      {q && !rest.length && (
        <p class="muted small">
          No {name} match “{query.trim()}”.
        </p>
      )}
      {!q && rest.length > shown.length && (
        <button type="button" class="btn-text" onClick={() => setExpanded(true)}>
          Show {format.num(rest.length - shown.length)} more
        </button>
      )}
      {!q && expanded && rest.length > INITIAL && (
        <button type="button" class="btn-text" onClick={() => setExpanded(false)}>
          Show fewer
        </button>
      )}
    </>
  );
}

/** Collapsible, scrollable list of hidden item types, searchable once it grows long. */
function ExcludedTypeList(props: {
  excludedTypes: string[];
  onUnhide: (type: string) => void;
  onShowAll: () => void;
}) {
  const { excludedTypes, onUnhide, onShowAll } = props;
  const [collapsed, setCollapsed] = useSetting(KEYS.collapsed);
  const [query, setQuery] = useState('');
  const open = !collapsed['f-excluded-types'];
  const q = query.trim().toLowerCase();
  const sorted = excludedTypes.toSorted();
  const shown = q ? sorted.filter(t => t.toLowerCase().includes(q)) : sorted;
  return (
    <div class="excluded-types">
      <div class="excluded-types-head">
        <button
          type="button"
          class="excluded-types-toggle"
          aria-expanded={open}
          onClick={() => setCollapsed({ ...collapsed, 'f-excluded-types': open })}
        >
          <Icon name="expandMore" size={16} />
          <span class="muted small">Hidden ({excludedTypes.length})</span>
        </button>
        <button type="button" class="btn-text" onClick={onShowAll}>
          Show all
        </button>
      </div>
      {open && (
        <CollapseRail
          label="hidden item types"
          onCollapse={() => setCollapsed({ ...collapsed, 'f-excluded-types': true })}
        >
          {excludedTypes.length > 8 && (
            <input
              class="facet-find"
              type="search"
              placeholder="Find hidden types"
              aria-label="Find hidden item types"
              value={query}
              onInput={e => setQuery(e.currentTarget.value)}
            />
          )}
          {shown.length > 0 && (
            <ul class="filter-list excluded-types-list">
              {shown.map(t => (
                <li key={t} class="filter-row">
                  <button
                    type="button"
                    class="filter-remove"
                    aria-label={`Unhide item type ${t}`}
                    title={`Unhide item type: ${t}`}
                    onClick={() => onUnhide(t)}
                  >
                    <Icon name="cancel" size={16} />
                  </button>
                  <span class="filter-pattern">{t}</span>
                </li>
              ))}
            </ul>
          )}
          {shown.length === 0 && (
            <p class="muted small">No hidden item types match “{query.trim()}”.</p>
          )}
        </CollapseRail>
      )}
    </div>
  );
}

/** Dollar amount; empty means no limit (null). */
function PriceField(props: {
  label: string;
  value: number | null;
  onChange: (v: number | null) => void;
}) {
  return (
    <NumberInput {...props} parse={parseNum} type="text" inputMode="decimal" placeholder="$" />
  );
}

interface Props {
  view: ViewState;
  facets: Facets;
  pickup: string;
  authed: boolean;
}

/** Search, category, condition, location, price, ending and "my lots" filters. */
export function FiltersSection({ view, facets, pickup, authed }: Props) {
  const conditions = siteConditions();
  const customCount = getSetting(KEYS.customCategories).length;
  return (
    <section class="panel">
      <div class="panel-head">
        <h2>Filters</h2>
        <button
          type="button"
          class="btn-text"
          title="Clear all filters (Alt+Shift+X)"
          aria-keyshortcuts="Alt+Shift+X"
          onClick={() => setView(DEFAULT_VIEW)}
        >
          Clear
        </button>
      </div>

      <div class="field">
        <span>My lots</span>
        {/* Picking one of my lots clears the other filters so none of them hide it. */}
        <div class="mine-links" role="group" aria-label="My lots">
          {(Object.entries(MINE) as [ViewState['mine'], (typeof MINE)[ViewState['mine']]][])
            .filter(([k]) => k !== '')
            .map(([k, { label }]) => {
              const on = !closed.value && view.mine === k;
              return (
                <button
                  type="button"
                  key={k}
                  class={`btn-text ${on ? 'on' : ''}`}
                  aria-pressed={on}
                  disabled={!authed}
                  onClick={() =>
                    setView(on ? { mine: '' } : { ...DEFAULT_VIEW, sort: view.sort, mine: k })
                  }
                >
                  {label}
                </button>
              );
            })}
        </div>
      </div>
      <div class="closed-links">
        <span class="muted">Closed:</span>
        {(['won', 'lost'] as const).map(s => (
          <button
            type="button"
            class={`btn-text ${closed.value === s ? 'on' : ''}`}
            aria-pressed={closed.value === s}
            disabled={!authed}
            onClick={() => openClosed(s)}
          >
            {s === 'won' ? 'Won' : 'Lost'}
          </button>
        ))}
        <a class="btn-text" href="/closed" title="Browse all archived closed lots">
          Browse all
        </a>
      </div>

      <label class="field">
        <span>Ending</span>
        <select
          value={view.ending}
          onChange={e => setView({ ending: e.currentTarget.value as ViewState['ending'] })}
        >
          {Object.entries(ENDING).map(([k, { label }]) => (
            <option value={k}>{label}</option>
          ))}
        </select>
      </label>

      <Collapsible id="f-quick" title="Quick filters">
        <label class="check">
          <input
            type="checkbox"
            checked={view.noBids}
            onChange={() => setView({ noBids: !view.noBids })}
          />
          <span>No bids yet</span>
        </label>
        <label class="check">
          <input
            type="checkbox"
            checked={view.hasPastSales}
            onChange={() => setView({ hasPastSales: !view.hasPastSales })}
          />
          <span>Has past sales</span>
        </label>
        <label class="check">
          <input
            type="checkbox"
            checked={view.multiUnit}
            onChange={() => setView({ multiUnit: !view.multiUnit })}
          />
          <span>Multi-unit (Qty &gt; 1)</span>
        </label>
        <label class={`check ${authed || view.excludeWatchlisted ? '' : 'zero'}`}>
          <input
            type="checkbox"
            checked={view.excludeWatchlisted}
            disabled={!authed && !view.excludeWatchlisted}
            onChange={() => setView({ excludeWatchlisted: !view.excludeWatchlisted })}
          />
          <span>Exclude watchlisted</span>
        </label>
      </Collapsible>

      <Collapsible id="f-location" title="Location">
        <PickupChoice view={view} facets={facets} pickup={pickup} />
      </Collapsible>

      <Collapsible id={CATEGORY_MENU_COLLAPSE_ID} title="Category">
        <CategoryTree
          facets={facets}
          selected={view.categories}
          onChange={categories => setView({ categories })}
        />
        <button
          type="button"
          class="btn-text cat-edit-btn"
          onClick={() => modalActions.editCategories()}
        >
          <Icon name="edit" size={16} />{' '}
          {customCount ? `Edit custom categories (${customCount})` : 'Add custom categories'}
        </button>
      </Collapsible>

      {(facets.types.length > 0 || view.types.length > 0 || view.excludedTypes.length > 0) && (
        <Collapsible id="f-type" title="Item type">
          <FacetList
            name="item types"
            facets={facets.types}
            selected={view.types}
            onChange={types =>
              setView({
                types,
                excludedTypes: view.excludedTypes.filter(t => !types.includes(t)),
              })
            }
            onHide={(t, e) => toggleHideItemType(t, null, Boolean(e && hasModifierKey(e)))}
          />
          {view.excludedTypes.length > 0 && (
            <ExcludedTypeList
              excludedTypes={view.excludedTypes}
              onUnhide={t => setView({ excludedTypes: view.excludedTypes.filter(x => x !== t) })}
              onShowAll={() => setView({ excludedTypes: [] })}
            />
          )}
        </Collapsible>
      )}

      {(facets.brands.length > 0 || view.brands.length > 0) && (
        <Collapsible id="f-brand" title="Brand">
          <FacetList
            name="brands"
            facets={facets.brands}
            selected={view.brands}
            onChange={brands => setView({ brands })}
          />
        </Collapsible>
      )}

      <Collapsible id="f-condition" title="Condition">
        <CheckList
          facets={facets.conditions}
          selected={view.conditions}
          onChange={conditions => setView({ conditions })}
          titleOf={v => conditions.get(v)?.description}
        />
        {conditions.size > 0 && (
          <details class="about-conditions">
            <summary>About conditions</summary>
            <dl>
              {conditions
                .values()
                .map(c => (
                  <div>
                    <dt>{c.label}</dt>
                    <dd>{c.description}</dd>
                  </div>
                ))
                .toArray()}
            </dl>
          </details>
        )}
      </Collapsible>

      <Collapsible id="f-price" title="Price">
        <div class="price-buckets" role="group" aria-label="Current bid ranges">
          {facets.prices.map(f => {
            const b = PRICE_BUCKETS[f.value]!;
            const on = view.priceMin === b.min && view.priceMax === b.max;
            return (
              <button
                type="button"
                class={`price-bucket ${on ? 'on' : ''} ${f.count || on ? '' : 'zero'}`}
                aria-pressed={on}
                onClick={() =>
                  setView(
                    on ? { priceMin: null, priceMax: null } : { priceMin: b.min, priceMax: b.max },
                  )
                }
              >
                <span>{f.label}</span>
                <span class="count">{format.num(f.count)}</span>
              </button>
            );
          })}
        </div>
        <div class="field-row">
          <PriceField
            label="Bid min"
            value={view.priceMin}
            onChange={priceMin => setView({ priceMin })}
          />
          <PriceField
            label="Bid max"
            value={view.priceMax}
            onChange={priceMax => setView({ priceMax })}
          />
        </div>
        <div class="field-row">
          <PriceField
            label="Max est. total"
            value={view.totalMax}
            onChange={totalMax => setView({ totalMax })}
          />
          <PriceField
            label="Min retail"
            value={view.retailMin}
            onChange={retailMin => setView({ retailMin })}
          />
        </div>
        <NumberInput
          label="Max % of retail"
          value={view.retailPctMax}
          parse={text => {
            const n = parseNum(text);
            return n != null && n > 0 ? Math.min(100, Math.round(n)) : null;
          }}
          onChange={retailPctMax => setView({ retailPctMax })}
          type="text"
          inputMode="numeric"
          placeholder="%"
        />
      </Collapsible>
    </section>
  );
}
