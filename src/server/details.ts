import type { RawLotDetail } from '../shared/lot';
import { sleep as pause } from '../shared/time';
import { isRecord } from './json';
import { log, Waker } from './log';
import { ApiError, type SiteApi } from './site';
import type { Store } from './store';

export const DETAIL_PAUSE = Duration.from({ milliseconds: 500 }); // between detail requests
const RETRY = Duration.from({ minutes: 15 }); // retry after a failure, with no pull to wake it
const PROGRESS_EVERY = 10; // log progress every N detail requests during a pass

export type DetailsStore = Pick<Store, 'pendingDetails' | 'hasLotDetail' | 'saveLotDetail'>;

export class Details {
  /** Called after a pass saves one or more details (e.g. to refresh groups/history and item types). */
  afterFetch: () => void = () => {};
  private readonly waker = new Waker();
  private readonly missing = new Set<number>(); // 404s seen in this process

  constructor(
    private readonly store: DetailsStore,
    private readonly site: Pick<SiteApi, 'get'>,
    private readonly sleep: (d: Duration) => Promise<unknown> = pause,
  ) {}

  wake(): void {
    this.waker.wake();
  }

  async runForever(signal?: AbortSignal): Promise<void> {
    for (;;) {
      await this.waker.wait(RETRY, signal);
      if (signal?.aborted) {
        return;
      }
      try {
        await this.fetchMissing();
      } catch (e) {
        log.error('fetching lot details crashed', e); // keep the loop alive no matter what
      }
    }
  }

  async fetchMissing(): Promise<number> {
    const allPending = await this.store.pendingDetails();
    const pendingIds = new Set(allPending.map(row => row.id));
    for (const id of this.missing) {
      if (!pendingIds.has(id)) {
        this.missing.delete(id);
      }
    }
    const pending = allPending.filter(row => !this.missing.has(row.id));
    const total = pending.length;
    if (!total) {
      const skipped = this.missing.size ? `, ${this.missing.size} skipped 404` : '';
      log.info(`lot details: up to date (0 pending${skipped})`);
      return 0;
    }
    log.info(`fetching details of ${total} lots`);
    let done = 0;
    let attempted = 0;
    let notFound = 0;
    let invalid = 0;
    let alreadySaved = 0;
    let remaining = total;
    const extras = () => {
      const parts: string[] = [];
      if (notFound) {
        parts.push(`${notFound} 404`);
      }
      if (invalid) {
        parts.push(`${invalid} invalid`);
      }
      if (alreadySaved) {
        parts.push(`${alreadySaved} already saved`);
      }
      return parts.length ? `, ${parts.join(', ')}` : '';
    };
    try {
      for (const row of pending) {
        remaining -= 1;
        if (await this.store.hasLotDetail(row.id)) {
          alreadySaved += 1;
          continue;
        }
        const path = `/v1/auctions/lots/${row.auctionPeriod}/${row.id}/`;
        let raw: Record<string, unknown>;
        try {
          raw = await this.site.get(path);
        } catch (e) {
          if (e instanceof ApiError && e.status === 404) {
            this.missing.add(row.id);
            notFound += 1;
            attempted += 1;
            if (notFound === 1) {
              log.warn(`lot detail 404 for ${path}`);
            } else {
              log.debug(`lot detail 404 for ${path}`);
            }
            if (attempted % PROGRESS_EVERY === 0 && remaining > 0) {
              log.info(`lot details: ${done} fetched, ${remaining} remaining${extras()}`);
            }
            await this.sleep(DETAIL_PAUSE);
            continue;
          }
          log.warn(
            `lot details stopped after ${done} fetched (${remaining} remaining${extras()}): ${String(e)}`,
          );
          return done;
        }
        attempted += 1;
        if (isRecord(raw) && raw['id'] === row.id) {
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the site's lot detail (see tests/fixtures/site)
          await this.store.saveLotDetail(raw as unknown as RawLotDetail);
          done += 1;
          log.debug(`fetched lot detail ${row.auctionPeriod}/${row.id}`);
        } else {
          invalid += 1;
          if (invalid === 1) {
            log.warn(`lot detail for ${path} missing or mismatched id`);
          } else {
            log.debug(`lot detail for ${path} missing or mismatched id`);
          }
        }
        if (attempted % PROGRESS_EVERY === 0 && remaining > 0) {
          log.info(`lot details: ${done} fetched, ${remaining} remaining${extras()}`);
        }
        await this.sleep(DETAIL_PAUSE);
      }
      log.info(`fetched ${done} lot details${extras()}`);
      return done;
    } finally {
      if (done > 0) {
        this.afterFetch();
      }
    }
  }
}
