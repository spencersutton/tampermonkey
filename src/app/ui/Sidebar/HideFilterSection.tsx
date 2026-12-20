import { isPureLotIdRule } from '../../../shared/filters';
import * as format from '../../../shared/format';
import { KEYS } from '../../../shared/keys';
import { useSetting } from '../../server/settings';
import { filteredOnly, modalActions, openFiltered } from '../state';

/** Labeled on/off switch. */
function Switch({
  label,
  checked,
  onChange,
  title,
  keyShortcuts,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  title?: string;
  keyShortcuts?: string;
}) {
  return (
    <label class="switch-row" title={title}>
      <span>{label}</span>
      <input
        type="checkbox"
        role="switch"
        checked={checked}
        aria-keyshortcuts={keyShortcuts}
        onChange={e => onChange(e.currentTarget.checked)}
      />
    </label>
  );
}

/** Compact summary & toggles for unified exclusion filters, with modal launcher. */
export function HideFilterSection({ matchedTotal }: { matchedTotal: number }) {
  const [filters] = useSetting(KEYS.filters);
  const [filterOn, setFilterOn] = useSetting(KEYS.filterOn);
  const [removeFiltered, setRemoveFiltered] = useSetting(KEYS.removeFiltered);
  const lotHideCount = filters.filter(isPureLotIdRule).length;
  const ruleCount = filters.length - lotHideCount;

  return (
    <section class="panel">
      <div class="panel-head">
        <h2>Hide &amp; filter</h2>
        <span class="muted small">{format.num(matchedTotal)} matched</span>
      </div>

      <div class="hf-stats">
        <div class="hf-stat">
          <strong>{format.num(ruleCount)}</strong>
          <span>Rules</span>
        </div>
        <div class="hf-stat">
          <strong>{format.num(lotHideCount)}</strong>
          <span>Lot hides</span>
        </div>
        <div class="hf-stat">
          <strong>{format.num(matchedTotal)}</strong>
          <span>Matched</span>
        </div>
      </div>

      <div class="hf-actions">
        <button type="button" class="btn btn-small" onClick={() => modalActions.openFilters()}>
          Manage filters…
        </button>
        <button
          type="button"
          class="btn btn-outline btn-small"
          onClick={() => modalActions.openFilters({ createNew: true })}
        >
          + New
        </button>
      </div>

      <button
        type="button"
        class={`btn-text ${filteredOnly.value ? 'on' : ''}`}
        aria-pressed={filteredOnly.value}
        title="View filtered lots (Alt+Shift+V)"
        aria-keyshortcuts="Alt+Shift+V"
        onClick={() => openFiltered(!filteredOnly.peek())}
      >
        View filtered lots ({format.num(matchedTotal)})
      </button>

      <div class="hf-switches">
        <Switch
          label="Apply filters"
          checked={filterOn}
          onChange={setFilterOn}
          title="Toggle applying filters (Alt+Shift+F)"
          keyShortcuts="Alt+Shift+F"
        />
        <Switch
          label="Remove filtered lots"
          checked={removeFiltered}
          onChange={setRemoveFiltered}
          title="Toggle removing filtered lots (Alt+Shift+R)"
          keyShortcuts="Alt+Shift+R"
        />
      </div>
    </section>
  );
}
