// Background LLM extractor that pulls structured attributes from prose/highlights lot
// descriptions (or missing custom-category pinned attributes) into `manual_attrs`.
// Skips smart-home rubric attributes (handled by SmartHomeTagger) and never duplicates
// attributes already extracted by `extractDescriptionAttrs` or present in `manual_attrs`.
import { type Attrs, extractDescriptionAttrs } from '../shared/attrs';
import { brandModelKey } from '../shared/identity';
import type { CustomCategory } from '../shared/keys';
import { byCode } from '../shared/sortKey';
import { ms } from '../shared/time';
import { isRecord, prop } from './json';
import { DEFAULT_MODEL, DEFAULT_URL, LlmClient, LlmError, parseJsonReply } from './llm';
import { log, Waker } from './log';
import type { ManualAttrInput, Store } from './store';

export const ATTR_BATCH = 15;
export const ATTR_BATCH_WINDOW = Duration.from({ minutes: 15 });
const MIN_DESC_LEN = 40;
const MAX_DESC_CHARS = 1200;
const MAX_AUTO_ATTRS_FOR_PROSE = 2;
const MAX_ATTRS_PER_ITEM = 12;
const MAX_NAME_LEN = 60;
const MAX_VALUE_LEN = 100;
const RETRY = Duration.from({ minutes: 15 });

const SMART_HOME_ATTRS = new Set([
  'smart home enabled',
  'smart home ecosystem',
  'matter',
  'local control',
  'local control method',
]);

const PROMPT = `You extract concrete product attributes from liquidation-auction lot descriptions so they appear as catalog filter facets.

Rules:
- Extract ONLY concrete, verifiable facts explicitly stated in the description (never guess, infer, or invent).
- Focus on useful shopper facets: Color, Finish, Material, Shape, Pattern, Mount Type, Power Source, Voltage, Wattage, Lumens, Color Temperature, Capacity, Weight Capacity, Number of Pieces, Package Quantity, Number of Shelves, Dimensions (Overall), Features, Includes, Certifications, plus any "Wanted facets" or "Common facets for this type" listed for the item.
- Reuse canonical facet names from "Wanted facets" / "Common facets" when applicable; keep values short and clean (e.g. "Matte Black", "500 lb", "120V", "24 in", "Stainless Steel").
- Do NOT repeat any attribute already listed in "Already extracted".
- Do NOT extract smart home rubric attributes (Smart Home Enabled, Smart Home Ecosystem, Matter, Local Control, Local Control Method).
- If a description has no concrete missing attributes, return an empty attrs array for that item.
- Split distinct multi-value lists into separate {name, value} entries with the same name (e.g. two Features entries).

Reply ONLY with valid JSON: {"items":[{"index":1,"attrs":[{"name":"Color","value":"Matte Black"}]}]}`;

export interface ExtractedAttr {
  name: string;
  value: string;
}

/** Parse JSON `{ items: [{ index, attrs: [{ name, value }] }] }` for 1-based indexes `1..n`. */
export function parseExtractedAttrs(reply: string, n: number): Map<number, ExtractedAttr[]> {
  const out = new Map<number, ExtractedAttr[]>();
  const parsed = parseJsonReply(reply);
  const list = prop(parsed, 'items');
  if (!Array.isArray(list)) {
    return out;
  }
  for (const entry of list) {
    if (!isRecord(entry)) {
      continue;
    }
    const index = Number(entry['index']);
    if (!Number.isInteger(index) || index < 1 || index > n) {
      continue;
    }
    const rawAttrs = entry['attrs'];
    if (!Array.isArray(rawAttrs)) {
      continue;
    }
    const attrs: ExtractedAttr[] = [];
    const seen = new Set<string>();
    for (const a of rawAttrs) {
      if (!isRecord(a)) {
        continue;
      }
      const name = typeof a['name'] === 'string' ? a['name'].trim().replace(/\s+/g, ' ') : '';
      const value = typeof a['value'] === 'string' ? a['value'].trim().replace(/\s+/g, ' ') : '';
      if (!name || !value || name.length > MAX_NAME_LEN || value.length > MAX_VALUE_LEN) {
        continue;
      }
      if (SMART_HOME_ATTRS.has(name.toLowerCase())) {
        continue;
      }
      const dedup = `${name.toLowerCase()}\n${value.toLowerCase()}`;
      if (seen.has(dedup)) {
        continue;
      }
      seen.add(dedup);
      attrs.push({ name, value });
      if (attrs.length >= MAX_ATTRS_PER_ITEM) {
        break;
      }
    }
    out.set(index, attrs);
  }
  return out;
}

