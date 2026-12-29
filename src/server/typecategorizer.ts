// Auto-assigns brand-new item types (invented by Labeller) to existing custom categories.
// Runs only on newly introduced item types so existing uncategorized types or manual removals
// are never overridden.
import type { CustomCategory } from '../shared/keys';
import { byCode } from '../shared/sortKey';
import type { NewItemType } from './itemtypes';
import { isRecord, prop } from './json';
import { DEFAULT_MODEL, DEFAULT_URL, LlmClient, LlmError, parseJsonReply } from './llm';
import { log, Waker } from './log';
import type { Store } from './store';

export const CATEGORY_BATCH = 30;
const MAX_EXAMPLE_TYPES = 15;
const RETRY = Duration.from({ minutes: 15 });

const PROMPT = `You assign newly created liquidation-auction item types to the best matching custom category from the user's category tree.

Rules:
- Choose the single most specific custom category id that clearly fits the item type (prefer a specific child category over a broader parent when the child fits).
- If NO custom category is a clear, natural fit, set categoryId to null — do NOT force unrelated items into a loosely related category.
- Only use exact category ids from the provided "Custom categories" list.

Reply ONLY with valid JSON: {"assignments":[{"type":"...","categoryId":"..." | null}]}`;

/** Format a custom category's full ancestor path (e.g. "Tools › Power Tools › Drills"). */
export function formatCategoryPath(
  cat: CustomCategory,
  byValue: ReadonlyMap<string, CustomCategory>,
  siteLabels: ReadonlyMap<string, string>,
): string {
  const id = cat.id ?? cat.name;
  const parts = [cat.name.trim()];
  const seen = new Set([`custom:${id}`]);
  let parent = cat.parent;
  while (parent && !seen.has(parent)) {
    seen.add(parent);
    const p = byValue.get(parent);
    if (p) {
      parts.push(p.name.trim());
      parent = p.parent;
    } else {
      const siteLabel = siteLabels.get(parent);
      if (siteLabel) {
        parts.push(siteLabel);
      }
      break;
    }
  }
  return parts.toReversed().join(' › ');
}

/** Parse JSON `{ assignments: [{ type, categoryId }] }` keeping only valid types & category ids. */
export function parseCategoryAssignments(
  reply: string,
  validTypes: ReadonlySet<string>,
  validCategoryIds: ReadonlySet<string>,
): Map<string, string | null> {
  const out = new Map<string, string | null>();
  const parsed = parseJsonReply(reply);
  const list = prop(parsed, 'assignments');
  if (!Array.isArray(list)) {
    return out;
  }
  for (const entry of list) {
    if (!isRecord(entry)) {
      continue;
    }
    const rawType = typeof entry['type'] === 'string' ? entry['type'].trim().toLowerCase() : '';
    if (!rawType || !validTypes.has(rawType)) {
      continue;
    }
    const rawCat = entry['categoryId'];
    if (rawCat === null) {
      out.set(rawType, null);
    } else if (typeof rawCat === 'string' && validCategoryIds.has(rawCat.trim())) {
      out.set(rawType, rawCat.trim());
    }
  }
  return out;
}

export class TypeCategorizer {
  private readonly llm: LlmClient;
  private readonly waker = new Waker();
  private readonly pending = new Map<string, NewItemType>();

  constructor(
    private readonly store: Pick<
      Store,
      'customCategories' | 'siteCategories' | 'assignCustomCategoryTypes'
    >,
    key: string,
    url = DEFAULT_URL,
    private readonly model = DEFAULT_MODEL,
    fetchImpl: typeof fetch = fetch,
  ) {
    this.llm = new LlmClient(key, url, model, fetchImpl);
  }

  wake(): void {
    this.waker.wake();
  }

  /** Queue newly introduced item types for custom-category assignment. */
  enqueue(items: readonly NewItemType[]): void {
    let added = false;
    for (const item of items) {
      const type = item.type.trim().toLowerCase();
      if (!type) {
        continue;
      }
      const existing = this.pending.get(type);
      if (existing) {
        for (const s of item.samples) {
          if (existing.samples.length < 3 && !existing.samples.includes(s)) {
            existing.samples.push(s);
          }
        }
      } else {
        this.pending.set(type, {
          type,
          siteCategory: item.siteCategory,
          samples: item.samples.slice(0, 3),
        });
        added = true;
      }
    }
    if (added) {
      this.wake();
    }
  }

