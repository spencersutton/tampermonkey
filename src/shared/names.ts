// A lot's identity for display, sorting and search. Matching items to each
// other (duplicate listings, relisted items, past closing prices) happens only
// on the tlx server (src/server/history.ts, with identity.ts); the app reads
// its results (`groupId`, `relisted`, `pastCloses`).

import type { ItemReview } from './reviews';

export interface ItemIdentity {
  title: string;
  brand?: Nullable<string>;
  model?: Nullable<string>;
}

export interface ItemDetails {
  brandRatings?: ReadonlyMap<string, number>;
  brands: ReadonlyMap<number, string | null>;
  models: ReadonlyMap<number, string | null>;
  descriptions?: ReadonlyMap<number, string | null>;
  quantities?: ReadonlyMap<number, number | null>;
  reviews?: ReadonlyMap<string, ItemReview> | undefined;
}
