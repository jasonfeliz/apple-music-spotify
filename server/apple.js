import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from './config.js';
import { appleLimiter, fetchJson } from './http.js';
import { readJson, removeFile, writeJson } from './store.js';

const USER_FILE = 'apple-session.json';
let tokenCache = null;
let statusCache = null;

export function signDeveloperToken({ teamId, keyId, privateKeyPem, now = Math.floor(Date.now() / 1000) }) {
  const header = Buffer.from(JSON.stringify({ alg: 'ES256', kid: keyId })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({
    iss: teamId,
    iat: now,
    exp: now + 60 * 60 * 12,
  })).toString('base64url');
  const data = `${header}.${payload}`;
  const signer = crypto.createSign('SHA256');
  signer.update(data);
  signer.end();
  const signature = signer.sign({ key: privateKeyPem, dsaEncoding: 'ieee-p1363' });
  return `${data}.${signature.toString('base64url')}`;
}

function loadPrivateKey(config) {
  if (config.applePrivateKey) {
    if (config.applePrivateKey.includes('PRIVATE KEY')) return config.applePrivateKey;
    const body = config.applePrivateKey.replace(/\s+/g, '');
    const lines = body.match(/.{1,64}/g)?.join('\n') || body;
    return `-----BEGIN PRIVATE KEY-----\n${lines}\n-----END PRIVATE KEY-----\n`;
  }
  if (!config.applePrivateKeyPath) return '';
  const resolved = path.resolve(config.root, config.applePrivateKeyPath);
  return fs.readFileSync(resolved, 'utf8');
}

export function getDeveloperToken(config = loadConfig()) {
  if (!config.appleTeamId || !config.appleKeyId) {
    const err = new Error('Apple Music credentials are missing. Paste APPLE_TEAM_ID and APPLE_KEY_ID into .env.');
    err.status = 400;
    throw err;
  }
  let pem = '';
  try {
    pem = loadPrivateKey(config);
  } catch (err) {
    const wrapped = new Error(err.code === 'ENOENT'
      ? `APPLE_PRIVATE_KEY_PATH does not point to a file (${config.applePrivateKeyPath}).`
      : 'The Apple private key could not be read.');
    wrapped.status = 400;
    throw wrapped;
  }
  if (!pem || !pem.includes('PRIVATE KEY')) {
    const err = new Error('The Apple private key must be the .p8 PEM file from Apple. Set APPLE_PRIVATE_KEY_PATH or APPLE_PRIVATE_KEY.');
    err.status = 400;
    throw err;
  }
  const fingerprint = crypto.createHash('sha256').update(pem).update(config.appleTeamId).update(config.appleKeyId).digest('hex');
  if (tokenCache && tokenCache.fingerprint === fingerprint && tokenCache.exp - Date.now() > 60_000) {
    return tokenCache.token;
  }
  let token;
  try {
    token = signDeveloperToken({
      teamId: config.appleTeamId,
      keyId: config.appleKeyId,
      privateKeyPem: pem,
    });
  } catch {
    const err = new Error('The Apple private key could not sign a developer token. Check that APPLE_PRIVATE_KEY_PATH is the .p8 file from the MusicKit key.');
    err.status = 400;
    throw err;
  }
  tokenCache = { token, fingerprint, exp: Date.now() + 11 * 60 * 60 * 1000 };
  return token;
}

export function saveAppleUserToken(token) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 8000 || /\s/.test(token)) {
    const err = new Error('Apple Music did not return a usable user token. Try connecting again.');
    err.status = 400;
    throw err;
  }
  writeJson(USER_FILE, { musicUserToken: token, storedAt: new Date().toISOString() });
  statusCache = null;
}

export function clearAppleUser() {
  removeFile(USER_FILE);
  statusCache = null;
}

function readAppleUser() {
  return readJson(USER_FILE, null)?.musicUserToken || '';
}

export function hasAppleUser() {
  return Boolean(readAppleUser());
}

async function appleFetch(apiPath) {
  const developer = getDeveloperToken();
  const user = readAppleUser();
  if (!user) {
    const err = new Error('Apple Music is not connected.');
    err.status = 400;
    throw err;
  }
  const url = apiPath.startsWith('http') ? apiPath : `https://api.music.apple.com${apiPath}`;
  try {
    return await fetchJson(appleLimiter, url, {
      headers: {
        Authorization: `Bearer ${developer}`,
        'Music-User-Token': user,
      },
    }, { service: 'Apple Music' });
  } catch (err) {
    if (err.status === 401 || err.status === 403) {
      clearAppleUser();
      const wrapped = new Error('Apple Music refused the session. Connect again. If it keeps failing, check the MusicKit key and that 127.0.0.1 is registered on the Music ID.');
      wrapped.status = 401;
      throw wrapped;
    }
    throw err;
  }
}

export async function appleAccount() {
  const configured = Boolean(loadConfig().appleTeamId && loadConfig().appleKeyId && (loadConfig().applePrivateKey || loadConfig().applePrivateKeyPath));
  if (!readAppleUser()) return { connected: false, configured };
  if (statusCache && Date.now() - statusCache.at < 30_000) return statusCache.value;
  try {
    const page = await appleFetch('/v1/me/storefront');
    const value = { connected: true, configured: true, storefront: page?.data?.[0]?.id || '' };
    statusCache = { at: Date.now(), value };
    return value;
  } catch {
    return { connected: false, configured, error: 'Apple Music session expired. Connect again.' };
  }
}

function withQuery(url) {
  const parsed = new URL(url, 'https://api.music.apple.com');
  if (!parsed.searchParams.has('limit')) parsed.searchParams.set('limit', '100');
  if (!parsed.searchParams.has('include')) parsed.searchParams.set('include', 'catalog');
  return parsed.toString();
}

async function collect(firstPath, onCount) {
  const items = [];
  let url = withQuery(firstPath);
  while (url) {
    const page = await appleFetch(url);
    items.push(...(page?.data || []));
    if (onCount) onCount(items.length, page?.meta?.total ?? null);
    const next = page?.next;
    if (!next) break;
    url = withQuery(next.startsWith('http') ? next : `https://api.music.apple.com${next}`);
  }
  return items;
}

export function extractAppleTrack(resource) {
  const type = resource?.type;
  if (type !== 'library-songs' && type !== 'songs') return null;
  const attr = resource.attributes || {};
  const catalog = resource.relationships?.catalog?.data?.[0];
  const catalogAttr = catalog?.attributes || {};
  const title = attr.name || catalogAttr.name || '';
  if (!title) return null;
  return {
    title,
    artist: attr.artistName || catalogAttr.artistName || '',
    album: attr.albumName || catalogAttr.albumName || '',
    isrc: catalogAttr.isrc || attr.isrc || '',
    spotifyUri: '',
    sourceId: resource.id,
    catalogId: catalog?.id || attr.playParams?.catalogId || '',
  };
}

export async function listApplePlaylists(onCount) {
  const raw = await collect('/v1/me/library/playlists', onCount);
  return raw
    .map((item) => ({ id: item.id, name: item.attributes?.name || 'Untitled playlist' }))
    .filter((item) => item.id);
}

export async function listApplePlaylistTracks(id, onCount) {
  const raw = await collect(`/v1/me/library/playlists/${encodeURIComponent(id)}/tracks`, onCount);
  return raw.map(extractAppleTrack).filter(Boolean);
}

export async function listAppleLibrarySongs(onCount) {
  const raw = await collect('/v1/me/library/songs', onCount);
  return raw.map(extractAppleTrack).filter(Boolean);
}
