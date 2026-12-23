// The open-lot catalog: reading lots back whole, writing full pulls and
// partial updates, and marking lots that left the catalog as closed.
import { dequal } from 'dequal';

import { endsAtMs, type LotImage, type Standing } from '../../shared/lot';
import {
  batches,
  type CatalogMeta,
  type Param,
  type Queryable,
  toInt,
  toOptInt,
  valuePlaceholders,
} from './db';
import { ItemStore } from './items';
import {
  closedRow,
  endsAtColumn,
  LOT_COLUMN_COUNT,
  LOT_COLUMNS,
  LOT_UPDATE_SET,
  lotRow,
  upsertClosedSql,
} from './schema';

/**
 * Keep static DB-owned fields from `existing`, taking only live, account, and computed fields from
 * `incoming`.
 */
function mergeExistingLot(existing: Lot, incoming: Lot, keepAccount: boolean): Lot {
  // A pull's pages can be older than what's stored: a bid or lot detail saved while the pull ran.
  const live = incoming.version >= existing.version ? incoming : existing;
  const endsAt =
    incoming.version === existing.version &&
    incoming.status === 'live' &&
    existing.status === 'live' &&
    endsAtMs(existing) > endsAtMs(incoming)
      ? existing.ends_at
      : live.ends_at;
  const account = keepAccount ? existing : incoming;
  const merged: Lot = {
    ...existing,
    current_price: live.current_price,
    ends_at: endsAt,
    status: live.status,
    version: live.version,
    bid_count: live.bid_count,
    next_min_increment: live.next_min_increment,
    your_standing: account.your_standing,
    is_watchlisted: account.is_watchlisted,
    has_bid: account.has_bid,
  };
  if (incoming.firstSeenAt !== undefined) {
    merged.firstSeenAt = incoming.firstSeenAt;
  } else {
    delete merged.firstSeenAt;
  }
  if (incoming.pastCloses !== undefined) {
    merged.pastCloses = incoming.pastCloses;
  } else {
    delete merged.pastCloses;
  }
  if (incoming.groupId !== undefined) {
    merged.groupId = incoming.groupId;
  } else {
    delete merged.groupId;
  }
  return merged;
}

export interface LotPatch {
  version?: number;
  current_price?: number;
  bid_count?: number;
  next_min_increment?: number;
  ends_at?: string;
  status?: string;
  your_standing?: Standing | null;
  is_watchlisted?: boolean;
  has_bid?: boolean;
  /** Ignore the whole patch when `version` is older than what is stored (for detail GETs). */
  requireFreshVersion?: boolean;
}

export interface CatalogChanges {
  seq: number;
  lots: Lot[]; // each changed lot
  ids: number[]; // every lot id currently stored
}

export class LotStore extends ItemStore {
  /** When patchLot last changed each lot's account fields (epoch ms), so a pull can't undo it. */
  private readonly accountPatchedAt = new Map<number, number>();

