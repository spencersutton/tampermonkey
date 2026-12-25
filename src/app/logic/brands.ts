import { lotTitle } from '../../shared/format';

const quotedTerm = (field: string, value: string) =>
  `${field}:"${value.replace(/["\\]/g, '\\$&')}"`;

export function brandSearchQuery(brand: string): string {
  return quotedTerm('brand', brand);
}

export function modelSearchQuery(brand: string | null, model: string): string {
  const parts = [brand ? quotedTerm('brand', brand) : '', quotedTerm('model', model)].filter(
    Boolean,
  );
  return parts.join(' ');
}

export function googleSearchUrl(
  brand: string | null,
  model: string | null,
  title?: string | null,
): {
  query: string;
  href: string;
} {
  const cleanBrand = brand?.trim() || null;
  const cleanModel = model?.trim() || null;
  const cleanTitle = title ? lotTitle(title).trim() : null;
  const query =
    cleanBrand && cleanModel
      ? `${cleanBrand} ${cleanModel}`
      : cleanTitle || [cleanBrand, cleanModel].filter(Boolean).join(' ');
  return {
    query,
    href: `https://www.google.com/search?q=${encodeURIComponent(query)}`,
  };
}