  async runForever(signal?: AbortSignal): Promise<void> {
    for (;;) {
      if (signal?.aborted) {
        return;
      }
      try {
        await this.categorizePending();
      } catch (e) {
        log.error('custom category auto-assignment crashed', e);
      }
      await this.waker.wait(RETRY, signal);
    }
  }

  /** Assign all queued new item types to matching custom categories. Returns number assigned. */
  async categorizePending(): Promise<number> {
    if (!this.pending.size) {
      return 0;
    }
    const [categories, siteLabels] = await Promise.all([
      this.store.customCategories(),
      this.store.siteCategories(),
    ]);
    if (!categories.length) {
      this.pending.clear();
      return 0;
    }
    const alreadyMapped = new Set<string>();
    for (const c of categories) {
      for (const t of c.types) {
        alreadyMapped.add(t.toLowerCase());
      }
    }
    const queue: NewItemType[] = [];
    for (const [type, item] of this.pending) {
      if (alreadyMapped.has(type)) {
        this.pending.delete(type);
      } else {
        queue.push(item);
      }
    }
    if (!queue.length) {
      return 0;
    }
    queue.sort((a, b) => byCode(a.type, b.type));
    log.info(`auto-categorizing ${queue.length} new item types`);
    let assigned = 0;
    try {
      for (let start = 0; start < queue.length; start += CATEGORY_BATCH) {
        const batch = queue.slice(start, start + CATEGORY_BATCH);
        const result = await this.ask(batch, categories, siteLabels);
        const pairs: [string, string][] = [];
        for (const [type, catId] of result) {
          if (catId !== null) {
            pairs.push([catId, type]);
          }
        }
        if (pairs.length) {
          assigned += await this.store.assignCustomCategoryTypes(pairs);
        }
        for (const item of batch) {
          this.pending.delete(item.type);
        }
      }
    } catch (e) {
      if (!(e instanceof LlmError)) {
        throw e;
      }
      log.warn(`custom category auto-assignment stopped after ${assigned} assigned: ${e.message}`);
      return assigned;
    }
    log.info(`auto-assigned ${assigned} of ${queue.length} new item types to custom categories`);
    return assigned;
  }

  /** Ask the model to map one batch of new item types to custom category ids. */
  async ask(
    items: readonly NewItemType[],
    categories: readonly CustomCategory[],
    siteLabels: ReadonlyMap<string, string>,
  ): Promise<Map<string, string | null>> {
    const byValue = new Map(categories.map(c => [`custom:${c.id ?? c.name}`, c]));
    const catLines = categories
      .map(c => {
        const id = c.id ?? c.name;
        const path = formatCategoryPath(c, byValue, siteLabels);
        const examples = c.types.slice(0, MAX_EXAMPLE_TYPES).join(', ');
        return {
          path,
          line: `id=${id} | ${path}${examples ? ` | Examples: ${examples}` : ''}`,
        };
      })
      .toSorted((a, b) => byCode(a.path.toLowerCase(), b.path.toLowerCase()))
      .map(x => x.line);

    const itemLines = items.map(item => {
      const samples = item.samples.length ? ` | Samples: ${item.samples.join(' ; ')}` : '';
      return `type=${item.type} | Site category: ${item.siteCategory}${samples}`;
    });

    const user = [
      'Custom categories:',
      ...catLines,
      '',
      'New item types to assign:',
      ...itemLines,
    ].join('\n');

    const { content, raw } = await this.llm.complete(
      [
        { role: 'system', content: PROMPT },
        { role: 'user', content: user },
      ],
      { maxTokens: 60 * items.length + 512, json: true },
    );
    const validTypes = new Set(items.map(i => i.type));
    const validCategoryIds = new Set(categories.map(c => c.id ?? c.name));
    const parsed = parseCategoryAssignments(content, validTypes, validCategoryIds);
    if (!parsed.size && items.length) {
      log.warn(
        `custom category auto-assignment for ${items.length} types with ${this.model} returned no assignments; content=${JSON.stringify(content)} response=${JSON.stringify(raw).slice(0, 1000)}`,
      );
    }
    return parsed;
  }
}
