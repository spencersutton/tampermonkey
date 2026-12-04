import { canonicalAttrName } from '../../../shared/attrs';
import {
  DEFAULT_SYNC_MINUTES,
  DEFAULT_TITLE_LINES,
  MIN_SYNC_MINUTES,
} from '../../../shared/constants';
import * as format from '../../../shared/format';
import { KEYS } from '../../../shared/keys';
import { collator } from '../../../shared/sortKey';
import { parseNum } from '../../logic/util';
import { availableAttrGroups } from '../../logic/view';
import { notificationsSupported, setBrowserAlerts } from '../../server/alerts';
import { useSetting } from '../../server/settings';
import { AccountSettings } from '../Auth';
import { Icon } from '../icons';
import { gridView } from '../state';
import { Collapsible } from './Collapsible';
import { NumberInput } from './NumberInput';

/** Pickup location, full-refresh interval, title lines and the account. */
export function SettingsSection() {
  const [minutes, setMinutes] = useSetting(KEYS.syncMinutes);
  const [titleLines, setTitleLines] = useSetting(KEYS.titleLines);
  const [alertsEnabled] = useSetting(KEYS.alertsEnabled);
  const [pinnedAttrs, setPinnedAttrs] = useSetting(KEYS.pinnedAttrs);
  const counts = gridView.value.facetCounts;
  const pinnedSet = pinnedAttrs
    .map(k => canonicalAttrName(k.trim()).toLowerCase())
    .filter(Boolean)
    .toSet();
  const available = availableAttrGroups(counts).filter(g => !pinnedSet.has(g.key));
  const pinnedList = [...pinnedSet]
    .map(key => ({
      key,
      label: counts.attrLabels.get(key) ?? key.replace(/\b[a-z]/g, c => c.toUpperCase()),
      count: counts.attrLots.get(key) ?? 0,
    }))
    .toSorted((a, b) => b.count - a.count || collator.compare(a.label, b.label));

  const addPinnedAttr = (key: string) => {
    const clean = canonicalAttrName(key.trim()).toLowerCase();
    if (!clean || pinnedSet.has(clean)) {
      return;
    }
    setPinnedAttrs([...pinnedSet, clean]);
  };
  const removePinnedAttr = (key: string) => {
    setPinnedAttrs([...pinnedSet].filter(k => k !== key));
  };

  return (
    <section class="panel">
      <Collapsible id="settings" title={<h2>Settings</h2>}>
        <div class="field">
          <span>Always-visible attributes</span>
          {pinnedList.length > 0 && (
            <div class="pinned-attrs" aria-label="Pinned attributes">
              {pinnedList.map(a => (
                <span key={a.key} class="pinned-attr">
                  <span>{a.label}</span>
                  <span class="count">{format.num(a.count)}</span>
                  <button
                    type="button"
                    class="pinned-attr-remove"
                    title={`Remove ${a.label}`}
                    aria-label={`Remove ${a.label}`}
                    onClick={() => removePinnedAttr(a.key)}
                  >
                    <Icon name="close" size={12} />
                  </button>
                </span>
              ))}
            </div>
          )}
          <select
            aria-label="Add attribute from current view"
            value=""
            disabled={!available.length}
            onChange={e => {
              const v = e.currentTarget.value;
              if (v) {
                addPinnedAttr(v);
              }
            }}
          >
            <option value="">
              {available.length
                ? 'Add attribute from current view…'
                : 'No other attributes in current view'}
            </option>
            {available.map(a => (
              <option key={a.key} value={a.key}>
                {a.label} ({format.num(a.count)})
              </option>
            ))}
          </select>
        </div>
        <NumberInput
          label={`Full catalog refresh at most every (minutes, min ${MIN_SYNC_MINUTES})`}
          value={minutes}
          parse={text =>
            Math.max(MIN_SYNC_MINUTES, Math.round(parseNum(text) ?? DEFAULT_SYNC_MINUTES))
          }
          onChange={setMinutes}
          type="number"
          min={MIN_SYNC_MINUTES}
          step={1}
        />
        <NumberInput
          label="Lot title lines in the grid (0 = show in full)"
          value={titleLines}
          parse={text => Math.max(0, Math.round(parseNum(text) ?? DEFAULT_TITLE_LINES))}
          onChange={setTitleLines}
          type="number"
          min={0}
          step={1}
        />
        {notificationsSupported() && (
          <label
            class="switch-row"
            title="Show browser notifications when outbid or a bid/watchlisted lot enters its final 5 minutes"
          >
            <span>Browser alerts (outbid &amp; &lt;5m)</span>
            <input
              type="checkbox"
              role="switch"
              checked={alertsEnabled}
              onChange={e => void setBrowserAlerts(e.currentTarget.checked)}
            />
          </label>
        )}
        <AccountSettings />
      </Collapsible>
    </section>
  );
}
