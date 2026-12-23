export interface Brand {
  id: number;
  name: string;
  display: string;
  rating: number | null;
  notes: string | null;
  open?: number;
  total?: number;
  pinned?: number;
}

export interface BrandSource {
  source: string;
  open: number;
  total: number;
  unresolved: number;
  pinned: number;
  targets: number[];
}

export interface BrandAlias {
  source: string;
  target: number;
}

export const patternFields = ['title', 'model', 'category', 'itemType'] as const;
export type Patterns = Record<(typeof patternFields)[number], string | null>;
export type BrandRule = BrandAlias & Patterns & { id: number };

export interface BrandDirectory {
  brands: Brand[];
  sources: BrandSource[];
  aliases: BrandAlias[];
  rules: BrandRule[];
  canAutoRate?: boolean;
}

export interface BrandRateResult {
  total: number;
  rated: number;
  skipped: number;
  error: string | null;
}

export interface BrandLot {
  id: number;
  number: string | null;
  title: string;
  open: boolean;
  thumb: string | null;
  model: string | null;
  category: string | null;
  rawBrand?: string | null;
  target: number | null;
  manual: boolean;
}

export const brandPageSize = 100;
export type BrandEdit =
  | { action: 'rename'; target: number; name: string }
  | { action: 'create'; name: string; qualifier: string | null }
  | { action: 'rate'; target: number; rating: number | null; notes: string | null }
  | {
      action: 'pin';
      source?: string;
      brandId?: number;
      lotIds: number[];
      target: number | null;
    }
  | { action: 'pinUnresolved'; source: string; target: number }
  | { action: 'alias'; source: string; target: number | null }
  | ({ action: 'rule' } & BrandAlias & Patterns)
  | { action: 'removeRule'; id: number; source: string };