  // -- reading lots -------------------------------------------------------------
  /** The open lots matching `condition` (on lots as l), assembled from their rows. */
  protected async load(
    condition = '',
    params: Param[] = [],
    q: Queryable = this.sql,
  ): Promise<Map<number, Lot>> {
    interface Row {
      id: string | number;
      period: string | null;
      title: string;
      number: string | null;
      cat: string | null;
      catLabel: string | null;
      cond: number | null;
      condLabel: string | null;
      loc: number | null;
      locName: string | null;
      transferable: boolean | null;
      fee: number | null;
      price: number | null;
      retail: number | null;
      ends: string | null;
      status: string | null;
      version: number | null;
      bids: number | null;
      increment: number | null;
      leading: boolean | null;
      maxBid: number | null;
      watched: boolean | null;
      hasBid: boolean | null;
      firstSeen: string | number | null;
      n: number;
      groupId: string | number | null;
    }
    const where = condition ? `WHERE l.is_open AND (${condition})` : 'WHERE l.is_open';
    const lots = new Map<number, Lot>();
    const rows = await this.all<Row>(
      `SELECT l.id, l.auction_period AS period, l.title, l.lot_number AS number, l.category AS cat, c.label AS "catLabel",
        l.condition AS cond, k.label AS "condLabel", l.location AS loc, p.name AS "locName", l.is_transferable AS transferable,
        l.transfer_fee AS fee, l.current_price AS price, l.estimated_retail_price AS retail, l.ends_at AS ends, l.status,
        l.version, l.bid_count AS bids, l.next_min_increment AS increment, l.is_leading AS leading, l.your_max_bid AS "maxBid",
        l.is_watchlisted AS watched, l.has_bid AS "hasBid", l.first_seen_at AS "firstSeen", l.past_close_count AS n,
        l.group_id AS "groupId"
      FROM lots l LEFT JOIN categories c ON c.value = l.category LEFT JOIN conditions k ON k.value = l.condition
        LEFT JOIN locations p ON p.id = l.location ${where} ORDER BY l.id`,
      params,
      q,
    );
    for (const r of rows) {
      const id = toInt(r.id);
      // The columns are nullable (closed rows omit open-only fields), but every open row was written (lotRow) from a complete site lot.
      const lot: Lot = {
        id,
        auction_period: r.period!,
        title: r.title,
        lot_number: r.number!,
        category: { value: r.cat!, label: r.catLabel! },
        condition: { value: r.cond!, display_name: r.condLabel! },
        location: { id: r.loc!, name: r.locName! },
        is_transferable: r.transferable!,
        transfer_fee: r.fee!,
        current_price: r.price!,
        estimated_retail_price: r.retail!,
        ends_at: r.ends!,
        status: r.status!,
        version: r.version!,
        bid_count: r.bids!,
        next_min_increment: r.increment!,
        your_standing:
          r.leading === null ? null : { is_leading: r.leading, your_max_bid: r.maxBid },
        is_watchlisted: r.watched!,
        has_bid: r.hasBid!,
        images: [],
      };
      if (r.firstSeen !== null) {
        lot.firstSeenAt = toInt(r.firstSeen);
      }
      if (r.n) {
        lot.pastCloses = { n: r.n, recent: [] };
      }
      if (r.groupId !== null) {
        lot.groupId = toInt(r.groupId);
      }
      lots.set(id, lot);
    }
    if (!lots.size) {
      return lots;
    }
    const lotIds = [...lots.keys()];
    const [imageRows, closeRows] = await Promise.all([
      this.all<LotImage & { id: string | number }>(
        `SELECT lot_id AS id, position, thumb AS image_thumb, card AS image_card, large AS image_large
          FROM lot_images WHERE lot_id = ANY($1::bigint[]) ORDER BY lot_id, position`,
        [lotIds],
        q,
      ),
      this.all<{
        lotId: string | number;
        id: string | number;
        price: number | null;
        endsAt: string | number | null;
        condition: string | null;
        sold: boolean;
        final: number;
      }>(
        `SELECT r.lot_id AS "lotId", c.id, c.current_price AS price, c.ends_at_ms AS "endsAt", k.label AS condition, c.sold, c.final
          FROM lot_past_closes r
          JOIN lots c ON c.id = r.closed_id AND NOT c.is_open
          LEFT JOIN conditions k ON k.value = c.condition
          WHERE r.lot_id = ANY($1::bigint[]) ORDER BY r.lot_id, r.rank`,
        [lotIds],
        q,
      ),
      this.annotateItems(lots.values(), q),
    ]);
    for (const { id, ...im } of imageRows) {
      lots.get(toInt(id))?.images.push(im);
    }
    for (const c of closeRows) {
      // price and endsAt are set on every closed lot (closedRow), though their columns are nullable.
      lots.get(toInt(c.lotId))?.pastCloses?.recent.push({
        id: toInt(c.id),
        price: c.price!,
        endsAt: toOptInt(c.endsAt)!,
        condition: c.condition,
        sold: c.sold,
        final: c.final === 1,
      });
    }
    return lots;
  }

  /** Every stored open lot (used by a pull to merge with what it fetched). */
  async allLots(): Promise<Map<number, Lot>> {
    return this.load();
  }

