import type { SpeakerPattern } from './sources';

/**
 * Best-effort speaker names from a talk title (TC2, §10.2): each source names its title pattern
 * (sources.ts). Only name-like parts are kept (2–4 capitalised words, no digits); anything else
 * (a company, a title fragment) is dropped, and unknown stays empty. The CSV review fixes the
 * rest by hand, so a miss costs a manual edit, never a wrong row.
 */

const SEPARATORS: Record<Exclude<SpeakerPattern, 'none'>, RegExp> = {
  'dash-suffix': /\s[-–—]\s/,
  'pipe-suffix': /\s\|\s/,
  'colon-prefix': /:\s/,
  'by-suffix': /\sby\s/i,
};

const NAME_WORD = /^(\p{Lu}[\p{L}'’.-]*|de|van|von|der|da|di|la|le)$/u;

function isName(candidate: string): boolean {
  const words = candidate.trim().split(/\s+/);
  if (words.length < 2 || words.length > 4) return false;
  if (/\d/.test(candidate)) return false;
  return words.every(word => NAME_WORD.test(word)) && NAME_WORD.test(words[0]) && /^\p{Lu}/u.test(words[0]);
}

function namesIn(segment: string): string[] {
  const cleaned = segment.replace(/\([^)]*\)/g, ' ').replace(/\[[^\]]*\]/g, ' ');
  return cleaned
    .split(/\s*(?:,|&|\band\b|\/)\s*/i)
    .map(part => part.trim().replace(/\s+/g, ' '))
    .filter(isName);
}

export function parseSpeakers(title: string, pattern: SpeakerPattern): string[] {
  if (pattern === 'none' || !title) return [];
  const parts = title.split(SEPARATORS[pattern]);
  if (parts.length < 2) return [];
  const segment = pattern === 'colon-prefix' ? parts[0] : parts[parts.length - 1];
  return [...new Set(namesIn(segment))];
}
