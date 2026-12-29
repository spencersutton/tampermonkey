import { brandModelKey } from '../shared/identity';
import { cleanType } from '../shared/itemtype';
import { byCode } from '../shared/sortKey';
// Item types: a short plain name for what each lot is ("pressure washer",
// "area rug"), so the app can sort lots by type and make a category of one type
// in a click.
//
// An LLM behind any OpenAI-compatible chat completions API names them (by
// default DeepSeek V4.1 Flash on nano-gpt.com). Types are stored by brand/model,
// with exact-title fallback when either identity is missing, so a relisted lot
// costs nothing, and labelling runs in its own loop after each pull. Titles go
// in batches from one site category at a time, alphabetically, with the types
// that category already uses, so the same kind of item gets the same name. A
// failed request leaves the rest for the next run; lots without a type yet just
// sort and categorize by title as before.
import { ms } from '../shared/time';
import { DEFAULT_MODEL, DEFAULT_URL, LlmClient, LlmError } from './llm';
import { log, Waker } from './log';
import type { Store } from './store';

export { DEFAULT_MODEL, DEFAULT_URL };
export const BATCH = 40; // titles per request
export const VOCAB = 600; // types already in use sent with each request
export const BATCH_WINDOW = Duration.from({ minutes: 15 }); // max wait before flushing a partial batch
const MAX_BATCH_DESCRIPTION = 140; // max description snippet chars sent per item in a batch
const RETRY = Duration.from({ minutes: 15 }); // how often to try again after a failure, with no pull to wake it

const PROMPT = `You name the kind of item in lot titles from a liquidation auction (customer returns and overstock from home improvement and big-box stores).

For each numbered item (title, plus optional brand, model, or description snippet), reply with the same number and its item type: the plain, generic name a shopper would use for what the item is, so that every lot of the same kind gets exactly the same name. Trust the title and description over the site category, which can be coarse or wrong.

Rules:
- Lowercase, usually 1 to 3 words, and singular ("pressure washer", "area rug", "garbage disposal", "ceiling fan", "mini fridge", "toilet seat") — except keep natural plurals for items always named or sold as pairs/plural ("scissors", "pliers", "shears", "gloves", "boots", "safety glasses", "headphones", "blinds", "string lights"; not "scissor", "plier", "glove", "boot").
- Leave out brand, model, size, capacity, voltage, power source (cordless, electric, battery, gas), color, finish, material, style, quantity and pack count ("wall cabinet", not "plywood cabinet"; "lawn mower", not "electric lawn mower"). Keep a qualifier only when it makes a different kind of item ("mini fridge" is not a "refrigerator", "hammer drill" is not a "drill driver").
- Use the usual store name, not slang or a variant: "string trimmer", not "weed wacker"; "battery", not "battery pack".
- For parts and accessories, name the part, not what it fits, adding what it's for only when the part's name alone is vague: "surface cleaner", "drill bit set", "vacuum filter", "faucet cartridge", "band saw blade", "diamond blade".
- A power tool sold with batteries, a charger or a bag is still that tool: "Drill/Driver Kit with 2 Batteries" is a "drill driver". Batteries sold with a charger ("Battery and Charger Starter Kit") are a "battery". Two or more different power tools sold together are a "power tool combo kit".
- A set of bits, blades or hand tools is named for what's in it: "Drill & Drive Set (42-Pieces)" is a "drill bit set"; also "socket set", "screwdriver set".
- No slashes: "drill driver", not "drill/driver".
- Reuse a type from "Types already in use" whenever the item is that kind of thing; make up a new type only for a different kind of item.

Reply with one line per title, like "3: area rug", and nothing else.`;

export class LabelError extends LlmError {}

export interface NewItemType {
  type: string;
  siteCategory: string;
  samples: string[];
}

