import crypto from 'node:crypto';
import { loadConfig } from './config.js';
import { fetchJson, spotifyLimiter } from './http.js';
import { readJson, removeFile, writeJson } from './store.js';

const SESSION = 'spotify-session.json';
export const SPOTIFY_SCOPES = [
  'playlist-read-private',
  'playlist-read-collaborative',
  'playlist-modify-private',
  'playlist-modify-public',
].join(' ');

let refreshLock = null;
let meCache = null;
let playlistCache = null;
let collectionNoun = 'items';
let addNoun = 'items';

function readSession() {
  const session = readJson(SESSION, null);
  if (!session?.accessToken) return null;
  return session;
}

export function disconnectSpotify() {
  removeFile(SESSION);
  refreshLock = null;
  meCache = null;
  playlistCache = null;
}

export function createPkce() {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const state = crypto.randomBytes(16).toString('hex');
  return { verifier, challenge, state };
}

function tokenHeaders(config) {
  const headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
  if (config.spotifyClientSecret) {
    headers.Authorization = `Basic ${Buffer.from(`${config.spotifyClientId}:${config.spotifyClientSecret}`).toString('base64')}`;
  }
  return headers;
}

function saveTokenResponse(body, previous) {
  const session = {
    accessToken: body.access_token,
    refreshToken: body.refresh_token || previous?.refreshToken || '',
    expiresAt: Date.now() + Number(body.expires_in || 3600) * 1000,
    scope: body.scope || previous?.scope || '',
  };
  writeJson(SESSION, session);
  meCache = null;
  playlistCache = null;
  return session;
}

export async function connectWithCode({ code, verifier }) {
  const config = loadConfig();
  if (!config.spotifyClientId) {
    const err = new Error('SPOTIFY_CLIENT_ID is missing.');
    err.status = 400;
    throw err;
  }
  const params = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: config.redirectUri,
    client_id: config.spotifyClientId,
    code_verifier: verifier,
  });
  const body = await fetchJson(spotifyLimiter, 'https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: tokenHeaders(config),
    body: params.toString(),
  }, { service: 'Spotify' });
  saveTokenResponse(body, null);
}

async function refreshSession(session) {
  const config = loadConfig();
  if (!session?.refreshToken) {
    removeFile(SESSION);
    const err = new Error('Spotify session expired. Connect again.');
    err.status = 401;
    throw err;
  }
  const params = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: session.refreshToken,
    client_id: config.spotifyClientId,
  });
  try {
    const body = await fetchJson(spotifyLimiter, 'https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: tokenHeaders(config),
      body: params.toString(),
    }, { service: 'Spotify' });
    return saveTokenResponse(body, session);
  } catch {
    removeFile(SESSION);
    meCache = null;
    const err = new Error('Spotify session expired. Connect again.');
    err.status = 401;
    throw err;
  }
}

async function ensureAccessToken() {
  const session = readSession();
  if (!session) {
    const err = new Error('Spotify is not connected.');
    err.status = 400;
    throw err;
  }
  if (session.expiresAt - Date.now() > 60_000) return session.accessToken;
  if (!refreshLock) refreshLock = refreshSession(session).finally(() => { refreshLock = null; });
  const next = await refreshLock;
  return next.accessToken;
}

async function forceRefresh() {
  const session = readSession();
  refreshLock = refreshSession(session).finally(() => { refreshLock = null; });
  await refreshLock;
}

async function spotifyFetch(path, { method = 'GET', body, retryAuth = true } = {}) {
  const token = await ensureAccessToken();
  const url = path.startsWith('http') ? path : `https://api.spotify.com/v1${path}`;
  try {
    return await fetchJson(spotifyLimiter, url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    }, { service: 'Spotify' });
  } catch (err) {
    if (err.status === 401 && retryAuth) {
      await forceRefresh();
      return spotifyFetch(path, { method, body, retryAuth: false });
    }
    throw err;
  }
}

function toApiPath(next) {
  if (!next) return '';
  try {
    const url = new URL(next);
    return `${url.pathname.replace(/^\/v1/, '')}${url.search}`;
  } catch {
    return next;
  }
}

async function currentUser() {
  if (meCache && Date.now() - meCache.at < 60_000) return meCache.user;
  const user = await spotifyFetch('/me');
  meCache = { at: Date.now(), user };
  return user;
}

export async function spotifyAccount() {
  if (!readSession()) return { connected: false };
  try {
    const me = await currentUser();
    return { connected: true, displayName: me.display_name || me.id, id: me.id };
  } catch (err) {
    return {
      connected: false,
      error: err.status === 401 ? 'Spotify session expired. Connect again.' : err.message,
    };
  }
}

function assertId(id) {
  if (!/^[A-Za-z0-9]+$/.test(id || '')) {
    const err = new Error('That Spotify playlist id is not valid.');
    err.status = 400;
    throw err;
  }
}

