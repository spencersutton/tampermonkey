// Lot details: the description, quantity, brand/model and lot fee from the
// first detail fetched for each lot, kept after the lot closes.
import type { BrandRating } from '../../shared/brandRatings';
import { type LotMetadata, parseLotDescription } from '../../shared/lot';
import { ClosedStore } from './closed';
import { type Queryable, toInt, valuePlaceholders } from './db';

/** A lot detail as saved (RawLotDetail in src/shared/lot.ts; tests may leave fields out). */
export interface Detail {
  id: number;
  description?: Nullable<string>;
  brand?: Nullable<string>;
  model?: Nullable<string>;
  lot_fee?: Nullable<number>;
}

export class DetailStore extends ClosedStore {
  async brandRatings(): Promise<BrandRating[]> {
    return this.all<BrandRating>(`SELECT display_name AS name, rating, notes FROM brands b
      WHERE (rating IS NOT NULL OR notes IS NOT NULL) AND NOT EXISTS (
        SELECT FROM brand_rules WHERE brand_key(alias) = brand_key(b.display_name)
      ) AND NOT EXISTS (
        SELECT FROM brands q WHERE q.qualifier IS NOT NULL AND brand_key(q.name) = brand_key(b.display_name)
      )`);
  }

  /** Open lots whose detail hasn't been fetched yet, ending soonest first. */
  async pendingDetails(): Promise<{ id: number; auctionPeriod: string }[]> {
    return (
      await this.all<{ id: string | number; auctionPeriod: string }>(
        `SELECT l.id, l.auction_period AS "auctionPeriod"
         FROM lots l
         LEFT JOIN lot_details d ON d.lot_id = l.id
         WHERE l.is_open AND d.lot_id IS NULL AND l.auction_period IS NOT NULL AND l.auction_period != ''
         ORDER BY l.ends_at, l.id`,
      )
    ).map(r => ({ id: toInt(r.id), auctionPeriod: r.auctionPeriod }));
  }

  /** Mark an open lot changed so clients re-fetch it. */
  private async bumpLotSeq(id: number, q: Queryable): Promise<void> {
    if (await this.get('SELECT 1 FROM lots WHERE id = $1 AND is_open', [id], q)) {
      await this.run(
        'UPDATE lots SET seq = $1 WHERE id = $2 AND is_open',
        [await this.nextCounter('seq', q), id],
        q,
      );
    }
  }

  /** Whether a lot's detail is already saved. */
  async hasLotDetail(id: number): Promise<boolean> {
    return (await this.get('SELECT 1 FROM lot_details WHERE lot_id = $1', [id])) !== null;
  }

  /**
   * Keep a lot's detail (RawLotDetail in src/shared/lot.ts) the first time it is seen, never
   * overwriting an existing DB row (except to fill in a lot fee saved before it was kept). Returns
   * the effective saved detail fields and whether a new row was inserted.
   */
  async saveLotDetail(d: Detail): Promise<{
    brand: string | null;
    model: string | null;
    description: string | null;
    quantity: number | null;
    identityChanged: boolean;
  }> {
    return this.serializeCatalog(() =>
      this.tx(async tx => {
        const previous = await this.get<{
          brand: string | null;
          model: string | null;
          description: string | null;
          quantity: number | null;
        }>(
          'SELECT brand, model, description, quantity FROM resolved_lot_details WHERE lot_id = $1',
          [d.id],
          tx,
        );
        const lotFee = typeof d.lot_fee === 'number' ? d.lot_fee : null;
        if (previous) {
          if (
            lotFee !== null &&
            (await this.run(
              'UPDATE lot_details SET lot_fee = $2 WHERE lot_id = $1 AND lot_fee IS NULL',
              [d.id, lotFee],
              tx,
            ))
          ) {
            await this.bumpLotSeq(d.id, tx);
          }
          return {
            brand: previous.brand,
            model: previous.model,
            description: previous.description,
            quantity: previous.quantity,
            identityChanged: false,
          };
        }
        const brand = (d.brand ?? '').trim() || null;
        const model = (d.model ?? '').trim() || null;
        const { description, quantity } = parseLotDescription(d.description);
        await this.run(
          `INSERT INTO lot_details (lot_id, description, quantity, brand, model, lot_fee) VALUES ${valuePlaceholders(1, 6)}
           ON CONFLICT (lot_id) DO NOTHING`,
          [d.id, description, quantity, brand, model, lotFee],
          tx,
        );
        if (await this.get('SELECT 1 FROM lots WHERE id = $1 AND NOT is_open', [d.id], tx)) {
          await this.bumpClosedRev(tx);
        }
        await this.bumpLotSeq(d.id, tx);
        const saved = await this.get<{ brand: string | null }>(
          'SELECT brand FROM resolved_lot_details WHERE lot_id = $1',
          [d.id],
          tx,
        );
        return { brand: saved?.brand ?? null, model, description, quantity, identityChanged: true };
      }),
    );
  }

  /** Saved item details only; never serve archived auction or account state as current. */
  async lotMetadata(id: number): Promise<LotMetadata | null> {
    const row = await this.get<{
      description: string | null;
      quantity: number | null;
      brand: string | null;
      model: string | null;
    }>('SELECT description, quantity, brand, model FROM resolved_lot_details WHERE lot_id = $1', [
      id,
    ]);
    if (!row) {
      return null;
    }
    const metadata: LotMetadata = {
      description: row.description ?? '',
      brand: row.brand,
      model: row.model,
    };
    if (row.quantity !== null) {
      metadata.quantity = row.quantity;
    }
    return metadata;
  }
}
