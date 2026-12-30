import { useState } from 'preact/hooks';

import {
  DEFAULT_NEW_HOURS,
  DEFAULT_SYNC_MINUTES,
  DEFAULT_TITLE_LINES,
  MIN_SYNC_MINUTES,
} from '../../../shared/constants';
import { KEYS } from '../../../shared/keys';
import { parseNum } from '../../logic/util';
import { notificationsSupported, setBrowserAlerts } from '../../server/alerts';
import { useSetting } from '../../server/settings';
import { forceResync } from '../../server/source';
import { AccountSettings } from '../Auth';
import { Collapsible } from './Collapsible';
import { NumberInput } from './NumberInput';

/** Pickup location, full-refresh interval, new-lot window, title lines and the account. */
export function SettingsSection() {
  const [minutes, setMinutes] = useSetting(KEYS.syncMinutes);
  const [newHours, setNewHours] = useSetting(KEYS.newHours);
  const [titleLines, setTitleLines] = useSetting(KEYS.titleLines);
  const [groupItems, setGroupItems] = useSetting(KEYS.groupItems);
  const [alertsEnabled] = useSetting(KEYS.alertsEnabled);
  const [resyncing, setResyncing] = useState(false);

  const onResync = async () => {
    setResyncing(true);
    try {
      await forceResync();
    } finally {
      setResyncing(false);
    }
  };

  return (
    <section class="panel">
      <Collapsible id="settings" title={<h2>Settings</h2>}>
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
          label="Count lots as new for (hours, 0 = off)"
          value={newHours}
          parse={text => Math.max(0, Math.round(parseNum(text) ?? DEFAULT_NEW_HOURS))}
          onChange={setNewHours}
          type="number"
          min={0}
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
        <label
          class="switch-row"
          title="Combine identical lots into one card on brand/model, item type, retail, and title sorts"
        >
          <span>Combine identical items</span>
          <input
            type="checkbox"
            role="switch"
            checked={groupItems}
            onChange={e => setGroupItems(e.currentTarget.checked)}
          />
        </label>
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
        <button
          type="button"
          class="btn btn-outline btn-small"
          disabled={resyncing}
          onClick={() => void onResync()}
          title="Reload the full catalog, settings, brand ratings, and reviews from the server"
        >
          {resyncing ? 'Resyncing…' : 'Force resync'}
        </button>
        <AccountSettings />
      </Collapsible>
    </section>
  );
}
