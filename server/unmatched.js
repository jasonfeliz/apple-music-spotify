import { normalizeIsrc, normalizeName } from './match.js';
import { readJson, writeJson } from './store.js';

const FILE = 'unmatched.json';
const MAX = 5000;

export function listUnmatched() {
  const rows = readJson(FILE, []);
  return Array.isArray(rows) ? rows : [];
}

export function clearUnmatched() {
  writeJson(FILE, []);
}

export function unmatchedId({ source, playlist, track, reason }) {
  return [
    source,
    playlist,
    normalizeIsrc(track.isrc),
    normalizeName(track.title),
    normalizeName(track.artist),
    normalizeName(track.album),
    reason,
  ].join('|').slice(0, 500);
}

export function mergeUnmatched(entries) {
  if (!entries.length) return listUnmatched();
  const rows = listUnmatched();
  const index = new Map(rows.map((row, i) => [row.id, i]));
  for (const entry of entries) {
    const existing = index.get(entry.id);
    if (existing == null) {
      index.set(entry.id, rows.length);
      rows.push(entry);
    } else {
      rows[existing] = { ...rows[existing], ...entry };
    }
  }
  rows.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  const trimmed = rows.slice(-MAX);
  writeJson(FILE, trimmed);
  return trimmed;
}
