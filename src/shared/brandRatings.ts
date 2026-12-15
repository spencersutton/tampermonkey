export const brandLabels = {
  1: 'Generic / unbranded',
  2: 'Limited recognition',
  3: 'Familiar value brand',
  4: 'Established brand',
  5: 'Standout reputation',
} as const;

export interface BrandRating {
  name: string;
  rating: keyof typeof brandLabels;
}
