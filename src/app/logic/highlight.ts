import { memoLast } from './util';

function compileHighlight(search: string): RegExp | null {
  const words = search
    .trim()
    .toLowerCase()
    .split(/[\s\p{P}]+/u)
    .filter(Boolean);
  if (!words.length) {
    return null;
  }
  const alternatives = words
    .toUnique()
    .sortBy(w => w.length)
    .toReversed()
    .map(w => RegExp.escape(w));
  return new RegExp(`(${alternatives.join('|')})`, 'gi');
}

/** A regex matching the words of a search, or null when there are none. */
export const termsRegex = memoLast(compileHighlight);

/** A regex matching search terms that apply to a lot's description. */
export const descriptionTermsRegex = (search: string, includePlain: boolean): RegExp | null =>
  includePlain ? termsRegex(search) : null;
