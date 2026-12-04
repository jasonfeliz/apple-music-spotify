import crypto from 'node:crypto';
import path from 'node:path';
import { normalizeIsrc, normalizeSpotifyUri } from './match.js';

const memory = new Map();

const TITLE_HEADERS = ['title', 'name', 'track', 'track name', 'song', 'song name'];
const ARTIST_HEADERS = ['artist', 'artist name', 'artists', 'artist names', 'artist name s'];
const ALBUM_HEADERS = ['album', 'album name', 'release'];
const ISRC_HEADERS = ['isrc', 'isrc code'];
const PLAYLIST_HEADERS = ['playlist', 'playlist name', 'list'];
const URI_HEADERS = ['spotify uri', 'track uri', 'uri', 'spotify url', 'track url'];

export function decodeBuffer(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return { text: new TextDecoder('utf-16le').decode(buf.subarray(2)), encoding: 'utf-16le' };
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return { text: new TextDecoder('utf-16be').decode(buf.subarray(2)), encoding: 'utf-16be' };
  }
  let start = 0;
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) start = 3;
  return { text: new TextDecoder('utf-8', { fatal: false }).decode(buf.subarray(start)), encoding: 'utf-8' };
}

export function playlistNameFromFile(filename) {
  const base = path.basename(filename || 'imported-music', path.extname(filename || ''));
  const cleaned = base.replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
  return (cleaned || 'Imported music').slice(0, 100);
}

function httpError(message) {
  const err = new Error(message);
  err.status = 400;
  return err;
}

export function parseImport(buffer, filename = 'import.csv') {
  const { text, encoding } = decodeBuffer(buffer);
  if (!text.trim()) throw httpError('The file is empty.');
  const parsed = looksLikePlist(text)
    ? parseAppleXml(text, filename)
    : parseDelimited(text, filename);
  return { ...parsed, encoding, filename: path.basename(filename || 'import.csv') };
}

function looksLikePlist(text) {
  const trimmed = text.trimStart();
  return trimmed.startsWith('<?xml') || trimmed.startsWith('<plist') || trimmed.includes('<key>Tracks</key>');
}

function normalizeHeader(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function columnIndex(headers, aliases) {
  return headers.findIndex((header) => aliases.includes(header));
}

function detectDelimiter(text) {
  const line = text.split(/\r?\n/, 1)[0] || '';
  const counts = { '\t': 0, ',': 0, ';': 0 };
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        i += 1;
        continue;
      }
      inQuotes = !inQuotes;
      continue;
    }
    if (!inQuotes && counts[ch] != null) counts[ch] += 1;
  }
  if (counts['\t'] > 0) return '\t';
  if (counts[';'] > counts[',']) return ';';
  return ',';
}

export function parseRows(text, delimiter) {
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      continue;
    }
    if (ch === delimiter) {
      row.push(cell);
      cell = '';
      continue;
    }
    if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      continue;
    }
    if (ch === '\r') continue;
    cell += ch;
  }
  if (cell.length || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((cells) => cells.some((cell) => String(cell).trim()));
}