type AttrTarget = { brand: string; model: string } | { title: string } | { lotId: number };

interface Candidate {
  key: string;
  target: AttrTarget;
  title: string;
  brand: string | null;
  model: string | null;
  itemType: string | null;
  description: string;
  existingNames: Set<string>;
  existingPairs: Set<string>;
  wantedAttrs: string[];
}

function pinnedAttrsByType(categories: readonly CustomCategory[]): Map<string, string[]> {
  const byValue = new Map(categories.map(c => [`custom:${c.id ?? c.name}`, c]));
  const out = new Map<string, Set<string>>();
  for (const cat of categories) {
    const pinned = new Set<string>();
    let cur: CustomCategory | undefined = cat;
    const seen = new Set<string>();
    while (cur && !seen.has(cur.id ?? cur.name)) {
      seen.add(cur.id ?? cur.name);
      for (const a of cur.pinnedAttrs ?? []) {
        pinned.add(a.trim().toLowerCase());
      }
      cur = cur.parent ? byValue.get(cur.parent) : undefined;
    }
    if (!pinned.size) {
      continue;
    }
    for (const t of cat.types) {
      const set = out.getOrInsertComputed(t.toLowerCase(), () => new Set());
      for (const a of pinned) {
        set.add(a);
      }
    }
  }
  return new Map([...out.entries()].map(([t, set]) => [t, [...set].toSorted()]));
}

function addExisting(attrs: Attrs | undefined, names: Set<string>, pairs: Set<string>): boolean {
  if (!attrs) {
    return false;
  }
  let hasNonSmart = false;
  for (const [name, values] of Object.entries(attrs)) {
    const lowerName = name.trim().toLowerCase();
    if (!lowerName) {
      continue;
    }
    if (!SMART_HOME_ATTRS.has(lowerName)) {
      hasNonSmart = true;
    }
    names.add(lowerName);
    for (const v of values) {
      pairs.add(`${lowerName}\n${v.trim().toLowerCase()}`);
    }
  }
  return hasNonSmart;
}

const normDesc = (desc: Nullable<string>) => (desc ?? '').replace(/\s+/g, ' ').trim();

export class AttrExtractor {
  private readonly llm: LlmClient;
  private readonly waker = new Waker();
  private readonly processed = new Set<string>();
  private pendingSince: Instant | null = null;

  constructor(
    private readonly store: Pick<
      Store,
      'openLotsWithDetails' | 'customCategories' | 'commonAttrsForTypes' | 'addManualAttrs'
    >,
    key: string,
    url = DEFAULT_URL,
    private readonly model = DEFAULT_MODEL,
    fetchImpl: typeof fetch = fetch,
    private readonly batchWindow = ATTR_BATCH_WINDOW,
  ) {
    this.llm = new LlmClient(key, url, model, fetchImpl);
  }

  wake(): void {
    this.waker.wake();
  }

  async runForever(signal?: AbortSignal): Promise<void> {
    for (;;) {
      if (signal?.aborted) {
        return;
      }
      let nextWait: Duration | null = null;
      try {
        nextWait = await this.extractAll();
      } catch (e) {
        log.error('attribute extraction crashed', e);
      }
      const wait = nextWait && ms(nextWait) < ms(RETRY) ? nextWait : RETRY;
      await this.waker.wait(wait, signal);
    }
  }

