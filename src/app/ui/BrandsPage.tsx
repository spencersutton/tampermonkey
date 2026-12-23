import { useEffect, useMemo, useRef, useState } from 'preact/hooks';

import { brandLabels } from '../../shared/brandRatings';
import {
  type Brand,
  type BrandDirectory,
  type BrandEdit,
  type BrandLot,
  brandPageSize,
  patternFields,
} from '../../shared/brands';
import { CDN } from '../../shared/constants';
import { lotTitle, num as count } from '../../shared/format';
import { KEYS } from '../../shared/keys';
import {
  BRAND_GROUPS,
  brandMatches,
  type BrandGroup,
  type BrandRow,
  brandsPageHref,
  formatBrandRateOutcome,
  indexBrands,
  mappingChoices,
  matchedAlias,
  nameKey,
  parseBrandsUrl,
  toggleLotSelection,
} from '../logic/brandManager';
import { editBrand, fetchBrandLots, fetchBrands, rateBrands } from '../server/api';
import { useSetting } from '../server/settings';

function inputValue(form: FormData, key: string) {
  const value = form.get(key);
  return typeof value === 'string' ? value.trim() : '';
}
const lotCount = (value: number) => `${count(value)} ${value === 1 ? 'lot' : 'lots'}`;
const message = (reason: unknown) => (reason instanceof Error ? reason.message : String(reason));
type Save = (edit: BrandEdit, success: string) => Promise<number | null | undefined>;

