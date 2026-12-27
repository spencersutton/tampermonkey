// Lot fields as the view sees them: brand, model, description and attributes,
// preferring the newest client detail cache, plus each lot's prepared search text.

import { attrValueComparator, extractAttrs, type Attrs } from '../../shared/attrs';
import { identityKey } from '../../shared/identity';
import type { ItemDetails, ItemIdentity } from '../../shared/names';
import { prepareDoc, type PreparedDoc } from '../../shared/search';

export function itemIdentity(
  item: ItemIdentity & { id: number },
  details?: ItemDetails,
): ItemIdentity {
  return {
    title: item.title,
    brand: details?.brands.has(item.id) ? details.brands.get(item.id) : item.brand,
    model: details?.models.has(item.id) ? details.models.get(item.id) : item.model,
  };
}

/** The lot's brand, from the newest detail cache when there is one. */
export function brandOf(lot: Lot, details?: ItemDetails): string | null {
  const brand = itemIdentity(lot, details).brand?.trim();
  return brand || null;
}

/** Brand facet key: case and spacing ignored, so "DEWALT" and "DeWalt " are one brand. */
export const brandKey = identityKey;

/** The lot's model, from the newest detail cache when there is one. */
export function modelOf(lot: Lot, details?: ItemDetails): string | null {
  const model = itemIdentity(lot, details).model?.trim();
  return model || null;
}

/** Model facet key: case and spacing ignored, so "DCD771" and "dcd771 " are one model. */
export const modelKey = identityKey;

export function brandRatingOf(lot: Lot, details?: ItemDetails) {
  const brand = brandOf(lot, details);
  return brand ? (details?.brandRatings?.get(brandKey(brand)) ?? 0) : 0;
}

/** A lot's description, preferring the newest client detail cache when present. */
export function itemDescription(
  item: { id: number; description?: Nullable<string> },
  details?: ItemDetails,
): Nullable<string> {
  return details?.descriptions?.has(item.id) ? details.descriptions.get(item.id) : item.description;
}

const attrsCache = new WeakMap<Lot, { description: Nullable<string>; attrs: Attrs }>();

/** Extracted attributes for a lot, using the newest cached description when present. */
export function lotAttrs(lot: Lot, details?: ItemDetails): Attrs {
  const description = itemDescription(lot, details);
  const hit = attrsCache.get(lot);
  if (hit && hit.description === description) {
    return hit.attrs;
  }
  const attrs = extractAttrs(lot, description);
  attrsCache.set(lot, { description, attrs });
  return attrs;
}

/**
 * Distinct existing values for `attrName` across `lots` sharing `lot`'s item type, sorted in
 * natural attribute-value order.
 */
export function attrValueSuggestions(
  lot: Lot,
  attrName: string,
  lots: Iterable<Lot>,
  details?: ItemDetails,
): string[] {
  const typeKey = lot.itemType?.trim().toLowerCase();
  const nameKey = attrName.trim().toLowerCase();
  if (!typeKey || !nameKey) {
    return [];
  }
  const byValue = new Map<string, Map<string, number>>();
  for (const other of lots) {
    if (other.itemType?.trim().toLowerCase() !== typeKey) {
      continue;
    }
    const attrs = lotAttrs(other, details);
    for (const [name, values] of Object.entries(attrs)) {
      if (name.toLowerCase() !== nameKey) {
        continue;
      }
      for (const value of values) {
        const key = value.toLowerCase();
        const spellings = byValue.getOrInsertComputed(key, () => new Map());
        spellings.set(value, (spellings.get(value) ?? 0) + 1);
      }
    }
  }
  const result: string[] = [];
  for (const spellings of byValue.values()) {
    let best = '';
    let bestCount = -1;
    for (const [spelling, count] of spellings) {
      if (count > bestCount) {
        best = spelling;
        bestCount = count;
      }
    }
    if (best) {
      result.push(best);
    }
  }
  return result.toSorted(attrValueComparator(result, attrName));
}

/** Prepared search text per lot, reused until the lot or its cached details change. */
const docCache = new WeakMap<
  Lot,
  {
    brand: Nullable<string>;
    model: Nullable<string>;
    description: Nullable<string>;
    doc: PreparedDoc;
  }
>();

/** A lot's searchable fields, with brand, model and description from the newest detail cache. */
export function docOf(lot: Lot, details?: ItemDetails): PreparedDoc {
  const { brand, model } = itemIdentity(lot, details);
  const description = itemDescription(lot, details);
  const hit = docCache.get(lot);
  if (hit && hit.brand === brand && hit.model === model && hit.description === description) {
    return hit.doc;
  }
  const doc = prepareDoc({
    title: lot.title,
    lotNumber: lot.lot_number,
    brand,
    model,
    itemType: lot.itemType,
    description,
  });
  docCache.set(lot, { brand, model, description, doc });
  return doc;
}