/** {index: type} from lines like "3: area rug", for indexes 1..n. */
export function parseReply(reply: string, n: number): Map<number, string> {
  const out = new Map<number, string>();
  for (const line of reply.split(/\r\n|\r|\n/)) {
    const m = /^\s*(\d+)\s*[:.)-]\s*(.+)/.exec(line);
    const i = Number(m?.[1]);
    const t = m?.[2] ? cleanType(m[2]) : '';
    if (i >= 1 && i <= n && t) {
      out.set(i, t);
    }
  }
  return out;
}

export class Labeller {
  /** Called after a pass saves one or more labels (e.g. to refresh duplicate groups). */
  afterLabel: () => void = () => {};
  /** Called with brand-new item types not previously in `item_types` or `custom_category_types`. */
  onNewTypes: (types: NewItemType[]) => void = () => {};
  private readonly llm: LlmClient;
  private readonly waker = new Waker();
  private readonly pendingSince = new Map<string | null, Instant>();

  constructor(
    private readonly store: Pick<Store, 'untypedItems' | 'commonTypes' | 'saveLotTypes'> &
      Partial<Pick<Store, 'existingItemTypes'>>,
    key: string,
    url = DEFAULT_URL,
    private readonly model = DEFAULT_MODEL,
    fetchImpl: typeof fetch = fetch,
    private readonly batchWindow = BATCH_WINDOW,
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
        nextWait = await this.labelAll();
      } catch (e) {
        log.error('item type labelling crashed', e); // keep the loop alive no matter what
      }
      const wait = nextWait && ms(nextWait) < ms(RETRY) ? nextWait : RETRY;
      await this.waker.wait(wait, signal);
    }
  }

  /**
   * Label items not covered by a saved identity or title fallback. Full batches (`BATCH` items)
   * send immediately; smaller per-category remainders wait up to `batchWindow` to accumulate more
   * items unless `flush` is true. Returns the shortest remaining wait for deferred items, or null.
   */
  async labelAll({ flush = false } = {}): Promise<Duration | null> {
    const byCategory = new Map<string | null, Lot[]>();
    const labels = new Map<string | null, string>();
    const seen = new Set<string>();
    for (const lot of await this.store.untypedItems()) {
      const identity = brandModelKey(lot);
      const key = identity ? `identity\n${identity}` : `title\n${lot.title}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      const { value } = lot.category;
      byCategory.getOrInsertComputed(value, () => []).push(lot);
      labels.set(value, lot.category.label || 'Other');
    }
    for (const value of this.pendingSince.keys()) {
      if (!byCategory.has(value)) {
        this.pendingSince.delete(value);
      }
    }
    if (!byCategory.size) {
      return null;
    }

    const now = Temporal.Now.instant();
    const windowMs = ms(this.batchWindow);
    const toSend: { value: string | null; batch: Lot[]; clearsPending: boolean }[] = [];
    let minWaitMs: number | null = null;

    for (const [value, items] of byCategory) {
      items.sort((a, b) => byCode(a.title.toLowerCase(), b.title.toLowerCase()));
      let start = 0;
      for (; start + BATCH <= items.length; start += BATCH) {
        toSend.push({ value, batch: items.slice(start, start + BATCH), clearsPending: false });
      }
      const remainder = items.slice(start);
      if (!remainder.length) {
        this.pendingSince.delete(value);
        continue;
      }
      const firstSeen = this.pendingSince.getOrInsertComputed(value, () => now);
      const elapsedMs = now.epochMilliseconds - firstSeen.epochMilliseconds;
      if (flush || elapsedMs >= windowMs) {
        toSend.push({ value, batch: remainder, clearsPending: true });
      } else {
        const remainingMs = Math.max(1, windowMs - elapsedMs);
        minWaitMs = minWaitMs === null ? remainingMs : Math.min(minWaitMs, remainingMs);
      }
    }

    const total = toSend.sumBy(entry => entry.batch.length);
    if (!total) {
      return minWaitMs === null ? null : Duration.from({ milliseconds: minWaitMs });
    }
    log.info(`labelling item types for ${total} titles`);
    let done = 0;
    const newTypes = new Map<string, NewItemType>();
    try {
      for (const { value, batch, clearsPending } of toSend) {
        const siteCategory = labels.get(value) ?? 'Other';
        const types = await this.ask(
          siteCategory,
          batch.map(lot => lot.title),
          await this.store.commonTypes(value, VOCAB),
          batch,
        );
        const pairs: [Lot, string][] = types
          .entries()
          .map(([i, t]): [Lot, string] => [batch[i - 1]!, t])
          .toArray();
        const existing = this.store.existingItemTypes
          ? await this.store.existingItemTypes(pairs.map(([, t]) => t))
          : new Set<string>();
        await this.store.saveLotTypes(pairs);
        for (const [lot, t] of pairs) {
          const lower = t.toLowerCase();
          if (existing.has(lower)) {
            continue;
          }
          const entry = newTypes.getOrInsertComputed(lower, () => ({
            type: lower,
            siteCategory,
            samples: [],
          }));
          if (entry.samples.length < 3 && !entry.samples.includes(lot.title)) {
            entry.samples.push(lot.title);
          }
        }
        if (clearsPending) {
          this.pendingSince.delete(value);
        }
        done += types.size;
      }
    } catch (e) {
      if (!(e instanceof LlmError)) {
        throw e;
      }
      log.warn(`item type labelling stopped after ${done} of ${total} titles: ${e.message}`);
      return RETRY;
    } finally {
      if (newTypes.size) {
        this.onNewTypes([...newTypes.values()]);
      }
      if (done) {
        this.afterLabel();
      }
    }
    log.info(`labelled ${done} of ${total} titles`);
    return minWaitMs === null ? null : Duration.from({ milliseconds: minWaitMs });
  }

  /** {1-based index into titles: type} from the model. */
  async ask(
    category: string,
    titles: string[],
    vocab: string[],
    details?: (Pick<Lot, 'brand' | 'model' | 'description'> | undefined)[],
  ): Promise<Map<number, string>> {
    const formatBatchLine = (title: string, i: number) => {
      const info = details?.[i];
      const brand = info?.brand?.trim();
      const model = info?.model?.trim();
      const desc = info?.description?.replace(/\s+/g, ' ').trim();
      const meta = [brand ? `Brand: ${brand}` : '', model ? `Model: ${model}` : ''].filter(Boolean);
      const parts = [`${i + 1}: ${title}`];
      if (meta.length) {
        parts.push(`[${meta.join(' | ')}]`);
      }
      if (desc) {
        const snippet =
          desc.length > MAX_BATCH_DESCRIPTION
            ? `${desc.slice(0, MAX_BATCH_DESCRIPTION - 1).trimEnd()}…`
            : desc;
        parts.push(`— ${snippet}`);
      }
      return parts.join(' ');
    };
    const user = [
      `Site category: ${category}`,
      `Types already in use: ${vocab.length ? vocab.join(', ') : '(none yet)'}`,
      '',
      'Titles:',
      ...titles.map(formatBatchLine),
    ].join('\n');
    let content: string;
    let raw: unknown;
    try {
      ({ content, raw } = await this.llm.complete(
        [
          { role: 'system', content: PROMPT },
          { role: 'user', content: user },
        ],
        { maxTokens: 16 * titles.length + 2048 },
      ));
    } catch (e) {
      if (e instanceof LlmError) {
        throw new LabelError(e.message);
      }
      throw e;
    }
    const types = parseReply(content, titles.length);
    if (!types.size && titles.length) {
      log.warn(
        `item type labelling for ${titles.length} titles in ${JSON.stringify(category)} with ${this.model} returned no types; content=${JSON.stringify(content)} response=${JSON.stringify(raw).slice(0, 1000)}`,
      );
    }
    return types;
  }
}