  async lot(id: number): Promise<Lot | null> {
    return (await this.load('l.id = $1', [id])).get(id) ?? null;
  }

  // -- writing lots ----------------------------------------------------------------
  /** Upsert category, condition and location lookup rows referenced by these lots. */
  protected async writeLookups(lots: Lot[], q: Queryable): Promise<void> {
    type Pick = (l: Lot) => [string | number, string];
    const lookups: [string, string, string, Pick][] = [
      ['categories', 'value', 'label', l => [l.category.value, l.category.label]],
      ['conditions', 'value', 'label', l => [l.condition.value, l.condition.display_name]],
      ['locations', 'id', 'name', l => [l.location.id, l.location.name]],
    ];
    for (const [table, key, label, pick] of lookups) {
      const pairs = new Map<string | number, string>();
      for (const lot of lots) {
        const [k, v] = pick(lot);
        pairs.set(k, v);
      }
      const entries = [...pairs.entries()];
      if (entries.length) {
        const params: Param[] = entries.flat();
        await this.run(
          `INSERT INTO ${table} (${key}, ${label}) VALUES ${valuePlaceholders(entries.length, 2)} ON CONFLICT (${key}) DO UPDATE SET ${label} = EXCLUDED.${label}`,
          params,
          q,
        );
      }
    }
  }

  /** Store these lots under this sequence, replacing their old rows (in the caller's transaction). */
  protected async writeLots(lots: Lot[], seq: number, q: Queryable): Promise<void> {
    if (!lots.length) {
      return;
    }
    await this.writeLookups(lots, q);

    const lotIds = lots.map(l => l.id);
    await this.run('DELETE FROM lot_images WHERE lot_id = ANY($1::bigint[])', [lotIds], q);
    await this.run('DELETE FROM lot_past_closes WHERE lot_id = ANY($1::bigint[])', [lotIds], q);

    for (const chunk of batches(lots)) {
      const params: Param[] = chunk.flatMap(lot => lotRow(lot, seq));
      await this.run(
        `INSERT INTO lots (${LOT_COLUMNS}) VALUES ${valuePlaceholders(chunk.length, LOT_COLUMN_COUNT)} ON CONFLICT (id) DO UPDATE SET ${LOT_UPDATE_SET}`,
        params,
        q,
      );
    }

    const imageRows: Param[][] = [];
    const closeRows: Param[][] = [];
    for (const lot of lots) {
      for (const im of lot.images) {
        imageRows.push([lot.id, im.position, im.image_thumb, im.image_card, im.image_large]);
      }
      (lot.pastCloses?.recent ?? []).forEach((c, n) => closeRows.push([lot.id, n, c.id]));
    }
    for (const chunk of batches(imageRows)) {
      await this.run(
        `INSERT INTO lot_images (lot_id, position, thumb, card, large) VALUES ${valuePlaceholders(chunk.length, 5)}`,
        chunk.flat(),
        q,
      );
    }
    for (const chunk of batches(closeRows)) {
      await this.run(
        `INSERT INTO lot_past_closes (lot_id, rank, closed_id) VALUES ${valuePlaceholders(chunk.length, 3)}`,
        chunk.flat(),
        q,
      );
    }
  }

  private async clearOpenChildren(ids: number[], q: Queryable): Promise<void> {
    if (!ids.length) {
      return;
    }
    await this.run('DELETE FROM lot_images WHERE lot_id = ANY($1::bigint[])', [ids], q);
    await this.run('DELETE FROM lot_past_closes WHERE lot_id = ANY($1::bigint[])', [ids], q);
  }

  /**
   * Give the lots listing any of these closed lots among their past closes a new sequence (what
   * they show changed).
   */
  protected async touchCloses(closedIds: number[], q: Queryable): Promise<void> {
    if (!closedIds.length) {
      return;
    }
    const touched = await this.all<{ lotId: string | number }>(
      'SELECT DISTINCT lot_id AS "lotId" FROM lot_past_closes WHERE closed_id = ANY($1::bigint[])',
      [closedIds],
      q,
    );
    if (touched.length) {
      await this.run(
        'UPDATE lots SET seq = $1 WHERE is_open AND id = ANY($2::bigint[])',
        [await this.nextCounter('seq', q), touched.map(r => toInt(r.lotId))],
        q,
      );
    }
  }