  /**
   * Extract missing attributes for eligible open lots. Full batches (`ATTR_BATCH`) send
   * immediately; smaller remainders wait up to `batchWindow` unless `flush` is true.
   */
  async extractAll({ flush = false } = {}): Promise<Duration | null> {
    const [lots, categories] = await Promise.all([
      this.store.openLotsWithDetails(),
      this.store.customCategories(),
    ]);
    const pinnedByType = pinnedAttrsByType(categories);

    // Check which titles without a brand+model share identical descriptions across open lots.
    const titleDescs = new Map<string, Set<string>>();
    for (const lot of lots) {
      if (brandModelKey(lot)) {
        continue;
      }
      const d = normDesc(lot.description);
      if (d) {
        titleDescs.getOrInsertComputed(lot.title, () => new Set()).add(d);
      }
    }

    const candidates = new Map<string, Candidate>();
    const activeKeys = new Set<string>();
    for (const lot of lots) {
      const desc = (lot.description ?? '').trim();
      if (desc.length < MIN_DESC_LEN) {
        continue;
      }
      const bm = brandModelKey(lot);
      let key: string;
      let target: AttrTarget;
      if (bm) {
        key = `bm\n${bm}`;
        target = {
          brand: (lot.brand ?? '').trim().replace(/\s+/g, ' '),
          model: (lot.model ?? '').trim().replace(/\s+/g, ' '),
        };
      } else if ((titleDescs.get(lot.title)?.size ?? 0) <= 1) {
        key = `title\n${lot.title}`;
        target = { title: lot.title };
      } else {
        key = `lot\n${lot.id}`;
        target = { lotId: lot.id };
      }
      activeKeys.add(key);
      if (this.processed.has(key) || candidates.has(key)) {
        continue;
      }

      const autoAttrs = extractDescriptionAttrs(desc);
      const existingNames = new Set<string>();
      const existingPairs = new Set<string>();
      addExisting(autoAttrs, existingNames, existingPairs);
      const hasNonSmartManual = addExisting(lot.manualAttrs, existingNames, existingPairs);

      const typeLower = lot.itemType?.toLowerCase() ?? null;
      const wanted = (typeLower ? (pinnedByType.get(typeLower) ?? []) : []).filter(
        a => !existingNames.has(a),
      );
      const needsProse =
        Object.keys(autoAttrs).length <= MAX_AUTO_ATTRS_FOR_PROSE && !hasNonSmartManual;
      if (!needsProse && !wanted.length) {
        continue;
      }

      candidates.set(key, {
        key,
        target,
        title: lot.title,
        brand: lot.brand ?? null,
        model: lot.model ?? null,
        itemType: lot.itemType ?? null,
        description: desc,
        existingNames,
        existingPairs,
        wantedAttrs: wanted,
      });
    }

    for (const k of this.processed) {
      if (!activeKeys.has(k)) {
        this.processed.delete(k);
      }
    }

    const pending = [...candidates.values()].toSorted((a, b) =>
      byCode(a.title.toLowerCase(), b.title.toLowerCase()),
    );
    if (!pending.length) {
      this.pendingSince = null;
      return null;
    }

    const now = Temporal.Now.instant();
    const windowMs = ms(this.batchWindow);
    const toSend: { batch: Candidate[]; clearsPending: boolean }[] = [];
    let start = 0;
    for (; start + ATTR_BATCH <= pending.length; start += ATTR_BATCH) {
      toSend.push({ batch: pending.slice(start, start + ATTR_BATCH), clearsPending: false });
    }
    const remainder = pending.slice(start);
    let nextWait: Duration | null = null;
    if (!remainder.length) {
      this.pendingSince = null;
    } else {
      const firstSeen = (this.pendingSince ??= now);
      const elapsedMs = now.epochMilliseconds - firstSeen.epochMilliseconds;
      if (flush || elapsedMs >= windowMs) {
        toSend.push({ batch: remainder, clearsPending: true });
      } else {
        nextWait = Duration.from({ milliseconds: Math.max(1, windowMs - elapsedMs) });
      }
    }

    const total = toSend.sumBy(e => e.batch.length);
    if (!total) {
      return nextWait;
    }
    log.info(`extracting attributes for ${total} items`);
    let insertedTotal = 0;
    try {
      for (const { batch, clearsPending } of toSend) {
        const types = batch.map(c => c.itemType).filter((t): t is string => Boolean(t));
        const commonByType = await this.store.commonAttrsForTypes(types);
        const extracted = await this.ask(batch, commonByType);
        const rows: ManualAttrInput[] = [];
        for (const [i, candidate] of batch.entries()) {
          const attrs = extracted.get(i + 1) ?? [];
          for (const attr of attrs) {
            const pairKey = `${attr.name.toLowerCase()}\n${attr.value.toLowerCase()}`;
            if (candidate.existingPairs.has(pairKey)) {
              continue;
            }
            rows.push({ ...candidate.target, name: attr.name, value: attr.value });
          }
          this.processed.add(candidate.key);
        }
        if (rows.length) {
          insertedTotal += await this.store.addManualAttrs(rows);
        }
        if (clearsPending) {
          this.pendingSince = null;
        }
      }
    } catch (e) {
      if (!(e instanceof LlmError)) {
        throw e;
      }
      log.warn(`attribute extraction stopped after ${insertedTotal} rows added: ${e.message}`);
      return RETRY;
    }
    log.info(`extracted ${insertedTotal} attribute rows across ${total} items`);
    return nextWait;
  }