export function BrandsPage() {
  const initialUrl = useMemo(() => parseBrandsUrl(location.search), []);
  const [data, setData] = useState<BrandDirectory>();
  const [group, setGroup] = useState<BrandGroup>(initialUrl.tab);
  const [query, setQuery] = useState(initialUrl.q);
  const [selected, setSelected] = useState(() => nameKey(initialUrl.brand));
  const [creating, setCreating] = useState(false);
  const [limit, setLimit] = useState(60);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [ratingLabel, setRatingLabel] = useState('');
  const initialSynced = useRef(false);

  const directory = useMemo(() => data && indexBrands(data), [data]);
  const filter = nameKey(query);
  const rows = useMemo(() => {
    if (!directory) {
      return [];
    }
    if (!filter) {
      return directory.groups[group];
    }
    return directory.rows
      .filter(row => row.search.includes(filter))
      .toSorted((left, right) => Number(right.key === filter) - Number(left.key === filter));
  }, [directory, filter, group]);

  const resolvedSelected = directory && selected ? directory.resolveRow(selected) : undefined;
  const active = resolvedSelected ?? rows[0];

  useEffect(() => {
    void fetchBrands()
      .then(setData)
      .catch(reason => setError(message(reason)));
  }, []);

  // When opening `/brands?brand=X` without an explicit `?tab=`, switch to All if X isn't in Review.
  useEffect(() => {
    if (!directory || initialSynced.current) {
      return;
    }
    initialSynced.current = true;
    if (!selected) {
      return;
    }
    const target = directory.resolveRow(selected);
    if (!target) {
      return;
    }
    if (target.key !== selected) {
      setSelected(target.key);
    }
    if (
      !initialUrl.hasTab &&
      !initialUrl.q &&
      !directory.groups[group].some(item => item.key === target.key)
    ) {
      setGroup('All');
    }
  }, [directory, group, initialUrl.hasTab, initialUrl.q, selected]);

  // Keep the URL query params (?tab, ?q, ?brand) in sync so refreshing preserves state.
  useEffect(() => {
    if (!directory) {
      return;
    }
    const nextUrl = brandsPageHref({
      tab: group,
      q: query,
      brand: selected ? (active?.label ?? '') : '',
    });
    const currentUrl = `${location.pathname}${location.search}`;
    if (currentUrl !== nextUrl) {
      history.replaceState(history.state, '', nextUrl);
    }
  }, [directory, group, query, selected, active?.label]);

  useEffect(() => {
    const onPop = () => {
      const parsed = parseBrandsUrl(location.search);
      setGroup(parsed.tab);
      setQuery(parsed.q);
      setSelected(nameKey(parsed.brand));
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useEffect(() => {
    if (!notice) {
      return;
    }
    const timer = setTimeout(() => setNotice(''), 3500);
    return () => clearTimeout(timer);
  }, [notice]);

  const save: Save = async (edit, success) => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await editBrand(edit);
      if (edit.action === 'rate' && data) {
        setData({
          ...data,
          brands: data.brands.map(brand =>
            brand.id === edit.target ? { ...brand, rating: edit.rating, notes: edit.notes } : brand,
          ),
        });
      } else {
        setData(await fetchBrands());
      }
      setNotice(success);
      return result.id;
    } catch (reason) {
      setError(message(reason));
      return undefined;
    } finally {
      setBusy(false);
    }
  };

  const autoRate = async (brand?: Brand) => {
    setRatingLabel(brand ? `Rating ${brand.display}…` : 'Rating unrated brands…');
    setError('');
    setNotice('');
    try {
      const result = await rateBrands(brand?.id);
      if (result.rated > 0) {
        setData(await fetchBrands());
      }
      const outcome = formatBrandRateOutcome(result, brand?.display);
      if (outcome.error) {
        setError(outcome.error);
      } else if (outcome.notice) {
        setNotice(outcome.notice);
      }
    } catch (reason) {
      setError(message(reason));
    } finally {
      setRatingLabel('');
    }
  };

  function search(value: string) {
    setSelected('');
    setQuery(value);
    setLimit(60);
    setError('');
  }

  function openRow(name: string) {
    const key = nameKey(name);
    if (!rows.some(item => item.key === key)) {
      setGroup('All');
      setQuery('');
    }
    setSelected(key);
    setError('');
  }

  return (
    <div class="brands-page">
      <header class="topbar">
        <a class="brand" href="/">
          TL <span>Catalog</span>
        </a>
        <nav class="topbar-nav" aria-label="Pages">
          <a class="topbar-link" href="/">
            Open
          </a>
          <a class="topbar-link" href="/closed">
            Closed
          </a>
          <a class="topbar-link on" aria-current="page" href="/brands">
            Brands
          </a>
          <a class="topbar-link" href="/filters">
            Filters
          </a>
        </nav>
        {data && (
          <div class="bm-topbar-meta">
            <span class="bm-total">{count(data.brands.length)} brands</span>
            {data.canAutoRate && (
              <button
                class="btn btn-small"
                disabled={busy || Boolean(ratingLabel)}
                onClick={() => void autoRate()}
                title="Rate unrated brands on open lots now"
              >
                {ratingLabel ? 'Rating…' : 'Rate unrated'}
              </button>
            )}
          </div>
        )}
      </header>
      {(error || notice || busy || ratingLabel) && (
        <div class={`bm-notice ${error ? 'bad' : ''}`} role="status">
          {error || notice || ratingLabel || 'Saving…'}
          {error && (
            <button class="btn-text" onClick={() => setError('')}>
              Dismiss
            </button>
          )}
        </div>
      )}
      {!directory || !data ? (
        <p class="lock-page">{error ? <a href="/brands">Try again</a> : 'Loading brands…'}</p>
      ) : (
        <main class={`bm-layout ${selected && active ? 'bm-selected' : ''}`} inert={busy}>
          <aside class="bm-browser">
            <div class="bm-search">
              <div class="bm-line">
                <h1>Brands</h1>
                <button class="btn-text" onClick={() => setCreating(!creating)}>
                  {creating ? 'Cancel' : '+ New brand'}
                </button>
              </div>
              {creating && (
                <CreateBrandForm
                  defaultName={query}
                  save={save}
                  created={display => {
                    setCreating(false);
                    openRow(display);
                  }}
                />
              )}
              <input
                class="search"
                type="search"
                placeholder="Search brands and aliases"
                aria-label="Search brands and aliases"
                value={query}
                onInput={event => search(event.currentTarget.value)}
              />
              <div class="bm-tabs">
                {BRAND_GROUPS.map(tab => (
                  <button
                    key={tab}
                    aria-pressed={!filter && tab === group}
                    onClick={() => {
                      setGroup(tab);
                      search('');
                    }}
                  >
                    {tab}
                    {tab === 'Review' && ` ${directory.groups.Review.length}`}
                  </button>
                ))}
              </div>
            </div>
            <div class="bm-list" key={`${group}:${filter}`}>
              <div class="bm-list-caption">
                {count(rows.length)} {rows.length === 1 ? 'brand' : 'brands'}{' '}
                <span>Open / Total</span>
              </div>
              {rows.slice(0, limit).map(row => {
                const aliasHit = matchedAlias(row, filter);
                return (
                  <button
                    key={row.key}
                    class="bm-row"
                    aria-current={active?.key === row.key}
                    onClick={() => {
                      setSelected(row.key);
                      setError('');
                    }}
                  >
                    <span>
                      <strong>{row.label}</strong>
                      <small class={row.issue && !aliasHit ? 'bm-warn' : ''}>
                        {aliasHit ? `Alias: ${aliasHit}` : row.issue || rowLabel(row)}
                      </small>
                    </span>
                    <span class="bm-count">
                      {count(row.open)} / {count(row.total)}
                    </span>
                  </button>
                );
              })}
              {rows.length > limit && (
                <button class="btn-text bm-more" onClick={() => setLimit(limit + 60)}>
                  Show more
                </button>
              )}
              {!rows.length && (
                <p class="muted bm-empty">
                  {filter ? 'No matching brands or aliases.' : 'Nothing left in this queue.'}
                </p>
              )}
            </div>
          </aside>
          {active ? (
            <BrandEditor
              key={active.key}
              row={active}
              data={data}
              byId={directory.byId}
              byKey={directory.byKey}
              save={save}
              ratingBusy={Boolean(ratingLabel)}
              onAutoRate={brand => void autoRate(brand)}
              openRow={openRow}
              back={() => setSelected('')}
            />
          ) : (
            <div class="bm-empty muted">Choose another queue or search all brands.</div>
          )}
        </main>
      )}
    </div>
  );
}

function rowLabel(row: BrandRow) {
  if (row.kind === 'spelling') {
    return row.rules.length ? `${row.rules.length} matching rules` : 'Ambiguous spelling';
  }
  const parts: string[] = [];
  if (row.profile?.rating) {
    parts.push(`Rated ${row.profile.rating}/5`);
  } else {
    parts.push('Unrated');
  }
  if (row.aliases.length) {
    parts.push(`${row.aliases.length} ${row.aliases.length === 1 ? 'alias' : 'aliases'}`);
  }
  if (row.rules.length) {
    parts.push(`${row.rules.length} ${row.rules.length === 1 ? 'rule' : 'rules'}`);
  }
  return parts.join(' · ');
}

interface EditorProps {
  row: BrandRow;
  byKey: Map<string, BrandRow>;
  data: BrandDirectory;
  byId: Map<number, Brand>;
  save: Save;
  ratingBusy: boolean;
  onAutoRate: (brand: Brand) => void;
  openRow: (name: string) => void;
  back: () => void;
}

const affectedLabel = (value: number) => (value ? lotCount(value) : 'Future imports');

function CreateBrandForm({
  defaultName,
  requireQualifier = false,
  save,
  created,
}: {
  defaultName: string;
  requireQualifier?: boolean;
  save: Save;
  created: (display: string, id: number) => void;
}) {
  return (
    <form
      class="bm-inline"
      onSubmit={event => {
        event.preventDefault();
        const form = event.currentTarget;
        const values = new FormData(form);
        const name = inputValue(values, 'name');
        const qualifier = inputValue(values, 'qualifier') || null;
        if (
          qualifier &&
          !confirm(
            `Create ${name} (${qualifier})? Unpinned lots named “${name}” without aliases or matching rules will become unresolved.`,
          )
        ) {
          return;
        }
        void save({ action: 'create', name, qualifier }, 'Brand created.').then(id => {
          if (id) {
            form.reset();
            created(qualifier ? `${name} (${qualifier})` : name, id);
          }
        });
      }}
    >
      <label class="field">
        Name
        <input name="name" required defaultValue={defaultName} />
      </label>
      <label class="field">
        {requireQualifier ? 'Qualifier' : 'Qualifier (optional)'}
        <input name="qualifier" required={requireQualifier} placeholder="e.g. Lighting" />
      </label>
      <button class="btn">Create</button>
    </form>
  );
}

function BrandEditor({
  row,
  data,
  byId,
  byKey,
  save,
  ratingBusy,
  onAutoRate,
  openRow,
  back,
}: EditorProps) {
  const { profile } = row;
  const [renaming, setRenaming] = useState(false);
  const canRename = Boolean(profile && profile.display === profile.name && !row.rules.length);

  let kicker = 'Brand';
  if (row.kind === 'spelling') {
    kicker = row.rules.length ? 'Rule-based spelling' : 'Ambiguous spelling';
  }

  return (
    <article class="bm-editor">
      <button class="btn-text bm-back" onClick={back}>
        ← Brand list
      </button>
      <div class="bm-heading">
        <div class="bm-title">
          <h1>{row.label}</h1>
          <div class="bm-stats">
            <span class="bm-kicker">{kicker}</span>
            <span>·</span>
            <span>
              {count(row.open)} open · {count(row.total - row.open)} closed
              {row.pinned > 0 && ` · ${count(row.pinned)} pinned`}
              {row.aliases.length > 0 &&
                ` · ${count(row.aliases.length)} ${row.aliases.length === 1 ? 'alias' : 'aliases'}`}
            </span>
          </div>
        </div>
        {row.issue && <span class="bm-flag">{row.issue}</span>}
      </div>
      <div class="bm-top-grid">
        {profile && (
          <section class="bm-panel">
            <div class="bm-line">
              <h2>Rating &amp; notes</h2>
              <div class="bm-line-actions">
                {data.canAutoRate && profile.rating === null && (
                  <button
                    class="btn-text"
                    disabled={ratingBusy}
                    onClick={() => onAutoRate(profile)}
                    title="Ask the LLM to rate this brand now"
                  >
                    {ratingBusy ? 'Rating…' : 'Auto-rate'}
                  </button>
                )}
                {canRename && (
                  <button class="btn-text" onClick={() => setRenaming(!renaming)}>
                    {renaming ? 'Cancel rename' : 'Rename'}
                  </button>
                )}
              </div>
            </div>
            <Profile
              key={`${profile.id}:${profile.rating ?? ''}:${profile.notes ?? ''}`}
              brand={profile}
              save={save}
            />
            {canRename && renaming && (
              <div class="bm-rename">
                <p>
                  Renames this brand everywhere. If the spelling changes, “{profile.display}”
                  becomes an alias automatically.
                </p>
                <form
                  class="bm-inline"
                  onSubmit={event => {
                    event.preventDefault();
                    const name = inputValue(new FormData(event.currentTarget), 'name');
                    if (
                      name &&
                      name !== profile.name &&
                      confirm(`Rename “${profile.display}” to “${name}” everywhere?`)
                    ) {
                      void save(
                        { action: 'rename', target: profile.id, name },
                        `Renamed ${profile.display} to ${name}`,
                      ).then(result => {
                        if (result !== undefined) {
                          setRenaming(false);
                          openRow(name);
                        }
                      });
                    }
                  }}
                >
                  <label class="field">
                    Canonical name
                    <input required name="name" defaultValue={profile.name} />
                  </label>
                  <button class="btn">Rename</button>
                </form>
              </div>
            )}
          </section>
        )}
        <AliasesPanel row={row} brands={data.brands} byKey={byKey} save={save} openRow={openRow} />
      </div>
      {(row.total > 0 || row.rules.length > 0 || row.kind === 'spelling') && (
        <section class="bm-panel">
          <Rules row={row} brands={data.brands} byId={byId} save={save} />
        </section>
      )}
      <BrandLots key={row.key} row={row} data={data} byId={byId} save={save} />
    </article>
  );
}

function AliasesPanel({
  row,
  brands,
  byKey,
  save,
  openRow,
}: {
  row: BrandRow;
  brands: Brand[];
  byKey: Map<string, BrandRow>;
  save: Save;
  openRow: (name: string) => void;
}) {
  const { profile } = row;
  const [addQuery, setAddQuery] = useState('');
  const [mergingSelf, setMergingSelf] = useState(false);
  const [mergeQuery, setMergeQuery] = useState('');

  const canMergeSelf = !row.rules.length && (!profile || profile.display === profile.name);

  const absorbCandidates = useMemo(() => {
    if (!profile) {
      return [];
    }
    return brandMatches(brands, addQuery).filter(brand => {
      if (brand.id === profile.id || brand.display !== brand.name) {
        return false;
      }
      const other = byKey.get(nameKey(brand.display));
      return Boolean(other && !other.rules.length && !other.unresolved);
    });
  }, [brands, addQuery, profile, byKey]);

  const mergeTargets = useMemo(
    () => brandMatches(brands, mergeQuery).filter(brand => brand.id !== profile?.id),
    [brands, mergeQuery, profile?.id],
  );

  const duplicateChoices =
    !row.rules.length && row.duplicate ? mappingChoices(row, row.duplicate, byKey) : [];

  const doAlias = (from: string, target: Brand, affected: number, navigateToTarget: boolean) => {
    const isExistingBrand = Boolean(byKey.get(nameKey(from))?.profile);
    const scope = affected ? lotCount(affected) : 'future imports';
    const prompt = isExistingBrand
      ? `Merge “${from}” into “${target.display}”? “${from}” will become an alias and all its lots (${scope}) will move to “${target.display}”.`
      : `Add “${from}” as an alias for “${target.display}” (${scope})?`;
    if (!confirm(prompt)) {
      return;
    }
    void save(
      { action: 'alias', source: from, target: target.id },
      isExistingBrand
        ? `Merged ${from} into ${target.display}`
        : `Added alias ${from} → ${target.display}`,
    ).then(result => {
      if (result !== undefined) {
        setAddQuery('');
        setMergeQuery('');
        setMergingSelf(false);
        if (navigateToTarget) {
          openRow(target.display);
        }
      }
    });
  };

  const removeAlias = (aliasSource: string, affected: number) => {
    const scope = affected ? lotCount(affected) : 'future imports';
    if (!confirm(`Remove alias “${aliasSource}” and re-evaluate ${scope}?`)) {
      return;
    }
    void save(
      { action: 'alias', source: aliasSource, target: null },
      `Removed alias ${aliasSource}`,
    );
  };

  const trimmedAdd = addQuery.trim();
  const canAddRawAlias =
    Boolean(profile && trimmedAdd) &&
    nameKey(trimmedAdd) !== row.key &&
    !row.aliases.some(item => nameKey(item.source) === nameKey(trimmedAdd)) &&
    !absorbCandidates.some(brand => nameKey(brand.display) === nameKey(trimmedAdd));

  if (row.kind === 'spelling') {
    return (
      <section class="bm-panel">
        <div class="bm-line">
          <h2>Alias</h2>
        </div>
        {row.rules.length > 0 ? (
          <p>
            This spelling is split by matching rules below. Remove all rules if you want to alias
            the whole spelling to one brand instead.
          </p>
        ) : (
          <>
            <p>
              Map all unpinned “{row.source}” lots and future imports to a single canonical brand.
            </p>
            <div class="bm-picker">
              <input
                class="search"
                type="search"
                placeholder={`Alias “${row.source}” to brand…`}
                aria-label="Alias spelling to brand"
                value={mergeQuery}
                onInput={event => setMergeQuery(event.currentTarget.value)}
              />
              {mergeQuery && (
                <div class="bm-results">
                  {mergeTargets.map(brand => (
                    <button
                      key={brand.id}
                      onClick={() => doAlias(row.source, brand, row.total - row.pinned, true)}
                    >
                      Alias “{row.source}” → <strong>{brand.display}</strong>
                    </button>
                  ))}
                  {!mergeTargets.length && <span class="bm-no-results">No matching brands</span>}
                </div>
              )}
            </div>
          </>
        )}
      </section>
    );
  }

  return (
    <section class="bm-panel">
      <div class="bm-line">
        <h2>Aliases &amp; merge</h2>
        {canMergeSelf && profile && (
          <button
            class="btn-text"
            onClick={() => {
              setMergingSelf(!mergingSelf);
              setMergeQuery('');
            }}
          >
            {mergingSelf ? 'Cancel merge' : 'Merge into another…'}
          </button>
        )}
      </div>
      {row.rules.length > 0 ? (
        <p>This spelling uses matching rules. Remove all rules below before aliasing or merging.</p>
      ) : (
        <>
          {duplicateChoices.length > 0 && (
            <div class="bm-map">
              <strong>Possible duplicate: {row.duplicate?.display}</strong>
              {duplicateChoices.map(mapping => (
                <button
                  key={`${mapping.source}->${mapping.target.id}`}
                  class="btn btn-small"
                  onClick={() =>
                    doAlias(
                      mapping.source,
                      mapping.target,
                      mapping.count,
                      nameKey(mapping.source) === row.key,
                    )
                  }
                >
                  <span>
                    Merge “{mapping.source}” into <strong>{mapping.target.display}</strong>
                  </span>
                  <span>{affectedLabel(mapping.count)}</span>
                </button>
              ))}
            </div>
          )}
          {mergingSelf && profile && (
            <div class="bm-merge-box">
              <p>
                Merge <strong>{profile.display}</strong> into another brand. “{profile.display}”
                will become an alias and disappear from the brand list.
              </p>
              <div class="bm-picker">
                <input
                  class="search"
                  type="search"
                  placeholder={`Search target brand for “${profile.display}”…`}
                  aria-label="Search target brand to merge into"
                  value={mergeQuery}
                  onInput={event => setMergeQuery(event.currentTarget.value)}
                />
                {mergeQuery && (
                  <div class="bm-results">
                    {mergeTargets.map(brand => (
                      <button
                        key={brand.id}
                        onClick={() => doAlias(profile.display, brand, row.total, true)}
                      >
                        Merge “{profile.display}” → <strong>{brand.display}</strong>
                      </button>
                    ))}
                    {!mergeTargets.length && (
                      <button
                        onClick={() => {
                          const name = mergeQuery.trim();
                          if (!name) {
                            return;
                          }
                          void save(
                            { action: 'create', name, qualifier: null },
                            'Brand created.',
                          ).then(id => {
                            if (id) {
                              doAlias(
                                profile.display,
                                { id, name, display: name, rating: null, notes: null },
                                row.total,
                                true,
                              );
                            }
                          });
                        }}
                      >
                        + Create “{mergeQuery.trim()}” and merge into it
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
          {row.aliases.length > 0 ? (
            <div class="bm-incoming-list">
              {row.aliases.map(item => (
                <span class="bm-chip" key={item.source}>
                  <span class="bm-chip-name">
                    {item.source}
                    {item.total > 0 && <span class="muted"> ({count(item.total)})</span>}
                  </span>
                  <button
                    class="btn-text bm-chip-remove"
                    aria-label={`Remove alias ${item.source}`}
                    title="Remove alias"
                    onClick={() => removeAlias(item.source, item.total - item.pinned)}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          ) : (
            <p>No aliases yet. Add alternate spellings or absorb duplicate brands into this one.</p>
          )}
          {profile && (
            <div class="bm-picker bm-add-alias">
              <input
                class="search"
                type="search"
                placeholder={`Add alias or absorb brand into “${profile.display}”…`}
                aria-label="Add alias or absorb brand"
                value={addQuery}
                onInput={event => setAddQuery(event.currentTarget.value)}
              />
              {trimmedAdd && (
                <div class="bm-results">
                  {absorbCandidates.map(brand => {
                    const other = byKey.get(nameKey(brand.display));
                    return (
                      <button
                        key={brand.id}
                        onClick={() => doAlias(brand.display, profile, other?.total ?? 0, false)}
                      >
                        Merge “{brand.display}” into <strong>{profile.display}</strong>
                        {other && other.total > 0 && (
                          <span class="muted"> ({lotCount(other.total)})</span>
                        )}
                      </button>
                    );
                  })}
                  {canAddRawAlias && (
                    <button onClick={() => doAlias(trimmedAdd, profile, 0, false)}>
                      + Add “{trimmedAdd}” as alias → <strong>{profile.display}</strong>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}

function BrandLots({ row, data, byId, save }: Pick<EditorProps, 'row' | 'data' | 'byId' | 'save'>) {
  const { source, options, profile } = row;
  const brandId = row.kind === 'brand' ? profile?.id : undefined;
  const [finding, setFinding] = useState<number>();
  const [page, setPage] = useState(1);
  const [lots, setLots] = useState<BrandLot[]>();
  const [picked, setPicked] = useState<Set<number>>(() => new Set());
  const [anchor, setAnchor] = useState<number>();
  const [allUnresolved, setAllUnresolved] = useState(false);
  const [bulkFinding, setBulkFinding] = useState(false);
  const lotPanel = useRef<HTMLElement>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const pages = Math.ceil(row.total / brandPageSize);
  const clearSelection = () => {
    setPicked(new Set());
    setAnchor(undefined);
    setAllUnresolved(false);
    setBulkFinding(false);
  };
  const pinScope = brandId !== undefined ? { brandId } : { source };

  useEffect(() => {
    if (!row.total) {
      setLots([]);
      return;
    }
    let stale = false;
    setError('');
    setRefreshing(true);
    const req =
      brandId !== undefined ? fetchBrandLots({ brandId }, page) : fetchBrandLots({ source }, page);
    void req
      .then(result => {
        if (!stale) {
          setLots(result);
          setPicked(current => {
            if (!current.size) {
              return current;
            }
            const present = new Set(result.map(lot => lot.id));
            const next = new Set(Array.from(current).filter(id => present.has(id)));
            return next.size === current.size ? current : next;
          });
          setRefreshing(false);
        }
      })
      .catch(reason => {
        if (!stale) {
          setError(message(reason));
          setLots(undefined);
          setRefreshing(false);
        }
      });
    return () => {
      stale = true;
    };
  }, [brandId, source, page, data.sources, data.brands, row.total]);

  function showPage(next: number) {
    setFinding(undefined);
    clearSelection();
    setPage(next);
    lotPanel.current?.scrollIntoView({ block: 'start' });
  }
  const lotIds = lots ? lots.map(lot => lot.id) : [];
  const unresolvedIds = lots ? lots.filter(lot => lot.target === null).map(lot => lot.id) : [];
  const selectedLots = lots ? lots.filter(lot => picked.has(lot.id)) : [];
  const selectedCount = allUnresolved ? row.unresolved : selectedLots.length;
  const allPageSelected = lotIds.length > 0 && selectedLots.length === lotIds.length;
  const somePageSelected = selectedLots.length > 0 && !allPageSelected;
  const allPageUnresolvedSelected =
    unresolvedIds.length > 0 &&
    selectedLots.length === unresolvedIds.length &&
    unresolvedIds.every(id => picked.has(id));
  const canExpandUnresolved = allPageUnresolvedSelected && row.unresolved > unresolvedIds.length;
  const pinnedSelectedIds = selectedLots.filter(lot => lot.manual).map(lot => lot.id);
  const assignSelected = (target: Brand) => {
    if (allUnresolved) {
      if (
        !confirm(
          `Pin all ${lotCount(row.unresolved)} unresolved “${source}” lots to “${target.display}”?`,
        )
      ) {
        return;
      }
      void save(
        { action: 'pinUnresolved', source, target: target.id },
        `Pinned ${lotCount(row.unresolved)} to ${target.display}`,
      ).then(result => {
        if (result !== undefined) {
          clearSelection();
        }
      });
      return;
    }
    const ids = selectedLots.map(lot => lot.id);
    if (!ids.length) {
      return;
    }
    void save(
      { action: 'pin', ...pinScope, lotIds: ids, target: target.id },
      `Pinned ${lotCount(ids.length)} to ${target.display}`,
    ).then(result => {
      if (result !== undefined) {
        clearSelection();
      }
    });
  };
  const unpinSelected = () => {
    if (!pinnedSelectedIds.length) {
      return;
    }
    void save(
      { action: 'pin', ...pinScope, lotIds: pinnedSelectedIds, target: null },
      `Unpinned ${lotCount(pinnedSelectedIds.length)}`,
    ).then(result => {
      if (result !== undefined) {
        clearSelection();
      }
    });
  };
  return (
    <section class="bm-panel bm-lots" ref={lotPanel} aria-busy={refreshing} inert={refreshing}>
      <div class="bm-line">
        <h2>{brandId !== undefined ? `Lots for “${row.label}”` : `Lots spelled “${source}”`}</h2>
        <span class="muted">{count(row.total)} total</span>
      </div>
      {row.total > 0 ? (
        <p class="muted">
          {brandId !== undefined
            ? 'Includes lots matched via aliases and pinned lots. Shift-click checkboxes to select a range.'
            : 'Unresolved lots appear first. Assigning a brand pins it to just that lot. Shift-click checkboxes to select a range.'}
        </p>
      ) : (
        <p class="muted">No lots currently belong to “{row.label}”.</p>
      )}
      {error && <p role="alert">{error}</p>}
      {row.total > 0 && !lots && !error && <p>Loading lots…</p>}
      {lots && lots.length > 0 && (
        <div class="bm-bulk">
          <div class="bm-bulk-select">
            <label class="bm-check-label">
              <input
                type="checkbox"
                checked={allPageSelected || allUnresolved}
                ref={element => {
                  if (element) {
                    element.indeterminate = somePageSelected && !allUnresolved;
                  }
                }}
                onClick={() => {
                  if (allPageSelected || allUnresolved) {
                    clearSelection();
                  } else {
                    setPicked(new Set(lotIds));
                    setAllUnresolved(false);
                    setAnchor(undefined);
                  }
                }}
              />
              <span>{selectedCount ? `${count(selectedCount)} selected` : 'Select page'}</span>
            </label>
            {unresolvedIds.length > 0 && !allPageUnresolvedSelected && !allUnresolved && (
              <button
                class="btn-text"
                onClick={() => {
                  setPicked(new Set(unresolvedIds));
                  setAllUnresolved(false);
                  setAnchor(undefined);
                  setBulkFinding(false);
                }}
              >
                Unresolved ({count(unresolvedIds.length)})
              </button>
            )}
            {selectedCount > 0 && (
              <button class="btn-text" onClick={clearSelection}>
                Clear
              </button>
            )}
          </div>
          {canExpandUnresolved && (
            <div class="bm-bulk-banner">
              {allUnresolved ? (
                <>
                  All {count(row.unresolved)} unresolved lots for “{source}” are selected.{' '}
                  <button class="btn-text" onClick={() => setAllUnresolved(false)}>
                    Only this page
                  </button>
                </>
              ) : (
                <>
                  All {count(unresolvedIds.length)} unresolved lots on this page are selected.{' '}
                  <button class="btn-text" onClick={() => setAllUnresolved(true)}>
                    Select all {count(row.unresolved)} unresolved
                  </button>
                </>
              )}
            </div>
          )}
          {selectedCount > 0 && (
            <div class="bm-bulk-actions">
              {bulkFinding ? (
                <LotPicker
                  brands={data.brands}
                  done={target => {
                    setBulkFinding(false);
                    if (target) {
                      assignSelected(target);
                    }
                  }}
                />
              ) : (
                <>
                  <span class="muted">Pin to:</span>
                  {options.map(brand => (
                    <button
                      key={brand.id}
                      class="btn btn-small"
                      onClick={() => assignSelected(brand)}
                    >
                      {brand.display}
                    </button>
                  ))}
                  <button class="btn btn-small btn-outline" onClick={() => setBulkFinding(true)}>
                    Other brand…
                  </button>
                  {!allUnresolved && pinnedSelectedIds.length > 0 && (
                    <button class="btn-text" onClick={unpinSelected}>
                      Unpin ({count(pinnedSelectedIds.length)})
                    </button>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      )}
      {lots?.map(lot => {
        const showRaw = brandId !== undefined && lot.rawBrand && lot.rawBrand.trim() !== row.label;
        return (
          <div class={`bm-lot ${picked.has(lot.id) ? 'bm-lot-selected' : ''}`} key={lot.id}>
            <label class="bm-check">
              <input
                type="checkbox"
                aria-label={`Select lot ${lot.id}`}
                checked={picked.has(lot.id)}
                onClick={event => {
                  setAllUnresolved(false);
                  setPicked(current =>
                    toggleLotSelection(current, lotIds, lot.id, anchor, event.shiftKey),
                  );
                  setAnchor(lot.id);
                }}
              />
            </label>
            <a
              href={`${lot.open ? '/' : '/closed'}?lot=${lot.id}`}
              target="_blank"
              rel="noreferrer"
            >
              {lot.thumb && <img src={`${CDN}/${lot.thumb}`} alt="" loading="lazy" />}
              <span>
                <strong>{lotTitle(lot.title)}</strong>
                <small>
                  {[
                    lot.open ? 'Open' : 'Closed',
                    `#${lot.number || lot.id}`,
                    showRaw && `Spelled “${lot.rawBrand}”`,
                    lot.model,
                    lot.category,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </small>
              </span>
            </a>
            <div class="bm-assign">
              {finding === lot.id ? (
                <LotPicker
                  brands={data.brands}
                  done={target => {
                    setFinding(undefined);
                    if (target) {
                      void save(
                        { action: 'pin', ...pinScope, lotIds: [lot.id], target: target.id },
                        `Pinned to ${target.display}`,
                      );
                    }
                  }}
                />
              ) : (
                <>
                  <select
                    class="sort"
                    aria-label={`Assign lot ${lot.id}`}
                    value={lot.target ?? ''}
                    onChange={event => {
                      const target = Number(event.currentTarget.value);
                      event.currentTarget.value = String(lot.target ?? '');
                      if (target === -1) {
                        setFinding(lot.id);
                        return;
                      }
                      void save(
                        { action: 'pin', ...pinScope, lotIds: [lot.id], target },
                        `Pinned to ${byId.get(target)?.display}`,
                      );
                    }}
                  >
                    <option value="" disabled>
                      Unresolved
                    </option>
                    {options.map(brand => (
                      <option key={brand.id} value={brand.id}>
                        {brand.display}
                      </option>
                    ))}
                    <option value="-1">Find another brand…</option>
                  </select>
                  {lot.target !== null ? (
                    <button
                      class="btn-text"
                      onClick={() =>
                        void save(
                          {
                            action: 'pin',
                            ...pinScope,
                            lotIds: [lot.id],
                            target: lot.manual ? null : lot.target,
                          },
                          lot.manual ? 'Automatic matching restored' : 'Current brand pinned',
                        )
                      }
                    >
                      {lot.manual ? 'Unpin' : 'Pin match'}
                    </button>
                  ) : (
                    <small class="bm-warn">Needs review</small>
                  )}
                </>
              )}
            </div>
          </div>
        );
      })}
      {pages > 1 && (
        <div class="bm-line bm-pagination">
          <button
            class="btn btn-small btn-outline"
            disabled={page === 1}
            onClick={() => showPage(page - 1)}
          >
            Previous
          </button>
          {page} / {pages}
          <button
            class="btn btn-small btn-outline"
            disabled={page === pages}
            onClick={() => showPage(page + 1)}
          >
            Next
          </button>
        </div>
      )}
    </section>
  );
}
function LotPicker({ brands, done }: { brands: Brand[]; done: (brand?: Brand) => void }) {
  const [query, setQuery] = useState('');
  const results = brandMatches(brands, query);
  return (
    <div class="bm-lot-picker">
      <input
        type="search"
        class="search"
        aria-label="Search for lot brand"
        placeholder="Find brand…"
        value={query}
        onInput={event => setQuery(event.currentTarget.value)}
        onKeyDown={event => {
          if (event.key === 'Escape') {
            done();
          }
        }}
      />
      {results.map(brand => (
        <button class="btn-text" key={brand.id} onClick={() => done(brand)}>
          {brand.display}
        </button>
      ))}
      {query && !results.length && <small>No results</small>}
      <button class="btn-text" onClick={() => done()}>
        Cancel
      </button>
    </div>
  );
}

function Profile({ brand, save }: { brand: Brand; save: Save }) {
  const [rating, setRating] = useState(brand.rating);
  const [notes, setNotes] = useState(brand.notes ?? '');
  return (
    <form
      class="bm-profile"
      onSubmit={event => {
        event.preventDefault();
        void save(
          { action: 'rate', target: brand.id, rating, notes: notes.trim() || null },
          `Saved ${brand.display}`,
        );
      }}
    >
      <label class="field">
        Reputation
        <select
          value={rating ?? ''}
          onChange={event => setRating(Number(event.currentTarget.value) || null)}
        >
          <option value="">N/A · Unrated</option>
          {Object.entries(brandLabels).map(([value, label]) => (
            <option key={value} value={value}>
              {value} · {label}
            </option>
          ))}
        </select>
      </label>
      <label class="field">
        Notes
        <textarea
          value={notes}
          rows={3}
          maxLength={4000}
          placeholder="Type / origin · channel · caveat"
          onInput={event => setNotes(event.currentTarget.value)}
        />
      </label>
      <button
        class="btn"
        disabled={rating === brand.rating && notes.trim() === (brand.notes ?? '')}
      >
        Save
      </button>
    </form>
  );
}

const labels = { title: 'Title', model: 'Model', category: 'Category', itemType: 'Item type' };
function Rules({
  row,
  brands,
  byId,
  save,
}: {
  row: BrandRow;
  brands: Brand[];
  byId: Map<number, Brand>;
  save: Save;
}) {
  const { source } = row;
  const [collapsed, setCollapsed] = useSetting(KEYS.collapsed);
  const open =
    collapsed['brandRules'] === undefined
      ? row.rules.length > 0 || row.unresolved > 0
      : !collapsed['brandRules'];
  const [targetId, setTargetId] = useState<number | undefined>(() => row.options[0]?.id);
  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState(false);
  const target = (targetId ? byId.get(targetId) : undefined) ?? row.options[0];
  const options = row.options.slice();
  if (target && !options.includes(target)) {
    options.unshift(target);
  }
  const matches = useMemo(() => brandMatches(brands, query), [brands, query]);
  return (
    <details
      class="bm-rules bm-rules-panel"
      open={open}
      onToggle={event => {
        const next = event.currentTarget.open;
        if (next !== open) {
          setCollapsed({ ...collapsed, brandRules: !next });
        }
      }}
    >
      <summary>Matching rules &amp; qualifiers ({row.rules.length})</summary>
      <p>
        Use when one spelling belongs to multiple brands (e.g. Halo (Lighting) vs Halo (Baby)).
        Rules override aliases; all filled patterns must match.
      </p>
      {row.rules.map(rule => (
        <div class="bm-line bm-rule" key={rule.id}>
          <div class="bm-rule-info">
            <strong>{byId.get(rule.target)?.display}</strong>
            {patternFields.map(
              key =>
                rule[key] && (
                  <span class="bm-rule-pattern" key={key}>
                    {labels[key]}: <code>{rule[key]}</code>
                  </span>
                ),
            )}
          </div>
          <button
            class="btn-text"
            onClick={() => {
              if (confirm(`Remove this rule and re-evaluate “${source}”?`)) {
                void save({ action: 'removeRule', source, id: rule.id }, 'Rule removed');
              }
            }}
          >
            Remove
          </button>
        </div>
      ))}
      <div class="bm-rule-target">
        <div class="bm-picker">
          <input
            class="search"
            type="search"
            placeholder="Search rule target brand…"
            aria-label="Search rule target brand"
            value={query}
            onInput={event => setQuery(event.currentTarget.value)}
          />
          {query && (
            <div class="bm-results">
              {matches.map(brand => (
                <button
                  key={brand.id}
                  onClick={() => {
                    setTargetId(brand.id);
                    setQuery('');
                  }}
                >
                  {brand.display}
                </button>
              ))}
            </div>
          )}
        </div>
        <button class="btn-text" onClick={() => setCreating(!creating)}>
          {creating ? 'Cancel' : '+ New qualified brand'}
        </button>
      </div>
      {creating && (
        <CreateBrandForm
          defaultName={source}
          requireQualifier
          save={save}
          created={(_display, id) => {
            setCreating(false);
            setTargetId(id);
          }}
        />
      )}
      {options.length > 0 && (
        <div class="bm-options">
          {options.map(brand => (
            <button
              key={brand.id}
              aria-pressed={target?.id === brand.id}
              onClick={() => setTargetId(brand.id)}
            >
              {brand.display}
            </button>
          ))}
        </div>
      )}
      {target ? (
        <form
          class="bm-rule-form"
          onSubmit={event => {
            event.preventDefault();
            const form = event.currentTarget;
            const values = new FormData(form);
            const pattern = (key: string) => inputValue(values, key) || null;
            if (
              confirm(
                `Apply the new rule for ${target.display} to all unpinned “${source}” lots and future imports?`,
              )
            ) {
              void save(
                {
                  action: 'rule',
                  source,
                  target: target.id,
                  title: pattern('title'),
                  model: pattern('model'),
                  category: pattern('category'),
                  itemType: pattern('itemType'),
                },
                'Rule added',
              ).then(result => {
                if (result !== undefined) {
                  form.reset();
                }
              });
            }
          }}
        >
          <p>
            Match <strong>{target.display}</strong> (case-insensitive PostgreSQL regex):
          </p>
          <div class="bm-patterns">
            {patternFields.map(key => (
              <label key={key} class="field">
                {labels[key]}
                <input name={key} placeholder={key === 'title' ? 'e.g. mug|tumbler' : 'Any'} />
              </label>
            ))}
            <button class="btn">Add rule</button>
          </div>
        </form>
      ) : (
        <p>Choose or create a target brand above to add a rule.</p>
      )}
    </details>
  );
}