  protected async bumpClosedRev(q: Queryable): Promise<void> {
    await this.nextCounter('closedRev', q);
  }

  /**
   * Store a full pull: changed lots get the next sequence, missing ones are marked closed. Returns
   * the sequence.
   */
  async replaceAll(lots: Iterable<Lot>, meta: Partial<CatalogMeta> = {}): Promise<number> {
    const incoming = [...lots];
    return this.serializeCatalog(async () => {
      const old = await this.load();
      // Bids and watchlist changes saved since the pull started are newer than its pages.
      const since = (await this.meta()).pullStartedAt ?? Infinity;
      const fresh = new Map(
        incoming.map(lot => {
          const prev = old.get(lot.id);
          const keepAccount = (this.accountPatchedAt.get(lot.id) ?? -Infinity) >= since;
          return [lot.id, prev ? mergeExistingLot(prev, lot, keepAccount) : lot] as const;
        }),
      );
      for (const [id, at] of this.accountPatchedAt) {
        if (at < since) {
          this.accountPatchedAt.delete(id);
        }
      }
      await this.annotateItems(fresh.values());
      const changed = fresh
        .values()
        .filter(lot => !dequal(old.get(lot.id), lot))
        .toArray();
      const gone = old
        .keys()
        .filter(i => !fresh.has(i))
        .toArray();
      const back = fresh
        .keys()
        .filter(i => !old.has(i))
        .toArray(); // usually new, but may have been taken for closed
      return this.tx(async tx => {
        if (changed.length || gone.length) {
          await this.writeLots(changed, await this.nextCounter('seq', tx), tx);
          // Closing lots drops any lot-ID filter targeting them; delete explicitly
          // so clients sync the updated filters list.
          if (gone.length) {
            await this.run("SELECT set_config('tlx.skip_settings_rev_trg', '1', true)", [], tx);
            const unhidden = await this.run(
              'DELETE FROM filters WHERE lot_id = ANY($1::bigint[])',
              [gone],
              tx,
            );
            if (unhidden > 0) {
              await this.setMeta('filtersRev', await this.nextCounter('settingsRev', tx), tx);
            }
          }
          await this.clearOpenChildren(gone, tx);
        }
        if (gone.length || back.length) {
          if (back.length) {
            await this.touchCloses(back, tx);
          }
          for (const chunk of batches(gone)) {
            const params = chunk.flatMap(id => closedRow(old.get(id)!, 0));
            await this.run(upsertClosedSql(chunk.length), params, tx);
          }
          await this.bumpClosedRev(tx);
        }
        await this.setMeta('catalog', { ...(await this.meta(tx)), ...meta }, tx);
        return this.int('seq', tx);
      });
    });
  }

  /** Lots changed after sequence `since` (all of them for 0) and the current open id list. */
  async changes(since: number): Promise<CatalogChanges> {
    const seq = await this.int('seq');
    const from = since > seq ? 0 : since; // the client saw a newer (since reset) database: send everything
    if (from === 0) {
      const lots = (await this.load('l.seq > $1', [0])).values().toArray();
      return { seq, lots, ids: lots.map(l => l.id) };
    }
    const [loaded, idRows] = await Promise.all([
      this.load('l.seq > $1', [from]),
      this.all<{ id: string | number }>('SELECT id FROM lots WHERE is_open ORDER BY id'),
    ]);
    return {
      seq,
      lots: loaded.values().toArray(),
      ids: idRows.map(r => toInt(r.id)),
    };
  }

  /**
   * Let fn change every stored lot in place (it sees them all at once), giving the changed ones a
   * new sequence. Returns how many changed.
   */
  async updateLots(fn: (lots: Lot[]) => void): Promise<number> {
    return this.serializeCatalog(async () => {
      const old = await this.load();
      const lots = old
        .values()
        .map(lot => structuredClone(lot))
        .toArray();
      fn(lots);
      const changed = lots.filter(lot => !dequal(lot, old.get(lot.id)));
      if (changed.length) {
        await this.tx(async tx => {
          await this.writeLots(changed, await this.nextCounter('seq', tx), tx);
        });
      }
      return changed.length;
    });
  }

