// Catalog search engine backed by MiniSearch: in-memory inverted index with
// field weighting, prefix matching and fuzzy typo tolerance.
import MiniSearch from 'minisearch';

/** The searchable text of one lot. */
export interface SearchDoc {
  id: number;
  title: string;
  lotNumber: string;
  brand?: Nullable<string>;
  model?: Nullable<string>;
  itemType?: string | undefined;
  description?: Nullable<string>;
}

export interface SearchOptions {
  includeDescription?: boolean;
}

const WEIGHTS = {
  itemType: 6,
  brand: 5,
  model: 4,
  lotNumber: 4,
  title: 3,
  description: 1.5,
} as const;

type DocField = keyof typeof WEIGHTS;

const BASE_FIELDS: DocField[] = ['itemType', 'brand', 'model', 'lotNumber', 'title'];
const ALL_FIELDS: DocField[] = [...BASE_FIELDS, 'description'];

interface IndexedDoc {
  id: number;
  title: string;
  lotNumber: string;
  brand: string;
  model: string;
  itemType: string;
  description: string;
}

function normalizeDoc(doc: SearchDoc): IndexedDoc {
  return {
    id: doc.id,
    title: doc.title,
    lotNumber: doc.lotNumber,
    brand: doc.brand ?? '',
    model: doc.model ?? '',
    itemType: doc.itemType ?? '',
    description: doc.description ?? '',
  };
}

function sameDoc(a: IndexedDoc, b: IndexedDoc): boolean {
  return (
    a.title === b.title &&
    a.lotNumber === b.lotNumber &&
    a.brand === b.brand &&
    a.model === b.model &&
    a.itemType === b.itemType &&
    a.description === b.description
  );
}

/**
 * Incrementally synced MiniSearch index over catalog lots. Only added, changed or removed documents
 * touch the underlying index.
 */
export class SearchIndex {
  private readonly index = new MiniSearch<IndexedDoc>({
    fields: ALL_FIELDS,
    searchOptions: {
      combineWith: 'AND',
      prefix: true,
      fuzzy: term => (term.length > 3 ? 0.2 : false),
      boost: WEIGHTS,
    },
  });
  private readonly docs = new Map<number, IndexedDoc>();

  sync(docs: Iterable<SearchDoc>): void {
    const seen = new Set<number>();
    for (const raw of docs) {
      const next = normalizeDoc(raw);
      seen.add(next.id);
      const prev = this.docs.get(next.id);
      if (!prev) {
        this.index.add(next);
        this.docs.set(next.id, next);
      } else if (!sameDoc(prev, next)) {
        this.index.replace(next);
        this.docs.set(next.id, next);
      }
    }
    for (const id of this.docs.keys()) {
      if (!seen.has(id)) {
        this.index.discard(id);
        this.docs.delete(id);
      }
    }
  }

  /** Search the synced index, returning matching lot ids mapped to relevance scores. */
  search(query: string, opts: SearchOptions = {}): Map<number, number> {
    const q = query.trim();
    if (!q) {
      return new Map();
    }
    const fields = opts.includeDescription ? ALL_FIELDS : BASE_FIELDS;
    const hits = this.index.search(q, { fields });
    const scores = new Map<number, number>();
    for (const hit of hits) {
      if (typeof hit.id === 'number') {
        scores.set(hit.id, hit.score);
      }
    }
    return scores;
  }
}
