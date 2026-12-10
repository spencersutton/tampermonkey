import * as format from '../../shared/format';
import { draftValue, type CategoryDraft, type EditorRow } from '../logic/categoryEditor';
import { Icon } from './icons';

/** The category editor's list of custom categories: a tree under the site categories, or matches. */
export function CategoryNav({
  drafts,
  rows,
  matches,
  query,
  onQuery,
  taken,
  errors,
  selected,
  onSelect,
  onAdd,
}: {
  drafts: CategoryDraft[];
  rows: EditorRow[];
  /** Categories whose path or item types match `query`, or null without one. */
  matches: { draft: CategoryDraft; path: string }[] | null;
  query: string;
  onQuery: (query: string) => void;
  taken: ReadonlyMap<number, Lot[]>;
  errors: ReadonlyMap<number, string | null>;
  selected: number | null;
  onSelect: (key: number) => void;
  /** Add a category under `parent` (null for top level). */
  onAdd: (parent: string | null) => void;
}) {
  return (
    <aside class="cat-nav" aria-label="Custom categories">
      <div class="cat-nav-bar">
        <input
          type="search"
          class="cat-nav-search"
          placeholder="Filter categories…"
          aria-label="Filter categories"
          value={query}
          onInput={e => onQuery(e.currentTarget.value)}
        />
        <button
          type="button"
          class="btn btn-small cat-new-btn"
          onClick={() => onAdd(null)}
          title="Add top-level custom category"
        >
          <Icon name="add" size={16} /> New
        </button>
      </div>

      <div class="cat-nav-list">
        {drafts.length === 0 && <p class="muted small cat-nav-empty">No custom categories yet.</p>}

        {matches && matches.length === 0 && (
          <p class="muted small cat-nav-empty">No categories match “{query.trim()}”.</p>
        )}

        {matches && matches.length > 0 && (
          <ul class="cat-nav-tree">
            {matches.map(({ draft: d, path }) => {
              const count = taken.get(d.key)?.length ?? 0;
              const err = errors.get(d.key);
              return (
                <li key={d.key} class="cat-nav-row">
                  <button
                    type="button"
                    class={`cat-nav-item ${d.key === selected ? 'selected' : ''} ${err ? 'has-error' : ''}`}
                    aria-current={d.key === selected ? 'true' : undefined}
                    onClick={() => onSelect(d.key)}
                  >
                    {err && <span class="cat-err-dot" title={err} />}
                    <span class="cat-nav-name">{path}</span>
                    <span class="count">{format.num(count)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        {!matches && drafts.length > 0 && (
          <ul class="cat-nav-tree">
            {rows.map(row => {
              if (row.kind === 'site') {
                return (
                  <li key={`site:${row.value}`} class="cat-nav-site">
                    <span class="cat-nav-site-label">{row.label}</span>
                    <button
                      type="button"
                      class="icon-btn cat-nav-add"
                      aria-label={`Add subcategory under ${row.label}`}
                      title={`Add subcategory under ${row.label}`}
                      onClick={() => onAdd(row.value)}
                    >
                      <Icon name="add" size={15} />
                    </button>
                  </li>
                );
              }
              const { draft: d, depth } = row;
              const count = taken.get(d.key)?.length ?? 0;
              const err = errors.get(d.key);
              const label = d.name.trim();
              const val = draftValue(d);
              return (
                <li
                  key={d.key}
                  class="cat-nav-row"
                  style={depth > 0 ? { '--depth': depth } : undefined}
                >
                  <button
                    type="button"
                    class={`cat-nav-item ${d.key === selected ? 'selected' : ''} ${err ? 'has-error' : ''}`}
                    aria-current={d.key === selected ? 'true' : undefined}
                    onClick={() => onSelect(d.key)}
                  >
                    {err && <span class="cat-err-dot" title={err} />}
                    <span class={`cat-nav-name ${label ? '' : 'muted'}`}>
                      {label || 'Untitled'}
                    </span>
                    <span class="count">{format.num(count)}</span>
                  </button>
                  <button
                    type="button"
                    class="icon-btn cat-nav-add"
                    aria-label={`Add subcategory under ${label || 'Untitled'}`}
                    title="Add subcategory"
                    onClick={() => onAdd(val)}
                  >
                    <Icon name="add" size={15} />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </aside>
  );
}
