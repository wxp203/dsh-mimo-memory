import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const SCOPE_NAMES = ['global', 'projects', 'sessions'];

export function projectIdFor(cwd) {
  // Kept identical to MiMo-Code's memory/paths.ts resolveProjectId():
  // SHA-256 of the absolute project path, first 12 hex characters.
  const absolute = path.resolve(String(cwd));
  return createHash('sha256').update(absolute).digest('hex').slice(0, 12);
}

export function safeId(value, label = 'id') {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value)) {
    throw new Error(`${label} 不是合法的标识符`);
  }
  return value;
}

export function safeKey(key) {
  if (typeof key !== 'string' || key.length === 0 || key.length > 240 || key.includes('\\')) {
    throw new Error('记忆键不合法');
  }
  const segments = key.split('/');
  for (const part of segments) {
    if (!/^[\p{L}\p{N}_][\p{L}\p{N}_.-]{0,119}$/u.test(part)) throw new Error('记忆键不合法');
  }
  return segments.join('/');
}

/** Resolve a locator strictly below the independent memory root. */
export function memoryPath(root, locator) {
  const scope = locator?.scope;
  if (!SCOPE_NAMES.includes(scope)) throw new Error('未知的记忆作用域');
  let key = safeKey(locator.key);
  // MiMo-Code canonical filenames are MEMORY.md for global/project memory.
  if (scope !== 'sessions' && key.toLowerCase() === 'memory') key = 'MEMORY';
  const parts = [path.resolve(root), scope];
  if (scope !== 'global') parts.push(safeId(locator.scopeId, 'scopeId'));
  parts.push(...key.split('/'));
  const resolved = path.resolve(...parts) + '.md';
  const base = path.resolve(root) + path.sep;
  if (!resolved.startsWith(base)) throw new Error('记忆路径越界');
  return resolved;
}

/**
 * Reject any symlink between the configured memory root and an entry.
 * This keeps direct memory reads/writes inside the root even when a scope
 * directory or a Markdown file was replaced with a link to somewhere else.
 */
export function assertNoSymlink(root, absolute) {
  const base = path.resolve(root);
  const target = path.resolve(absolute);
  const rel = path.relative(base, target);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('记忆路径越界');
  let current = base;
  for (const part of rel.split(path.sep)) {
    current = path.join(current, part);
    let stat;
    try { stat = fs.lstatSync(current); }
    catch (error) { if (error?.code === 'ENOENT') return; throw error; }
    if (stat.isSymbolicLink()) throw new Error('记忆路径不允许经过符号链接');
  }
}

export function detectType(key) {
  if (/^memory(?:$|[-_])/i.test(key)) return 'memory';
  if (/^checkpoint(?:$|[-_])/i.test(key)) return 'checkpoint';
  if (/^notes$/i.test(key)) return 'notes';
  if (/^tasks\/[^/]+\/progress$/i.test(key)) return 'progress';
  return 'free';
}

/** Classify an absolute path; null means it is outside the indexed memory layout. */
export function locatorFor(root, absolute) {
  const rel = path.relative(path.resolve(root), path.resolve(absolute));
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  const parts = rel.split(path.sep);
  if (!parts.at(-1).endsWith('.md')) return null;
  const scope = parts[0];
  if (!SCOPE_NAMES.includes(scope)) return null;
  let scopeId = '';
  let keyParts;
  if (scope === 'global') keyParts = parts.slice(1);
  else {
    if (parts.length < 3 || !parts[1]) return null;
    scopeId = parts[1];
    keyParts = parts.slice(2);
  }
  const key = keyParts.join('/').replace(/\.md$/, '');
  if (!key || key.split('/').some(part => part === '.' || part === '..')) return null;
  return { scope, scopeId, key, type: detectType(key) };
}

export function walkMarkdown(root) {
  const out = [];
  const visit = dir => {
    let dirStat;
    try { dirStat = fs.lstatSync(dir); } catch (error) { if (error?.code === 'ENOENT') return; throw error; }
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (error) {
      if (error?.code === 'ENOENT') return;
      throw error;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile() && entry.name.endsWith('.md')) out.push(full);
    }
  };
  for (const scope of SCOPE_NAMES) visit(path.join(path.resolve(root), scope));
  return out;
}