function parseDelimited(text, filename) {
  const delimiter = detectDelimiter(text);
  const rows = parseRows(text, delimiter);
  if (rows.length < 2) {
    throw httpError('No songs found. The file needs a header row and at least one song.');
  }
  const rawHeaders = rows[0].map((cell) => cell.trim());
  const headers = rawHeaders.map(normalizeHeader);
  const titleIdx = columnIndex(headers, TITLE_HEADERS);
  const artistIdx = columnIndex(headers, ARTIST_HEADERS);
  const albumIdx = columnIndex(headers, ALBUM_HEADERS);
  const isrcIdx = columnIndex(headers, ISRC_HEADERS);
  const playlistIdx = columnIndex(headers, PLAYLIST_HEADERS);
  const uriIdx = columnIndex(headers, URI_HEADERS);
  if (titleIdx < 0) {
    const found = rawHeaders.filter(Boolean).join(', ') || '(none)';
    throw httpError(`No title column. Headers found: ${found}. Use a column named Name or Title.`);
  }
  const groups = new Map();
  const loose = [];
  const warnings = [];
  let skipped = 0;
  let noIdentity = 0;
  rows.slice(1).forEach((cells, index) => {
    const title = String(cells[titleIdx] || '').trim();
    if (!title) {
      skipped += 1;
      return;
    }
    const artist = artistIdx >= 0 ? String(cells[artistIdx] || '').trim() : '';
    const album = albumIdx >= 0 ? String(cells[albumIdx] || '').trim() : '';
    const isrc = isrcIdx >= 0 ? normalizeIsrc(cells[isrcIdx]) : '';
    const spotifyUri = uriIdx >= 0 ? normalizeSpotifyUri(cells[uriIdx]) : '';
    const playlist = playlistIdx >= 0 ? String(cells[playlistIdx] || '').trim().slice(0, 100) : '';
    if (!artist && !isrc && !spotifyUri) noIdentity += 1;
    const track = {
      title,
      artist,
      album,
      isrc,
      spotifyUri,
      sourceId: `file:${index + 2}`,
    };
    if (playlist) {
      if (!groups.has(playlist)) groups.set(playlist, []);
      groups.get(playlist).push(track);
    } else {
      loose.push(track);
    }
  });
  if (skipped) warnings.push(`Skipped ${skipped} ${skipped === 1 ? 'row' : 'rows'} with no title.`);
  if (noIdentity) {
    warnings.push(`${noIdentity} ${noIdentity === 1 ? 'row has' : 'rows have'} a title but no artist, ISRC, or Spotify link. Those will be saved to the unmatched list.`);
  }
  const grouped = [...groups.entries()].map(([name, tracks]) => ({ name, tracks }));
  const songCount = grouped.reduce((sum, group) => sum + group.tracks.length, 0) + loose.length;
  if (!songCount) throw httpError('No songs found under the header row.');
  return {
    format: delimiter === '\t' ? 'tsv' : 'csv',
    columns: rawHeaders.filter(Boolean),
    groups: grouped,
    loose,
    warnings,
    sample: sampleTracks(grouped, loose),
    suggestedName: playlistNameFromFile(filename),
  };
}

function sampleTracks(groups, loose) {
  const rows = [];
  for (const group of groups) {
    for (const track of group.tracks) {
      rows.push({ title: track.title, artist: track.artist, album: track.album, playlist: group.name });
      if (rows.length >= 8) return rows;
    }
  }
  for (const track of loose) {
    rows.push({ title: track.title, artist: track.artist, album: track.album, playlist: '' });
    if (rows.length >= 8) break;
  }
  return rows;
}

