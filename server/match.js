export function normalizeName(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .replace(/\((?:[^)]*)\)|\[(?:[^\]]*)\]/g, ' ')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\b(remaster(?:ed)?|mono|stereo|radio edit|album version|single version|bonus track)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeIsrc(value) {
  const cleaned = String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(cleaned) ? cleaned : '';
}

export function normalizeSpotifyUri(value) {
  const text = String(value || '').trim();
  const uri = text.match(/^spotify:track:([A-Za-z0-9]+)$/);
  if (uri) return `spotify:track:${uri[1]}`;
  const url = text.match(/open\.spotify\.com\/track\/([A-Za-z0-9]+)/);
  if (url) return `spotify:track:${url[1]}`;
  return '';
}

export function isrcSearchQuery(isrc) {
  return `isrc:${normalizeIsrc(isrc)}`;
}

export function textSearchQuery(title, artist) {
  const clean = (value) => String(value || '').replace(/["\\]/g, ' ').replace(/\s+/g, ' ').trim();
  return `track:${clean(title)} artist:${clean(artist)}`;
}

function artistCores(artist) {
  return normalizeName(artist)
    .split(/\s+(?:and|x|feat|ft|featuring)\s+|,/g)
    .map((part) => part.trim())
    .filter(Boolean);
}

export function artistAgrees(wanted, found) {
  const leftParts = artistCores(wanted);
  const rightParts = artistCores(found);
  if (!leftParts.length || !rightParts.length) return false;
  if (leftParts[0] === rightParts[0]) return true;
  const left = leftParts.join(' ');
  const right = rightParts.join(' ');
  if (left === right) return true;
  if (left.length >= 4 && right.length >= 4 && (left.includes(right) || right.includes(left))) return true;
  return leftParts.some((part) => part.length >= 3 && rightParts.includes(part));
}

function levenshteinRatio(a, b) {
  if (a === b) return 1;
  if (!a.length || !b.length) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const cur = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(cur[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    prev = cur;
  }
  return 1 - prev[b.length] / Math.max(a.length, b.length);
}

export function titleAgrees(wanted, found) {
  const left = normalizeName(wanted);
  const right = normalizeName(found);
  if (!left || !right) return false;
  if (left === right) return true;
  const shorter = left.length < right.length ? left : right;
  const longer = left.length < right.length ? right : left;
  if (longer.startsWith(shorter) && longer.length - shorter.length <= 3 && shorter.length >= 5) return true;
  return levenshteinRatio(left, right) >= 0.92;
}

export function pickSpotifyTrack(wanted, candidates) {
  const viable = (candidates || []).filter((candidate) => (
    candidate?.uri
    && titleAgrees(wanted.title, candidate.name)
    && artistAgrees(wanted.artist, candidate.artists)
  ));
  if (!viable.length) return null;
  viable.sort((a, b) => scoreTrack(wanted, b) - scoreTrack(wanted, a));
  return viable[0];
}

function scoreTrack(wanted, candidate) {
  let score = 0;
  if (normalizeName(wanted.title) === normalizeName(candidate.name)) score += 4;
  if (normalizeName(wanted.artist) === normalizeName(candidate.artists)) score += 2;
  return score;
}

export function acceptIsrc(wanted, candidates) {
  const tracks = (candidates || []).filter((candidate) => candidate?.uri);
  if (!tracks.length) return '';
  if (tracks.length === 1) {
    const candidate = tracks[0];
    const titleOk = Boolean(wanted.title) && titleAgrees(wanted.title, candidate.name);
    const artistOk = Boolean(wanted.artist) && artistAgrees(wanted.artist, candidate.artists);
    if (!wanted.title && !wanted.artist) return candidate.uri;
    if (titleOk || artistOk) return candidate.uri;
    return '';
  }
  return pickSpotifyTrack(wanted, tracks)?.uri || '';
}

export function planMatch(track) {
  const uri = normalizeSpotifyUri(track?.spotifyUri);
  if (uri) return { type: 'uri', uri };
  const title = String(track?.title || '').trim();
  if (!title) return { type: 'reject', reason: 'Missing title' };
  const isrc = normalizeIsrc(track?.isrc);
  const artist = String(track?.artist || '').trim();
  if (isrc) return { type: 'isrc', isrc, title, artist };
  if (!artist) return { type: 'reject', reason: 'Missing artist' };
  return { type: 'text', title, artist };
}
