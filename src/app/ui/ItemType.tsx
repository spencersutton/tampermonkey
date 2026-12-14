import { batch } from '@preact/signals';
import { useMemo, useState } from 'preact/hooks';

import { lotTitle } from '../../shared/format';
import { MAX_TYPE_LENGTH } from '../../shared/itemtype';
import { itemTypeError, itemTypeSuggestions } from '../logic/catalog';
import { errorMessage } from '../logic/util';
import { lots } from '../server/catalog';
import { regenerateLotItemType, regeneratingItemType, setItemType } from '../server/source';
import { toast } from '../server/toast';
import { Dialog } from './Dialog';
import { hasModifierKey } from './dom';
import { Icon } from './icons';
import {
  isItemTypeHidden,
  modalActions,
  openId,
  setView,
  storedView,
  toggleHideItemType,
} from './state';

export function ItemTypeActions({
  lot,
  allowRegenerate = false,
  onHide,
}: {
  lot: Lot;
  allowRegenerate?: boolean;
  onHide?: ((temporary: boolean) => void) | undefined;
}) {
  const type = lot.itemType;
  const hidden = Boolean(type && isItemTypeHidden(type));
  let hideTitle = '';
  if (type) {
    if (hidden) {
      hideTitle = onHide ? `Unhide item type: ${type} (x)` : `Unhide item type: ${type}`;
    } else {
      hideTitle = onHide
        ? `Hide item type: ${type} (x; Shift+X for this search only)`
        : `Hide item type: ${type} (hold modifier key for this search only)`;
    }
  }
  const regenerating = allowRegenerate && regeneratingItemType(lot.id);
  const regenerate = async () => {
    if (regenerating) {
      return;
    }
    try {
      const generated = await regenerateLotItemType(lot.id);
      toast('good', `Item type regenerated: ${generated}`);
    } catch (err) {
      toast('bad', `Couldn’t regenerate item type: ${errorMessage(err)}`);
    }
  };
  return (
    <div class="item-type-row">
      {type && (
        <>
          <button
            type="button"
            class="item-type"
            title={`Show only ${type}`}
            onClick={() =>
              batch(() => {
                setView({
                  types: [type],
                  excludedTypes: storedView.value.excludedTypes.filter(t => t !== type),
                });
                openId.value = null;
              })
            }
          >
            <span>{type}</span>
          </button>
          <button
            type="button"
            class="icon-btn item-type-hide"
            title={hideTitle}
            aria-label={hidden ? `Unhide item type: ${type}` : `Hide item type: ${type}`}
            aria-keyshortcuts={onHide ? 'x Shift+X' : undefined}
            onClick={(e?: MouseEvent) => {
              const temporary = Boolean(e && hasModifierKey(e));
              if (onHide) {
                onHide(temporary);
              } else {
                toggleHideItemType(type, e?.currentTarget, temporary);
              }
            }}
          >
            <Icon name={hidden ? 'visibility' : 'visibilityOff'} size={14} />
          </button>
          <button
            type="button"
            class="icon-btn item-type-edit"
            title={`Make a category of this item type${onHide ? ' (c)' : ''}`}
            aria-keyshortcuts={onHide ? 'c' : undefined}
            aria-label="Make a category of this item type"
            onClick={() => modalActions.addType(lot)}
          >
            <Icon name="add" size={14} />
          </button>
        </>
      )}
      <button
        type="button"
        class="icon-btn item-type-edit"
        title={lot.itemType ? 'Change item type' : 'Set item type'}
        aria-label={lot.itemType ? 'Change item type' : 'Set item type'}
        onClick={() => modalActions.editType(lot)}
      >
        <Icon name="edit" size={14} />
        {!lot.itemType && <span>Set item type</span>}
      </button>
      {allowRegenerate && (
        <button
          type="button"
          class="icon-btn item-type-edit"
          title={regenerating ? 'Regenerating item type…' : 'Regenerate item type'}
          aria-label={regenerating ? 'Regenerating item type' : 'Regenerate item type'}
          disabled={regenerating}
          onClick={() => void regenerate()}
        >
          <Icon name="refresh" size={14} />
          {regenerating && <span>Regenerating…</span>}
        </button>
      )}
    </div>
  );
}

export function ItemTypeEditor({ lot, onClose }: { lot: Lot; onClose: () => void }) {
  const [name, setName] = useState(lot.itemType ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const regenerating = regeneratingItemType(lot.id);
  const busy = saving || regenerating;
  const catalog = lots.value;
  const suggestions = useMemo(() => itemTypeSuggestions(catalog.values()), [catalog]);
  const validation = itemTypeError(name);
  const close = () => {
    if (!busy) {
      onClose();
    }
  };
  const save = async () => {
    if (busy || validation) {
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const saved = await setItemType(lot.id, name.trim());
      toast('good', `Item type saved: ${saved}`);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
      setSaving(false);
    }
  };
  const regenerate = async () => {
    if (busy) {
      return;
    }
    setError(null);
    try {
      const generated = await regenerateLotItemType(lot.id);
      setName(generated);
      toast('good', `Item type regenerated: ${generated}`);
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  return (
    <Dialog onClose={close} aria-labelledby="item-type-title">
      <form
        class="confirm"
        tabIndex={-1}
        onSubmit={e => {
          e.preventDefault();
          void save();
        }}
      >
        <h2 id="item-type-title">Change item type</h2>
        <div class="confirm-body">
          <p class="confirm-lot">{lotTitle(lot.title)}</p>
          <label class="field">
            <span>Item type</span>
            <input
              type="text"
              value={name}
              autoFocus
              required
              maxLength={MAX_TYPE_LENGTH}
              list="item-type-options"
              disabled={busy}
              aria-describedby={`item-type-help${error || validation ? ' item-type-error' : ''}`}
              aria-invalid={Boolean(validation)}
              onInput={e => {
                setName(e.currentTarget.value);
                setError(null);
              }}
            />
            <datalist id="item-type-options">
              {suggestions.map(type => (
                <option key={type} value={type} />
              ))}
            </datalist>
          </label>
          <p id="item-type-help" class="muted small">
            Pick an existing type or enter a short, singular name, like "drill driver". Saved in
            lowercase for matching brands and models, falling back to the exact title if either
            listing lacks brand or model, including future relistings. Automatic labelling will not
            replace your correction.
          </p>
          {(error || validation) && (
            <p id="item-type-error" class="error" role="alert">
              {error || validation}
            </p>
          )}
        </div>
        <div class="confirm-actions">
          <button
            type="button"
            class="btn btn-outline confirm-actions-start"
            disabled={busy}
            onClick={() => void regenerate()}
          >
            <Icon name="refresh" size={16} /> {regenerating ? 'Regenerating…' : 'Regenerate'}
          </button>
          <button type="button" class="btn btn-outline" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button type="submit" class="btn" disabled={busy || Boolean(validation)}>
            {saving ? 'Saving...' : 'Save item type'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