  /** Ask the model to extract missing attributes for one batch of candidates. */
  async ask(
    batch: readonly Candidate[],
    commonByType: ReadonlyMap<string, string[]>,
  ): Promise<Map<number, ExtractedAttr[]>> {
    const blocks = batch.map((c, i) => {
      const meta = [
        c.brand ? `Brand: ${c.brand}` : '',
        c.model ? `Model: ${c.model}` : '',
        c.itemType ? `Type: ${c.itemType}` : '',
      ].filter(Boolean);
      const lines = [`[${i + 1}] ${c.title}${meta.length ? ` (${meta.join(' | ')})` : ''}`];
      if (c.wantedAttrs.length) {
        lines.push(`Wanted facets: ${c.wantedAttrs.join(', ')}`);
      }
      const common = c.itemType ? (commonByType.get(c.itemType.toLowerCase()) ?? []) : [];
      const unusedCommon = common.filter(a => !c.existingNames.has(a.toLowerCase()));
      if (unusedCommon.length) {
        lines.push(`Common facets for this type: ${unusedCommon.join(', ')}`);
      }
      if (c.existingNames.size) {
        lines.push(`Already extracted: ${[...c.existingNames].toSorted().join(', ')}`);
      }
      const desc = c.description.replace(/\s+/g, ' ').trim();
      const clipped =
        desc.length > MAX_DESC_CHARS ? `${desc.slice(0, MAX_DESC_CHARS - 1).trimEnd()}…` : desc;
      lines.push(`Description: ${clipped}`);
      return lines.join('\n');
    });

    const { content, raw } = await this.llm.complete(
      [
        { role: 'system', content: PROMPT },
        { role: 'user', content: blocks.join('\n\n') },
      ],
      { maxTokens: 180 * batch.length + 512, json: true },
    );
    const parsed = parseExtractedAttrs(content, batch.length);
    if (!parsed.size && batch.length) {
      log.warn(
        `attribute extraction for ${batch.length} items with ${this.model} returned no items; content=${JSON.stringify(content)} response=${JSON.stringify(raw).slice(0, 1000)}`,
      );
    }
    return parsed;
  }
}