function decodeXml(text) {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function tokenizeXml(xml) {
  const tokens = [];
  const re = /<!--[\s\S]*?-->|<!DOCTYPE[^>]*>|<\?[\s\S]*?\?>|<\/([A-Za-z0-9:.-]+)>|<([A-Za-z0-9:.-]+)([^>]*)\/>|<([A-Za-z0-9:.-]+)([^>]*)>|([^<]+)/g;
  let match;
  while ((match = re.exec(xml))) {
    if (match[1]) tokens.push({ type: 'close', name: match[1] });
    else if (match[2]) tokens.push({ type: 'empty', name: match[2] });
    else if (match[4]) tokens.push({ type: 'open', name: match[4] });
    else if (match[6] && match[6].trim()) tokens.push({ type: 'text', text: decodeXml(match[6]) });
  }
  return tokens;
}

function parseValue(tokens, index) {
  const token = tokens[index];
  if (!token) throw httpError('This XML file ended before the playlist data did.');
  if (token.type === 'empty' && (token.name === 'true' || token.name === 'false')) {
    return { value: token.name === 'true', i: index + 1 };
  }
  if (token.type !== 'open') throw httpError('This XML file is not a Music app playlist export.');
  if (token.name === 'true' || token.name === 'false') {
    let i = index + 1;
    if (tokens[i]?.type === 'close') i += 1;
    return { value: token.name === 'true', i };
  }
  if (token.name === 'string' || token.name === 'integer' || token.name === 'real' || token.name === 'date') {
    let text = '';
    let i = index + 1;
    while (tokens[i]?.type === 'text') {
      text += tokens[i].text;
      i += 1;
    }
    if (tokens[i]?.type !== 'close') throw httpError('This XML file has a value that does not close.');
    const value = token.name === 'integer' || token.name === 'real' ? Number(text) : text.trim();
    return { value, i: i + 1 };
  }
  if (token.name === 'dict') {
    const dict = Object.create(null);
    let i = index + 1;
    while (tokens[i] && !(tokens[i].type === 'close' && tokens[i].name === 'dict')) {
      if (tokens[i].type === 'open' && tokens[i].name === 'key') {
        let key = '';
        i += 1;
        while (tokens[i]?.type === 'text') {
          key += tokens[i].text;
          i += 1;
        }
        if (tokens[i]?.type !== 'close') throw httpError('This XML file has a key that does not close.');
        i += 1;
        const parsed = parseValue(tokens, i);
        if (key !== '__proto__' && key !== 'constructor' && key !== 'prototype') dict[key] = parsed.value;
        i = parsed.i;
      } else {
        i += 1;
      }
    }
    return { value: dict, i: i + 1 };
  }
  if (token.name === 'array') {
    const list = [];
    let i = index + 1;
    while (tokens[i] && !(tokens[i].type === 'close' && tokens[i].name === 'array')) {
      const parsed = parseValue(tokens, i);
      list.push(parsed.value);
      i = parsed.i;
    }
    return { value: list, i: i + 1 };
  }
  let depth = 1;
  let i = index + 1;
  while (i < tokens.length && depth > 0) {
    if (tokens[i].type === 'open') depth += 1;
    else if (tokens[i].type === 'close') depth -= 1;
    i += 1;
  }
  return { value: null, i };
}

export function parsePlist(xml) {
  const tokens = tokenizeXml(xml);
  const start = tokens.findIndex((token) => token.type === 'open' && token.name === 'plist');
  if (start < 0) throw httpError('This XML file is not a Music app playlist export.');
  let i = start + 1;
  while (tokens[i]?.type === 'text') i += 1;
  const parsed = parseValue(tokens, i);
  if (!parsed.value || typeof parsed.value !== 'object') {
    throw httpError('This XML file is not a Music app playlist export.');
  }
  return parsed.value;
}

function isSong(dict) {
  const kind = `${dict['Track Type'] || ''} ${dict.Kind || ''}`.toLowerCase();
  if (!kind.trim()) return true;
  return !/(video|movie|podcast|audiobook|pdf|ringtone|voice memo|itunes lp)/.test(kind);
}

function trackFromDict(dict, id) {
  if (!dict || typeof dict !== 'object' || !isSong(dict)) return null;
  const title = String(dict.Name || '').trim();
  if (!title) return null;
  return {
    title,
    artist: String(dict.Artist || dict['Album Artist'] || '').trim(),
    album: String(dict.Album || '').trim(),
    isrc: normalizeIsrc(dict.ISRC),
    spotifyUri: '',
    sourceId: `xml:${id}`,
  };
}

function parseAppleXml(text, filename) {
  const root = parsePlist(text);
  const tracksById = new Map();
  const trackDict = root.Tracks && typeof root.Tracks === 'object' ? root.Tracks : {};
  let skippedKind = 0;
  for (const [key, dict] of Object.entries(trackDict)) {
    if (!dict || typeof dict !== 'object') continue;
    if (!isSong(dict)) {
      skippedKind += 1;
      continue;
    }
    const id = dict['Track ID'] ?? key;
    const track = trackFromDict(dict, id);
    if (track) tracksById.set(String(id), track);
  }
  const rawPlaylists = Array.isArray(root.Playlists) ? root.Playlists : [];
  const playlists = [];
  for (const playlist of rawPlaylists) {
    if (!playlist || typeof playlist !== 'object') continue;
    const items = Array.isArray(playlist['Playlist Items']) ? playlist['Playlist Items'] : [];
    const tracks = [];
    const seen = new Set();
    for (const item of items) {
      const track = tracksById.get(String(item?.['Track ID']));
      if (!track || seen.has(track.sourceId)) continue;
      seen.add(track.sourceId);
      tracks.push(track);
    }
    playlists.push({
      name: String(playlist.Name || 'Untitled playlist').trim().slice(0, 100) || 'Untitled playlist',
      master: playlist.Master === true,
      tracks,
    });
  }
  const warnings = [];
  if (skippedKind) warnings.push(`Skipped ${skippedKind} non-song ${skippedKind === 1 ? 'item' : 'items'} (videos, podcasts, and similar).`);
  const user = playlists.filter((playlist) => !playlist.master);
  const master = playlists.find((playlist) => playlist.master);
  let groups = [];
  let loose = [];
  if (!user.length && master) {
    loose = master.tracks;
    warnings.push('This file is a Music library export. The songs will go to the one Spotify playlist you name.');
  } else if (!playlists.length && tracksById.size) {
    loose = [...tracksById.values()];
    warnings.push('No playlists were listed. The songs will go to the one Spotify playlist you name.');
  } else if (master) {
    const seen = new Set(user.flatMap((playlist) => playlist.tracks.map((track) => track.sourceId)));
    groups = user.map((playlist) => ({ name: playlist.name, tracks: playlist.tracks }));
    loose = master.tracks.filter((track) => !seen.has(track.sourceId));
    if (loose.length) {
      warnings.push(`${loose.length} library ${loose.length === 1 ? 'song is' : 'songs are'} not in a named playlist. They go to the playlist you name below.`);
    }
  } else {
    groups = user.map((playlist) => ({ name: playlist.name, tracks: playlist.tracks }));
  }
  const songCount = groups.reduce((sum, group) => sum + group.tracks.length, 0) + loose.length;
  if (!songCount) throw httpError('No songs found in this Music export.');
  return {
    format: 'xml',
    columns: [],
    groups,
    loose,
    warnings,
    sample: sampleTracks(groups, loose),
    suggestedName: playlistNameFromFile(filename),
  };
}

export function rememberImport(parsed) {
  const now = Date.now();
  for (const [id, item] of memory) {
    if (now - item.createdAt > 30 * 60 * 1000) memory.delete(id);
  }
  while (memory.size >= 3) {
    const oldest = [...memory.entries()].sort((a, b) => a[1].createdAt - b[1].createdAt)[0];
    if (!oldest) break;
    memory.delete(oldest[0]);
  }
  const importId = crypto.randomBytes(16).toString('hex');
  memory.set(importId, { ...parsed, createdAt: now });
  return importId;
}

export function recallImport(importId) {
  const item = memory.get(String(importId || ''));
  if (!item) return null;
  if (Date.now() - item.createdAt > 30 * 60 * 1000) {
    memory.delete(importId);
    return null;
  }
  return item;
}

export function publicPreview(parsed, importId) {
  return {
    importId,
    filename: parsed.filename,
    encoding: parsed.encoding,
    format: parsed.format,
    columns: parsed.columns,
    groups: parsed.groups.map((group) => ({ name: group.name, count: group.tracks.length })),
    looseCount: parsed.loose.length,
    songCount: parsed.groups.reduce((sum, group) => sum + group.tracks.length, 0) + parsed.loose.length,
    sample: parsed.sample,
    warnings: parsed.warnings,
    suggestedName: parsed.suggestedName,
  };
}
