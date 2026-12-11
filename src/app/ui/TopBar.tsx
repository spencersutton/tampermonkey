// The header shared by the catalog (/) and the closed lots page (/closed).
import type { ComponentChildren } from 'preact';

import { Icon } from './icons';

interface Props {
  page: 'open' | 'closed';
  /** The page's search box. */
  search: ComponentChildren;
  sort: string;
  sorts: readonly (readonly [value: string, label: string])[];
  onSort: (value: string) => void;
  /** Active filter count, shown on the Filters button. */
  filters: number;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  /** Extra content in the Filters button (e.g. the catalog's new-lot count). */
  filtersExtra?: ComponentChildren;
}

/** Brand, Open / Closed page links, search, sort and the (mobile) Filters button. */
export function TopBar({
  page,
  search,
  sort,
  sorts,
  onSort,
  filters,
  sidebarOpen,
  onToggleSidebar,
  filtersExtra,
}: Props) {
  const link = (to: Props['page'], href: string, label: string) => (
    <a
      class={`topbar-link ${page === to ? 'on' : ''}`}
      href={href}
      aria-current={page === to ? 'page' : undefined}
    >
      {label}
    </a>
  );
  return (
    <header class="topbar">
      <a class="brand" href="/" title="TL Catalog home">
        TL <span>Catalog</span>
      </a>
      <nav class="topbar-nav" aria-label="Pages">
        {link('open', '/', 'Open')}
        {link('closed', '/closed', 'Closed')}
      </nav>
      {search}
      <select
        class="sort"
        aria-label="Sort"
        value={sort}
        onChange={e => onSort(e.currentTarget.value)}
      >
        {sorts.map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
      <button
        type="button"
        class="btn btn-outline filters-toggle"
        onClick={onToggleSidebar}
        aria-expanded={sidebarOpen}
      >
        <Icon name="filter" /> Filters{filters ? ` (${filters})` : ''}
        {filtersExtra}
      </button>
    </header>
  );
}
