// Dates and search-term highlighting for the /closed page.
import * as format from '../../../shared/format';

const dateWithYearFormat = new Intl.DateTimeFormat([], {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});

export function formatClosedDate(ts: number): string {
  const sameYear = new Date(ts).getFullYear() === new Date().getFullYear();
  return sameYear ? format.shortDate(ts) : dateWithYearFormat.format(ts);
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function buildHighlightRegex(terms: string[]): RegExp | null {
  const usable = terms.filter(t => t.length >= 2).map(escapeRe);
  if (!usable.length) {
    return null;
  }
  return new RegExp(`(${usable.join('|')})`, 'gi');
}

/** `text` with the parts matching `regex` in <mark>. */
export function MarkTerms({ text, regex }: { text: string; regex: RegExp | null }) {
  if (!regex) {
    return <>{text}</>;
  }
  return <>{text.split(regex).map((part, i) => (i % 2 ? <mark>{part}</mark> : part))}</>;
}