function mapPlaylist(item, meId) {
  return {
    id: item.id,
    name: item.name || '',
    description: item.description || '',
    ownerName: item.owner?.display_name || item.owner?.id || '',
    ownerId: item.owner?.id || '',
    isOwner: item.owner?.id === meId,
    trackCount: item.tracks?.total ?? item.items?.total ?? 0,
    public: item.public === true,
  };
}

export function mapTrack(track) {
  if (!track || track.type === 'episode' || track.is_local) return null;
  if (!track.uri || !String(track.uri).startsWith('spotify:track:')) return null;
  return {
    id: track.id,
    uri: track.uri,
    name: track.name || '',
    artists: (track.artists || []).map((artist) => artist.name).filter(Boolean).join(', '),
    album: track.album?.name || '',
  };
}

function bustPlaylists() {
  playlistCache = null;
}

export async function listPlaylists() {
  if (playlistCache && Date.now() - playlistCache.at < 15_000) return playlistCache.playlists;
  const me = await currentUser();
  const playlists = [];
  let path = '/me/playlists?limit=50';
  while (path && playlists.length < 2000) {
    const page = await spotifyFetch(path);
    for (const item of page?.items || []) playlists.push(mapPlaylist(item, me.id));
    path = toApiPath(page?.next);
  }
  playlistCache = { at: Date.now(), playlists };
  return playlists;
}

export async function getPlaylist(id) {
  assertId(id);
  const me = await currentUser();
  const item = await spotifyFetch(`/playlists/${id}`);
  return mapPlaylist(item, me.id);
}

async function getCollection(id, offset, limit) {
  const path = `/playlists/${id}/${collectionNoun}?limit=${limit}&offset=${offset}`;
  try {
    return await spotifyFetch(path);
  } catch (err) {
    if (collectionNoun === 'items' && err.status === 404) {
      collectionNoun = 'tracks';
      return spotifyFetch(`/playlists/${id}/tracks?limit=${limit}&offset=${offset}`);
    }
    throw err;
  }
}

export async function listTracks(id, offset = 0, limit = 50) {
  assertId(id);
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 50);
  const safeOffset = Math.max(Number(offset) || 0, 0);
  const page = await getCollection(id, safeOffset, safeLimit);
  const items = [];
  for (const entry of page?.items || []) {
    const track = mapTrack(entry.item || entry.track);
    if (track) items.push(track);
  }
  const total = page?.total || 0;
  const nextOffset = safeOffset + safeLimit < total ? safeOffset + safeLimit : null;
  return { items, total, nextOffset };
}

export async function allTrackUris(id) {
  assertId(id);
  const uris = new Set();
  let offset = 0;
  for (;;) {
    const page = await getCollection(id, offset, 50);
    for (const entry of page?.items || []) {
      const track = mapTrack(entry.item || entry.track);
      if (track) uris.add(track.uri);
    }
    const total = page?.total || 0;
    offset += 50;
    if (!page?.items?.length || offset >= total || offset >= 20_000) break;
  }
  return uris;
}

export async function createPlaylist({ name, isPublic = false, description = '' }) {
  bustPlaylists();
  const body = { name, public: Boolean(isPublic), description };
  let created;
  try {
    created = await spotifyFetch('/me/playlists', { method: 'POST', body });
  } catch (err) {
    if (err.status !== 404 && err.status !== 405) throw err;
    const me = await currentUser();
    created = await spotifyFetch(`/users/${encodeURIComponent(me.id)}/playlists`, { method: 'POST', body });
  }
  const me = await currentUser();
  return mapPlaylist(created, me.id);
}

export async function renamePlaylist(id, name) {
  const playlist = await getPlaylist(id);
  if (!playlist.isOwner) {
    const err = new Error('Only playlists you own can be renamed.');
    err.status = 400;
    throw err;
  }
  await spotifyFetch(`/playlists/${id}`, { method: 'PUT', body: { name } });
  bustPlaylists();
  return { ...playlist, name };
}

export async function removePlaylist(id) {
  assertId(id);
  await spotifyFetch(`/playlists/${id}/followers`, { method: 'DELETE' });
  bustPlaylists();
}

export async function searchTracks(q) {
  const params = new URLSearchParams({
    type: 'track',
    limit: '5',
    market: 'from_token',
    q,
  });
  const body = await spotifyFetch(`/search?${params}`);
  return (body?.tracks?.items || []).map(mapTrack).filter(Boolean);
}

export async function addTrackUris(id, uris) {
  assertId(id);
  if (!uris.length) return;
  try {
    await spotifyFetch(`/playlists/${id}/${addNoun}`, { method: 'POST', body: { uris } });
  } catch (err) {
    if (addNoun === 'items' && (err.status === 404 || err.status === 405)) {
      addNoun = 'tracks';
      await spotifyFetch(`/playlists/${id}/tracks`, { method: 'POST', body: { uris } });
      return;
    }
    throw err;
  }
}
