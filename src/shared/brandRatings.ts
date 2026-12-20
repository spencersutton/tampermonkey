export const brandLabels = {
  1: 'Disposable / generic',
  2: 'Marketplace white-label',
  3: 'Store / value brand',
  4: 'Real manufacturer',
  5: 'Pro / top tier',
} as const;

export interface BrandRating {
  name: string;
  rating: keyof typeof brandLabels | null;
  notes?: string | null;
}
