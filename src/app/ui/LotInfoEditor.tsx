import { useState } from 'preact/hooks';

import { errorMessage } from '../logic/util';
import { toast } from '../server/toast';
import { Dialog } from './Dialog';

const MAX_TITLE_LENGTH = 500;
const MAX_BRAND_LENGTH = 200;

interface Props {
  title: string;
  brand: string | null;
  brandSuggestions?: readonly string[] | undefined;
  onSave: (title: string, brand: string | null) => Promise<{ title: string; brand: string | null }>;
  onClose: () => void;
}

/** Popup form to edit a lot's brand and title from the details modal. */
export function LotInfoEditor({ title, brand, brandSuggestions, onSave, onClose }: Props) {
  const initialTitle = title.trim();
  const initialBrand = brand?.trim() || null;
  const [titleInput, setTitleInput] = useState(title);
  const [brandInput, setBrandInput] = useState(brand ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cleanTitle = titleInput.trim();
  const cleanBrand = brandInput.trim() || null;
  let validation: string | null = null;
  if (!cleanTitle) {
    validation = 'Title is required';
  } else if (cleanTitle.length > MAX_TITLE_LENGTH) {
    validation = `Title must be at most ${MAX_TITLE_LENGTH} characters`;
  } else if (cleanBrand && cleanBrand.length > MAX_BRAND_LENGTH) {
    validation = `Brand must be at most ${MAX_BRAND_LENGTH} characters`;
  }
  const unchanged = cleanTitle === initialTitle && cleanBrand === initialBrand;

  const close = () => {
    if (!saving) {
      onClose();
    }
  };

  const save = async () => {
    if (saving || validation || unchanged) {
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSave(cleanTitle, cleanBrand);
      toast('good', 'Lot details saved');
      onClose();
    } catch (err) {
      setError(errorMessage(err));
      setSaving(false);
    }
  };

  return (
    <Dialog onClose={close} aria-labelledby="lot-info-title">
      <form
        class="confirm"
        tabIndex={-1}
        onSubmit={e => {
          e.preventDefault();
          void save();
        }}
      >
        <h2 id="lot-info-title">Edit lot</h2>
        <div class="confirm-body">
          <label class="field">
            <span>Brand</span>
            <input
              type="text"
              value={brandInput}
              autoFocus
              maxLength={MAX_BRAND_LENGTH}
              list={brandSuggestions?.length ? 'lot-brand-options' : undefined}
              placeholder="Leave blank to clear"
              disabled={saving}
              onInput={e => {
                setBrandInput(e.currentTarget.value);
                setError(null);
              }}
            />
            {brandSuggestions && brandSuggestions.length > 0 && (
              <datalist id="lot-brand-options">
                {brandSuggestions.map(name => (
                  <option key={name} value={name} />
                ))}
              </datalist>
            )}
          </label>
          <label class="field">
            <span>Title</span>
            <textarea
              rows={3}
              value={titleInput}
              required
              maxLength={MAX_TITLE_LENGTH}
              disabled={saving}
              aria-invalid={Boolean(validation && !cleanTitle)}
              onInput={e => {
                setTitleInput(e.currentTarget.value.replace(/\r?\n/g, ' '));
                setError(null);
              }}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
                  e.preventDefault();
                  void save();
                }
              }}
            />
          </label>
          <p class="muted small">
            Leave brand blank to clear it. Existing brands and aliases resolve to their canonical
            name; new names are added to Brands.
          </p>
          {(error || validation) && (
            <p class="error" role="alert">
              {error || validation}
            </p>
          )}
        </div>
        <div class="confirm-actions">
          <button type="button" class="btn btn-outline" disabled={saving} onClick={close}>
            Cancel
          </button>
          <button type="submit" class="btn" disabled={saving || unchanged || Boolean(validation)}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
