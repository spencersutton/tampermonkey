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
  brandMatches,
  type BrandGroup,
  type BrandRow,
  indexBrands,
  mappingChoices,
  nameKey,
  toggleLotSelection,
} from '../logic/brandManager';
import { editBrand, fetchBrandLots, fetchBrands } from '../server/api';
import { useSetting } from '../server/settings';

const groups: BrandGroup[] = ['Review', 'All', 'Unrated', 'Mapped'];
function inputValue(form: FormData, key: string) {
  const value = form.get(key);
  return typeof value === 'string' ? value.trim() : '';
}
const lotCount = (value: number) => `${count(value)} ${value === 1 ? 'lot' : 'lots'}`;
const message = (reason: unknown) => (reason instanceof Error ? reason.message : String(reason));
type Save = (edit: BrandEdit, success: string) => Promise<number | null | undefined>;

export function BrandsPage() {
  const [data, setData] = useState<BrandDirectory>();
  const [group, setGroup] = useState<BrandGroup>('Review');
  const [query, setQuery] = useState(() => new URLSearchParams(location.search).get('brand') ?? '');
  const [selected, setSelected] = useState(() => nameKey(query));
  const [creating, setCreating] = useState(false);
  const [limit, setLimit] = useState(60);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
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
  const active = rows.find(row => row.key === selected) ?? rows[0];
  useEffect(() => {
    void fetchBrands()
      .then(setData)
      .catch(reason => setError(message(reason)));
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
        {data && <span class="bm-total">{count(data.brands.length)} canonical brands</span>}
      </header>
      {(error || notice || busy) && (
        <div class={`bm-notice ${error ? 'bad' : ''}`} role="status">
          {error || notice || 'Saving…'}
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
                placeholder="Search all names and aliases"
                aria-label="Search all names and aliases"
                value={query}
                onInput={event => search(event.currentTarget.value)}
              />
              <div class="bm-tabs">
                {groups.map(tab => (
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
                {count(rows.length)} names <span>Open / Total</span>
              </div>
              {rows.slice(0, limit).map(row => (
                <button
                  key={row.key}
                  class="bm-row"
                  aria-current={active === row}
                  onClick={() => {
                    setSelected(row.key);
                    setError('');
                  }}
                >
                  <span>
                    <strong>{row.source}</strong>
                    <small class={row.issue ? 'bm-warn' : ''}>{row.issue || rowLabel(row)}</small>
                  </span>
                  <span class="bm-count">
                    {count(row.open)} / {count(row.total)}
                  </span>
                </button>
              ))}
              {rows.length > limit && (
                <button class="btn-text bm-more" onClick={() => setLimit(limit + 60)}>
                  Show more
                </button>
              )}
              {!rows.length && (
                <p class="muted bm-empty">
                  {filter ? 'No matching names.' : 'Nothing left in this queue.'}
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
  if (row.rules.length) {
    return 'Matching rules';
  }
  if (row.alias) {
    return `→ ${row.profile?.display}`;
  }
  if (row.pinned) {
    return `${row.pinned} pinned`;
  }
  if (!row.total) {
    return 'Canonical brand';
  }
  return row.profile?.rating ? `Rated ${row.profile.rating} / 5` : 'Unrated';
}

interface EditorProps {
  row: BrandRow;
  byKey: Map<string, BrandRow>;
  data: BrandDirectory;
  byId: Map<number, Brand>;
  save: Save;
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

function BrandEditor({ row, data, byId, byKey, save, openRow, back }: EditorProps) {
  const { source, profile } = row;
  const [renaming, setRenaming] = useState(false);
  const canRename = profile && profile.display === profile.name && !row.alias && !row.rules.length;
  const mapName = (from: string, target: Brand | null, affected: number) => {
    const scope = affected ? `${lotCount(affected)} and future imports` : 'future imports';
    const question = target
      ? `Alias “${from}” → “${target.display}” for ${scope}?`
      : `Remove the alias for “${from}” and re-evaluate ${affected ? lotCount(affected) : 'future imports'}?`;
    if (confirm(`${question} Pinned lots will not change.`)) {
      return save(
        { action: 'alias', source: from, target: target?.id ?? null },
        target ? `Aliased ${from} → ${target.display}` : `Removed alias for ${from}`,
      );
    }
    return Promise.resolve(undefined);
  };
  let kicker = 'Brand';
  if (row.alias) {
    kicker = 'Aliased spelling';
  } else if (row.rules.length) {
    kicker = 'Rule-based spelling';
  } else if (row.unresolved && !profile) {
    kicker = 'Unresolved spelling';
  }
  return (
    <article class="bm-editor">
      <button class="btn-text bm-back" onClick={back}>
        ← Brand list
      </button>
      <div class="bm-heading">
        <div class="bm-title">
          <h1>{source}</h1>
          <div class="bm-stats">
            <span class="bm-kicker">{kicker}</span>
            <span>·</span>
            <span>
              {count(row.open)} open · {count(row.total - row.open)} closed · {count(row.pinned)}{' '}
              pinned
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
              {row.alias && (
                <button class="btn-text" onClick={() => openRow(profile.display)}>
                  Shared with {profile.display} →
                </button>
              )}
              {canRename && (
                <button class="btn-text" onClick={() => setRenaming(!renaming)}>
                  {renaming ? 'Cancel rename' : 'Rename'}
                </button>
              )}
            </div>
            <Profile key={profile.id} brand={profile} save={save} />
            {canRename && renaming && (
              <div class="bm-rename">
                <p>Renames this brand everywhere and keeps “{profile.display}” as an alias.</p>
                <form
                  class="bm-inline"
                  onSubmit={event => {
                    event.preventDefault();
                    const name = inputValue(new FormData(event.currentTarget), 'name');
                    if (
                      name &&
                      name !== profile.name &&
                      confirm(
                        `Rename “${profile.display}” to “${name}” everywhere? The original spelling will still match.`,
                      )
                    ) {
                      void save(
                        { action: 'rename', target: profile.id, name },
                        `Renamed ${profile.display} to ${name}`,
                      ).then(result => {
                        if (result !== undefined) {
                          setRenaming(false);
                        }
                      });
                    }
                  }}
                >
                  <label class="field">
                    Canonical spelling
                    <input required name="name" defaultValue={profile.name} />
                  </label>
                  <button class="btn">Rename</button>
                </form>
              </div>
            )}
          </section>
        )}
        <AliasPanel
          row={row}
          brands={data.brands}
          byKey={byKey}
          save={save}
          mapName={mapName}
          openRow={openRow}
        />
      </div>
      {(row.total > 0 || row.rules.length > 0) && (
        <section class="bm-panel">
          <Rules row={row} brands={data.brands} byId={byId} save={save} />
        </section>
      )}
      <BrandLots key={row.key} row={row} data={data} byId={byId} save={save} />
    </article>
  );
}

function AliasPanel({
  row,
  brands,
  byKey,
  save,
  mapName,
  openRow,
}: {
  row: BrandRow;
  brands: Brand[];
  byKey: Map<string, BrandRow>;
  save: Save;
  mapName: (
    from: string,
    target: Brand | null,
    affected: number,
  ) => Promise<number | null | undefined>;
  openRow: (name: string) => void;
}) {
  const { source, profile } = row;
  const [query, setQuery] = useState('');
  const [pending, setPending] = useState<Brand>();
  const candidates = useMemo(
    () =>
      brandMatches(brands, query).filter(brand => {
        const key = nameKey(brand.display);
        return key !== row.key && !byKey.get(key)?.alias;
      }),
    [brands, query, row.key, byKey],
  );
  const duplicateChoices =
    !pending && !row.alias && row.duplicate ? mappingChoices(row, row.duplicate, byKey) : [];
  const pendingChoices = pending ? mappingChoices(row, pending, byKey) : [];
  const applyChoice = (from: string, target: Brand, affected: number) => {
    void mapName(from, target, affected).then(result => {
      if (result !== undefined) {
        setPending(undefined);
        setQuery('');
      }
    });
  };
  return (
    <section class="bm-panel">
      <div class="bm-line">
        <h2>Alias</h2>
        {row.alias && profile && (
          <button
            class="btn-text"
            onClick={() => void mapName(source, null, row.total - row.pinned)}
          >
            Remove alias
          </button>
        )}
      </div>
      {row.rules.length > 0 ? (
        <p>This spelling uses matching rules. Remove all rules below before setting an alias.</p>
      ) : (
        <>
          {row.alias && profile ? (
            <div class="bm-status">
              <span>
                “{source}” →{' '}
                <button class="btn-text bm-inline-link" onClick={() => openRow(profile.display)}>
                  <strong>{profile.display}</strong>
                </button>
              </span>
              <span class="muted">Applies to unpinned lots &amp; future imports</span>
            </div>
          ) : (
            <p>
              Redirect a spelling to a canonical brand for all unpinned lots and future imports.
              Pinned lots stay unchanged.
            </p>
          )}
          {duplicateChoices.length > 0 && (
            <div class="bm-map">
              <strong>Possible duplicate: {row.duplicate?.display}</strong>
              {duplicateChoices.map(mapping => (
                <button
                  key={`${mapping.source}->${mapping.target.id}`}
                  class="btn btn-small"
                  onClick={() => applyChoice(mapping.source, mapping.target, mapping.count)}
                >
                  <span>
                    Alias “{mapping.source}” → <strong>{mapping.target.display}</strong>
                  </span>
                  <span>{affectedLabel(mapping.count)}</span>
                </button>
              ))}
            </div>
          )}
          <div class="bm-picker">
            <input
              class="search"
              type="search"
              placeholder={
                row.alias ? 'Change alias target…' : 'Search a brand to alias to or from…'
              }
              aria-label="Search a brand to alias"
              value={query}
              onInput={event => {
                setQuery(event.currentTarget.value);
                setPending(undefined);
              }}
            />
            {query && (
              <div class="bm-results">
                {candidates.map(brand => (
                  <button
                    key={brand.id}
                    onClick={() => {
                      setPending(brand);
                      setQuery('');
                    }}
                  >
                    {brand.display}
                  </button>
                ))}
                {!candidates.length && (
                  <button
                    onClick={() => {
                      const name = query.trim();
                      if (!name) {
                        return;
                      }
                      void save({ action: 'create', name, qualifier: null }, 'Brand created.').then(
                        id => {
                          if (id) {
                            setPending({ id, name, display: name, rating: null, notes: null });
                            setQuery('');
                          }
                        },
                      );
                    }}
                  >
                    + Create “{query.trim()}”
                  </button>
                )}
              </div>
            )}
          </div>
          {pending && (
            <div class="bm-map bm-pending">
              <div class="bm-line">
                <strong>Choose alias direction</strong>
                <button class="btn-text" onClick={() => setPending(undefined)}>
                  Cancel
                </button>
              </div>
              {pendingChoices.length > 0 ? (
                pendingChoices.map(mapping => (
                  <button
                    key={`${mapping.source}->${mapping.target.id}`}
                    class="btn btn-small"
                    onClick={() => applyChoice(mapping.source, mapping.target, mapping.count)}
                  >
                    <span>
                      Alias “{mapping.source}” → <strong>{mapping.target.display}</strong>
                    </span>
                    <span>{affectedLabel(mapping.count)}</span>
                  </button>
                ))
              ) : (
                <p>
                  No valid alias direction between “{source}” and “{pending.display}”.
                </p>
              )}
            </div>
          )}
        </>
      )}
      {!row.alias && row.incomingAliases.length > 0 && (
        <div class="bm-incoming">
          <strong>Aliased to “{profile?.display}”</strong>
          <div class="bm-incoming-list">
            {row.incomingAliases.map(aliasSource => {
              const aliasRow = byKey.get(nameKey(aliasSource));
              const affected = aliasRow ? aliasRow.total - aliasRow.pinned : 0;
              return (
                <span class="bm-chip" key={aliasSource}>
                  <button class="btn-text bm-chip-name" onClick={() => openRow(aliasSource)}>
                    {aliasSource}
                    {aliasRow && aliasRow.total > 0 && (
                      <span class="muted"> ({count(aliasRow.total)})</span>
                    )}
                  </button>
                  <button
                    class="btn-text bm-chip-remove"
                    aria-label={`Remove alias ${aliasSource}`}
                    title="Remove alias"
                    onClick={() => void mapName(aliasSource, null, affected)}
                  >
                    ×
                  </button>
                </span>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}

function BrandLots({ row, data, byId, save }: Pick<EditorProps, 'row' | 'data' | 'byId' | 'save'>) {
  const { source, options } = row;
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
  useEffect(() => {
    if (!row.total) {
      return;
    }
    let stale = false;
    setError('');
    setRefreshing(true);
    void fetchBrandLots(source, page)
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
  }, [source, page, data.sources, row.total]);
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
      { action: 'pin', source, lotIds: ids, target: target.id },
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
      { action: 'pin', source, lotIds: pinnedSelectedIds, target: null },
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
        <h2>Lots spelled “{source}”</h2>
        <span class="muted">{count(row.total)} total</span>
      </div>
      {row.total > 0 ? (
        <p class="muted">
          Unresolved lots appear first. Assigning a brand pins it to just that lot. Shift-click
          checkboxes to select a range.
        </p>
      ) : (
        <p class="muted">No lots currently use the spelling “{source}”.</p>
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
      {lots?.map(lot => (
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
          <a href={`${lot.open ? '/' : '/closed'}?lot=${lot.id}`} target="_blank" rel="noreferrer">
            {lot.thumb && <img src={`${CDN}/${lot.thumb}`} alt="" loading="lazy" />}
            <span>
              <strong>{lotTitle(lot.title)}</strong>
              <small>
                {[lot.open ? 'Open' : 'Closed', `#${lot.number || lot.id}`, lot.model, lot.category]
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
                      { action: 'pin', source, lotIds: [lot.id], target: target.id },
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
                      { action: 'pin', source, lotIds: [lot.id], target },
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
                          source,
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
      ))}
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