  /**
   * Apply a partial live/account update to one open lot (from a proxied bid, watchlist toggle, or
   * lot detail fetch), bumping `seq` only if something changed.
   */
  async patchLot(id: number, patch: LotPatch): Promise<boolean> {
    return this.serializeCatalog(() =>
      this.tx(async tx => {
        const cur = await this.get<{
          current_price: number;
          ends_at: string;
          status: string;
          version: number;
          bid_count: number;
          next_min_increment: number;
          is_leading: boolean | null;
          your_max_bid: number | null;
          is_watchlisted: boolean;
          has_bid: boolean;
        }>(
          `SELECT current_price, ends_at, status, version, bid_count, next_min_increment,
                  is_leading, your_max_bid, is_watchlisted, has_bid
             FROM lots WHERE id = $1 AND is_open`,
          [id],
          tx,
        );
        if (!cur) {
          return false;
        }
        if (
          patch.requireFreshVersion &&
          patch.version !== undefined &&
          patch.version < cur.version
        ) {
          return false;
        }
        const applyLive = patch.version === undefined || patch.version >= cur.version;
        const nextVersion = applyLive && patch.version !== undefined ? patch.version : cur.version;
        const nextPrice =
          applyLive && patch.current_price !== undefined ? patch.current_price : cur.current_price;
        const nextBidCount =
          applyLive && patch.bid_count !== undefined ? patch.bid_count : cur.bid_count;
        const nextIncrement =
          applyLive && patch.next_min_increment !== undefined
            ? patch.next_min_increment
            : cur.next_min_increment;
        const nextEndsAt = applyLive && patch.ends_at !== undefined ? patch.ends_at : cur.ends_at;
        const nextStatus = applyLive && patch.status !== undefined ? patch.status : cur.status;
        const nextLeading =
          patch.your_standing === undefined
            ? cur.is_leading
            : (patch.your_standing?.is_leading ?? null);
        const nextMaxBid =
          patch.your_standing === undefined
            ? cur.your_max_bid
            : (patch.your_standing?.your_max_bid ?? null);
        const nextWatchlisted =
          patch.is_watchlisted !== undefined ? patch.is_watchlisted : cur.is_watchlisted;
        const nextHasBid = patch.has_bid !== undefined ? patch.has_bid : cur.has_bid;

        const changed =
          nextVersion !== cur.version ||
          nextPrice !== cur.current_price ||
          nextBidCount !== cur.bid_count ||
          nextIncrement !== cur.next_min_increment ||
          nextEndsAt !== cur.ends_at ||
          nextStatus !== cur.status ||
          nextLeading !== cur.is_leading ||
          nextMaxBid !== cur.your_max_bid ||
          nextWatchlisted !== cur.is_watchlisted ||
          nextHasBid !== cur.has_bid;
        if (!changed) {
          return false;
        }
        if (
          nextLeading !== cur.is_leading ||
          nextMaxBid !== cur.your_max_bid ||
          nextWatchlisted !== cur.is_watchlisted ||
          nextHasBid !== cur.has_bid
        ) {
          this.accountPatchedAt.set(id, Date.now());
        }
        const seq = await this.nextCounter('seq', tx);
        await this.run(
          `UPDATE lots
              SET current_price = $1, ends_at = $2, ends_at_ms = $3, status = $4, version = $5,
                  bid_count = $6, next_min_increment = $7, is_leading = $8, your_max_bid = $9,
                  is_watchlisted = $10, has_bid = $11, seq = $12
            WHERE id = $13 AND is_open`,
          [
            nextPrice,
            nextEndsAt,
            endsAtColumn({ ends_at: nextEndsAt }),
            nextStatus,
            nextVersion,
            nextBidCount,
            nextIncrement,
            nextLeading,
            nextMaxBid,
            nextWatchlisted,
            nextHasBid,
            seq,
            id,
          ],
          tx,
        );
        return true;
      }),
    );
  }
}
