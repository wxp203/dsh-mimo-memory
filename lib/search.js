/**
 * CJK-aware unigram indexing for SQLite FTS5's unicode61 tokenizer.
 * This keeps Han substring recall working while Latin identifiers remain whole words.
 */
const HAN = /\p{Script=Han}/u;
const WORD = /[\p{L}\p{N}]/u;
export const MARK_START = '\u0001';
export const MARK_END = '\u0002';
export const MARK_ELLIPSIS = '\u0003';

function indexWithOffsets(body) {
  const parts = [];
  const inserted = new Set();
  let previous = '';
  let offset = 0;
  for (const char of body) {
    if ((HAN.test(previous) && WORD.test(char)) || (WORD.test(previous) && HAN.test(char))) {
      inserted.add(offset++);
      parts.push(' ');
    }
    parts.push(char);
    offset += char.length;
    previous = char;
  }
  return { text: parts.join(''), inserted };
}

export function buildSearchIndexText(body) {
  return indexWithOffsets(body).text;
}

/** OR-joined literal phrases: rare, distinctive query terms survive BM25 ranking. */
export function buildFtsQuery(raw) {
  const tokens = raw.match(/[\p{L}\p{N}_]+/gu) ?? [];
  const phrases = tokens.map(t => buildSearchIndexText(t)).filter(Boolean).map(t => `"${t.replaceAll('"', '""')}"`);
  return phrases.length ? phrases.join(' OR ') : null;
}

export function restoreSearchSnippet(body, snippet) {
  const index = indexWithOffsets(body);
  const plain = String(snippet).replaceAll(MARK_START, '').replaceAll(MARK_END, '').replaceAll(MARK_ELLIPSIS, '');
  // Same offset walk as MiMo-Code search-text.ts: the snippet is a slice of the
  // indexed text, so skip the generated separators at their absolute offsets.
  let offset = index.text.indexOf(plain);
  if (offset < 0) return String(snippet).replaceAll(MARK_START, '').replaceAll(MARK_END, '').replaceAll(MARK_ELLIPSIS, '…');
  const out = [];
  for (const char of String(snippet)) {
    if (char === MARK_START) out.push('**');
    else if (char === MARK_END) out.push('**');
    else if (char === MARK_ELLIPSIS) out.push('…');
    else {
      if (!index.inserted.has(offset)) out.push(char);
      offset += char.length;
    }
  }
  return out.join('');
}
