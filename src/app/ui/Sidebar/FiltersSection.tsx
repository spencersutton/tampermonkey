// oxlint-disable typescript/no-unsafe-type-assertion
import { useLayoutEffect, useState } from 'preact/hooks';

import { TRANSFER_FEE } from '../../../shared/constants';
import * as format from '../../../shared/format';
import { KEYS } from '../../../shared/keys';
import {
  CATEGORY_MENU_COLLAPSE_ID,
  categoryCollapseId,
  focusedCategoryCollapseIds,
  groupCategories,
  groupFacets,
  HIDDEN_CATEGORIES_COLLAPSE_ID,
  splitHiddenCategories,
  syncCategoryCollapse,
  type CategoryGroup,
} from '../../logic/categories';
import { customCategoryValue, isCustomCategory } from '../../logic/categoryTree';
import { PRICE_BUCKETS, type Facet, type Facets } from '../../logic/facets';
import { parseNum } from '../../logic/util';
import { DEFAULT_VIEW, ENDING, MINE, type ViewState } from '../../logic/viewState';
import { siteConditions } from '../../server/conditions';
import { getSetting, useSetting } from '../../server/settings';
import { hasModifierKey } from '../dom';
import { Icon } from '../icons';
import {
  closed,
  hideCategory,
  modalActions,
  openClosed,
  setView,
  toggleHideItemType,
  unhideAllCategories,
  unhideCategory,
} from '../state';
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
  const current = view.reachable ? REACHABLE : (view.locations[0] ?? '');
  const choices = [
    { value: '', label: 'Anywhere', note: null, count: facets.pickup.anywhere },
    {
      value: REACHABLE,
      label: `Can pick up at ${pickup}`,
      note: `There already, or transferred from another location for ${format.dollars(TRANSFER_FEE)} (included in totals)`,
      count: facets.pickup.reachable,
    },
    ...facets.locations.map(f => ({
      value: f.value,
      label: f.value === pickup ? `At ${f.label} only (no transfer)` : `At ${f.label} only`,
      note: null,
      count: f.count,
    })),
  ];
  const choose = (value: string) =>
    setView(
      value === REACHABLE
        ? { reachable: true, locations: [] }
        : { reachable: false, locations: value ? [value] : [] },
    );
  return (
    <div role="radiogroup" aria-label="Pickup location">
      {choices.map(c => (
        <label
          key={c.value}
          class={`check ${c.count || c.value === current ? '' : 'zero'}`}
          title={c.note ?? undefined}
        >
          <input
            type="radio"
            name="pickup-choice"
            checked={c.value === current}
            onChange={() => choose(c.value)}
          />
          <span>
            {c.label}
            {c.note && <span class="muted small pickup-note">{c.note}</span>}
          </span>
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

/** Recursive collapsible category menu: clicking a category shows only that category. */
function CategoryTreeNode(props: {
  group: CategoryGroup;
  selected: string[];
  onChange: (next: string[]) => void;
  collapsed: Record<string, boolean>;
  setCollapsed: (next: Record<string, boolean>) => void;
  hidden?: boolean;
  onToggleHide?: (() => void) | undefined;
  onHideSub?: ((sub: CategoryGroup) => void) | undefined;
}) {
  const { group, selected, onChange, collapsed, setCollapsed, hidden, onToggleHide, onHideSub } =
    props;
  const isExact = (values: string[]) =>
    values.length > 0 &&
    selected.length === values.length &&
    values.every(v => selected.includes(v));

  const allFacets = groupFacets(group);
  const values = allFacets.map(f => f.value);
  const count = allFacets.reduce((sum, f) => sum + f.count, 0);
  const active = isExact(values);
  // Only a narrower selection inside this group counts; when an ancestor is selected every value
  // here is selected too, and the group shouldn't look partially active.
  const hasActive =
    !active && values.some(v => selected.includes(v)) && !values.every(v => selected.includes(v));

  const editButton = isCustomCategory(group.facet.value) && (
    <button
      type="button"
      class="icon-btn facet-hide cat-edit"
      title={`Edit custom category: ${group.facet.label}`}
      aria-label={`Edit custom category: ${group.facet.label}`}
      onClick={() => modalActions.editCategories(group.facet.value)}
    >
      <Icon name="edit" size={14} />
    </button>
  );

  const hideButton = onToggleHide && (
    <button
      type="button"
      class={`icon-btn facet-hide ${hidden ? 'cat-unhide' : ''}`}
      title={hidden ? `Show category: ${group.facet.label}` : `Hide category: ${group.facet.label}`}
      aria-label={
        hidden ? `Show category: ${group.facet.label}` : `Hide category: ${group.facet.label}`
      }
      onClick={onToggleHide}
    >
      <Icon name={hidden ? 'visibility' : 'visibilityOff'} size={14} />
    </button>
  );

  const actions = (editButton || hideButton) && (
    <span class="cat-actions">
      {editButton}
      {hideButton}
    </span>
  );

  if (group.subs.length === 0) {
    const item = (
      <button
        type="button"
        class={`cat-item ${actions ? '' : 'cat-leaf'} ${active ? 'active' : ''} ${count || active ? '' : 'zero'}`}
        aria-current={active ? 'true' : undefined}
        onClick={() => onChange(active ? [] : values)}
      >
        <span class="cat-label" title={group.facet.label}>
          {group.facet.label}
        </span>
        <span class="count">{format.num(count)}</span>
      </button>
    );
    if (!actions) {
      return item;
    }
    return (
      <div class="cat-row cat-leaf">
        {item}
        {actions}
      </div>
    );
  }

  const cid = categoryCollapseId(group.facet.value);
  const open = collapsed[cid] === false;

  let parentState = '';
  if (active) {
    parentState = 'active';
  } else if (hasActive) {
    parentState = 'has-active';
  }

  const ownActive = isExact([group.facet.value]);
  const showOwn = group.facet.count > 0 || ownActive;

  return (
    <div class="cat-group">
      <div class="cat-parent">
        <button
          type="button"
          class="cat-toggle"
          aria-expanded={open}
          aria-label={`${open ? 'Collapse' : 'Expand'} ${group.facet.label}`}
          onClick={() => setCollapsed({ ...collapsed, [cid]: open })}
        >
          <Icon name="expandMore" size={16} />
        </button>
        <button
          type="button"
          class={`cat-item ${parentState} ${count || active || hasActive ? '' : 'zero'}`}
          aria-current={active ? 'true' : undefined}
          onClick={() => onChange(active ? [] : values)}
        >
          <span class="cat-label">{group.facet.label}</span>
          <span class="count">{format.num(count)}</span>
        </button>
        {actions}
      </div>
      {open && (
        <CollapseRail
          label={group.facet.label}
          onCollapse={() => setCollapsed({ ...collapsed, [cid]: true })}
          class="cat-subs-frame"
          bodyClass="cat-subs"
        >
          {group.subs.map(sub => (
            <CategoryTreeNode
              key={sub.facet.value}
              group={sub}
              selected={selected}
              onChange={onChange}
              collapsed={collapsed}
              setCollapsed={setCollapsed}
              onToggleHide={onHideSub && (() => onHideSub(sub))}
              onHideSub={onHideSub}
            />
          ))}
          {showOwn && (
            <button
              type="button"
              class={`cat-item cat-leaf ${ownActive ? 'active' : ''} ${group.facet.count || ownActive ? '' : 'zero'}`}
              aria-current={ownActive ? 'true' : undefined}
              onClick={() => onChange(ownActive ? [] : [group.facet.value])}
            >
              <span class="cat-label">Other</span>
              <span class="count">{format.num(group.facet.count)}</span>
            </button>
          )}
        </CollapseRail>
      )}
    </div>
  );
}

/** Collapsible category menu: clicking a category shows only that category. */
function CategoryTree(props: {
  facets: Facets;
  selected: string[];
  onChange: (next: string[]) => void;
}) {
  const { facets, selected, onChange } = props;
  const [collapsed, setCollapsed] = useSetting(KEYS.collapsed);
  const [hiddenCategories] = useSetting(KEYS.hiddenCategories);
  const hiddenSet = hiddenCategories.toSet();
  const groups = groupCategories(facets);
  const selectedKey = selected.join('\0');
  const focusedKey = [...focusedCategoryCollapseIds(groups, selected)].toSorted().join('\0');
  const hiddenKey = hiddenCategories.join('\0');
  const hasGroups = groups.length > 0;
  useLayoutEffect(() => {
    if (!hasGroups) {
      return;
    }
    const cur = getSetting(KEYS.collapsed);
    const next = syncCategoryCollapse(cur, groups, selected, hiddenCategories);
    if (next !== cur) {
      setCollapsed(next);
    }
  }, [selectedKey, focusedKey, hiddenKey, hasGroups]);
  const { visible: visibleGroups, hidden: presentHidden } = splitHiddenCategories(
    groups,
    hiddenSet,
  );
  const presentHiddenValues = presentHidden.map(g => g.facet.value).toSet();
  const customByValue = new Map(
    getSetting(KEYS.customCategories).map(c => [customCategoryValue(c), c.name]),
  );
  const missingHidden: CategoryGroup[] = hiddenCategories
    .filter(v => !presentHiddenValues.has(v))
    .map(value => ({
      facet: { value, label: customByValue.get(value) ?? value, count: 0 },
      subs: [],
    }));
  const hiddenGroups = [...presentHidden, ...missingHidden];
  const total = visibleGroups.reduce(
    (sum, g) => sum + groupFacets(g).reduce((s, f) => s + f.count, 0),
    0,
  );
  const hiddenOpen = !collapsed[HIDDEN_CATEGORIES_COLLAPSE_ID];
  const hideGroup = (g: CategoryGroup) =>
    hideCategory(
      g.facet.value,
      groupFacets(g).map(f => f.value),
    );

  return (
    <div class="cat-tree" role="navigation" aria-label="Categories">
      <button
        type="button"
        class={`cat-item cat-leaf ${selected.length === 0 ? 'active' : ''}`}
        aria-current={selected.length === 0 ? 'true' : undefined}
        onClick={() => onChange([])}
      >
        <span class="cat-label">All categories</span>
        <span class="count">{format.num(total)}</span>
      </button>
      {visibleGroups.map(g => (
        <CategoryTreeNode
          key={g.facet.value}
          group={g}
          selected={selected}
          onChange={onChange}
          collapsed={collapsed}
          setCollapsed={setCollapsed}
          onToggleHide={() => hideGroup(g)}
          onHideSub={hideGroup}
        />
      ))}
      {hiddenGroups.length > 0 && (
        <div class="excluded-types">
          <div class="excluded-types-head">
            <button
              type="button"
              class="excluded-types-toggle"
              aria-expanded={hiddenOpen}
              onClick={() =>
                setCollapsed({ ...collapsed, [HIDDEN_CATEGORIES_COLLAPSE_ID]: hiddenOpen })
              }
            >
              <Icon name="expandMore" size={16} />
              <span class="muted small">Hidden ({hiddenGroups.length})</span>
            </button>
            <button type="button" class="btn-text" onClick={unhideAllCategories}>
              Show all
            </button>
          </div>
          {hiddenOpen && (
            <CollapseRail
              label="hidden categories"
              onCollapse={() =>
                setCollapsed({ ...collapsed, [HIDDEN_CATEGORIES_COLLAPSE_ID]: true })
              }
              bodyClass="cat-tree"
            >
              {hiddenGroups.map(g => (
                <CategoryTreeNode
                  key={g.facet.value}
                  group={g}
                  selected={selected}
                  onChange={onChange}
                  collapsed={collapsed}
                  setCollapsed={setCollapsed}
                  hidden
                  onToggleHide={() => unhideCategory(g.facet.value)}
                  onHideSub={hideGroup}
                />
              ))}
            </CollapseRail>
          )}
        </div>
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
