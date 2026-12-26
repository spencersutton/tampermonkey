import { useLayoutEffect, useRef, useState } from 'preact/hooks';

import { AttrKey, extractAttrs } from '../../shared/attrs';
import { KEYS } from '../../shared/keys';
import { attrNameSuggestions, attrValueSuggestions } from '../logic/lotDetails';
import { errorMessage } from '../logic/util';
import { getSetting } from '../server/settings';
import { addManualAttr, deleteManualAttr } from '../server/source';
import { toast } from '../server/toast';
import { Icon } from './icons';
import { openLots, searchDetails } from './state';

/** All attributes extracted from the lot title and description, regardless of dropdown facets. */
export function LotAttrs({
  lot,
  description,
  onSelect,
  allowEdit = false,
  openAddRequest = 0,
}: {
  lot: Lot;
  description?: Nullable<string>;
  onSelect: (key: string) => void;
  allowEdit?: boolean;
  openAddRequest?: number;
}) {
  const desc = description ?? lot.description;
  const entries = Object.entries(extractAttrs(lot, desc));
  const manualKeys = new Set<string>();
  if (lot.manualAttrs) {
    for (const [name, values] of Object.entries(lot.manualAttrs)) {
      for (const val of values) {
        manualKeys.add(AttrKey.of(name, val));
      }
    }
  }
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const [adding, setAdding] = useState(false);
  const [attrName, setAttrName] = useState('');
  const [attrValue, setAttrValue] = useState('');
  const [saving, setSaving] = useState(false);
  const listRef = useRef<HTMLDListElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const addBtnRef = useRef<HTMLButtonElement>(null);
  const lastOpenRequest = useRef(openAddRequest);
  const restoreFocusOnClose = useRef(false);

  useLayoutEffect(() => {
    setExpanded(false);
    setAdding(false);
    setAttrName('');
    setAttrValue('');
    restoreFocusOnClose.current = false;
  }, [lot.id]);

  useLayoutEffect(() => {
    if (openAddRequest === lastOpenRequest.current) {
      return;
    }
    lastOpenRequest.current = openAddRequest;
    if (!allowEdit) {
      return;
    }
    if (adding) {
      nameRef.current?.focus();
      nameRef.current?.scrollIntoView({ block: 'nearest' });
    } else {
      setAdding(true);
    }
  }, [openAddRequest, allowEdit, adding]);

  useLayoutEffect(() => {
    if (adding) {
      nameRef.current?.focus();
      nameRef.current?.scrollIntoView({ block: 'nearest' });
    } else if (restoreFocusOnClose.current) {
      restoreFocusOnClose.current = false;
      addBtnRef.current?.focus({ preventScroll: true });
    }
  }, [adding]);

  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el || expanded) {
      return;
    }
    const check = () => setOverflows(el.scrollHeight > el.clientHeight + 2);
    check();
    if (typeof ResizeObserver === 'undefined') {
      return;
    }
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [lot.id, desc, entries.length, expanded]);

  if (!entries.length && !allowEdit) {
    return null;
  }

  const clamped = !expanded;
  const onFocusIn = (e: FocusEvent) => {
    const el = listRef.current;
    if (!el || !clamped || !overflows || !(e.target instanceof HTMLElement)) {
      return;
    }
    if (e.target.getBoundingClientRect().bottom > el.getBoundingClientRect().bottom) {
      setExpanded(true);
    }
  };

  const submit = async () => {
    const name = attrName.trim();
    const value = attrValue.trim();
    if (saving || !name || !value) {
      return;
    }
    setSaving(true);
    try {
      await addManualAttr(lot.id, name, value);
      setAttrName('');
      setAttrValue('');
      nameRef.current?.focus();
    } catch (err) {
      toast('bad', `Couldn’t add attribute: ${errorMessage(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const remove = async (name: string, val: string) => {
    if (saving) {
      return;
    }
    setSaving(true);
    try {
      await deleteManualAttr(lot.id, name, val);
    } catch (err) {
      toast('bad', `Couldn’t remove attribute: ${errorMessage(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const closeForm = () => {
    restoreFocusOnClose.current = true;
    setAdding(false);
  };

  const customCategories = allowEdit && adding ? getSetting(KEYS.customCategories) : [];
  const attrSuggestions =
    allowEdit && adding
      ? attrNameSuggestions(lot, openLots.value, searchDetails.value, customCategories)
      : [];
  const valueSuggestions =
    allowEdit && adding
      ? attrValueSuggestions(lot, attrName, openLots.value, searchDetails.value, customCategories)
      : [];

  return (
    <div class="lot-attrs-wrap">
      {entries.length > 0 && (
        <dl
          ref={listRef}
          class={`lot-attrs${clamped ? ' clamped' : ''}${clamped && overflows ? ' overflows' : ''}`}
          aria-label="Attributes"
          onFocusIn={onFocusIn}
        >
          {entries.map(([name, values]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>
                {values.map((val, i) => {
                  const key = AttrKey.of(name, val);
                  const isManual = allowEdit && manualKeys.has(key);
                  return (
                    <>
                      {i > 0 && ', '}
                      <button
                        type="button"
                        class="lot-attr-val"
                        title={`Filter by ${name}: ${val}`}
                        onClick={() => onSelect(key)}
                      >
                        {val}
                      </button>
                      {isManual && (
                        <button
                          type="button"
                          class="lot-attr-del"
                          title={`Remove ${name}: ${val}`}
                          aria-label={`Remove ${name}: ${val}`}
                          disabled={saving}
                          onClick={() => void remove(name, val)}
                        >
                          <Icon name="close" size={12} />
                        </button>
                      )}
                    </>
                  );
                })}
              </dd>
            </div>
          ))}
        </dl>
      )}
      <div class="lot-attrs-actions">
        {(overflows || expanded) && (
          <button
            type="button"
            class="btn-text lot-attrs-toggle"
            aria-expanded={expanded}
            onClick={() => setExpanded(e => !e)}
          >
            {expanded ? 'Show less' : 'Show more'}
          </button>
        )}
        {allowEdit && !adding && (
          <button
            ref={addBtnRef}
            type="button"
            class="btn-text lot-attrs-add"
            title="Add attribute (a)"
            aria-keyshortcuts="a"
            onClick={() => setAdding(true)}
          >
            + Add attribute
          </button>
        )}
      </div>
      {allowEdit && adding && (
        <form
          class="lot-attr-form"
          onSubmit={e => {
            e.preventDefault();
            void submit();
          }}
          onKeyDown={e => {
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              closeForm();
            }
          }}
        >
          <input
            ref={nameRef}
            type="text"
            placeholder="Attribute"
            aria-label="Attribute name"
            maxLength={65}
            list="lot-attr-names"
            value={attrName}
            disabled={saving}
            autoFocus
            onInput={e => setAttrName(e.currentTarget.value)}
          />
          <datalist id="lot-attr-names">
            {attrSuggestions.map(label => (
              <option key={label} value={label} />
            ))}
          </datalist>
          <input
            type="text"
            placeholder="Value"
            aria-label="Attribute value"
            maxLength={100}
            list="lot-attr-values"
            value={attrValue}
            disabled={saving}
            onInput={e => setAttrValue(e.currentTarget.value)}
          />
          <datalist id="lot-attr-values">
            {valueSuggestions.map(val => (
              <option key={val} value={val} />
            ))}
          </datalist>
          <button
            type="submit"
            class="btn"
            disabled={saving || !attrName.trim() || !attrValue.trim()}
          >
            Add
          </button>
          <button type="button" class="btn-text" disabled={saving} onClick={closeForm}>
            Done
          </button>
        </form>
      )}
    </div>
  );
}
