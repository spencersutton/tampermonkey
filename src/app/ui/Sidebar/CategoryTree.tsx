import { useLayoutEffect } from 'preact/hooks';

import * as format from '../../../shared/format';
import { KEYS } from '../../../shared/keys';
import {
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
import type { Facets } from '../../logic/facets';
import { getSetting, useSetting } from '../../server/settings';
import { Icon } from '../icons';
import { hideCategory, modalActions, unhideAllCategories, unhideCategory } from '../state';
import { CollapseRail } from './Collapsible';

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
export function CategoryTree(props: {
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
