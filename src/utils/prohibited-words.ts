import { PROHIBITED_WORDS } from '../config/prohibited-words';

const NORMALIZED_PROHIBITED_WORDS: readonly string[] = PROHIBITED_WORDS.map((word) =>
  word.toLowerCase(),
).filter((word) => word.length > 0);

export function findProhibitedWords(text: string): readonly string[] {
  const lowered = text.toLowerCase();
  const hits: string[] = [];
  for (const word of NORMALIZED_PROHIBITED_WORDS) {
    if (lowered.includes(word)) {
      hits.push(word);
    }
  }
  return hits;
}
