export function brandSearchQuery(brand: string): string {
  return brand;
}

export function modelSearchQuery(brand: string | null, model: string): string {
  return [brand, model].filter(Boolean).join(' ');
}

export function googleSearchUrl(
  brand: string | null,
  model: string | null,
): {
  query: string;
  href: string;
} {
  const query = [brand, model].filter(Boolean).join(' ');
  return {
    query,
    href: `https://www.google.com/search?q=${encodeURIComponent(query)}`,
  };
}
