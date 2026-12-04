import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const KNOWN = [
  'SPOTIFY_CLIENT_ID',
  'SPOTIFY_CLIENT_SECRET',
  'SPOTIFY_REDIRECT_URI',
  'APPLE_TEAM_ID',
  'APPLE_KEY_ID',
  'APPLE_PRIVATE_KEY_PATH',
  'APPLE_PRIVATE_KEY',
  'APPLE_APP_NAME',
  'API_PORT',
  'WEB_ORIGIN',
  'DATA_DIR',
];

export function projectRoot() {
  return root;
}

export function parseEnv(text) {
  const out = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"'))
      || (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value.replace(/\\n/g, '\n');
  }
  return out;
}

function readEnvFile(file) {
  try {
    return { values: parseEnv(fs.readFileSync(file, 'utf8')), problem: '' };
  } catch (err) {
    if (err.code === 'ENOENT') return { values: {}, problem: '' };
    return { values: {}, problem: `Could not read ${file}.` };
  }
}

function readJsonConfig(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { values: {}, problem: `${file} must be a JSON object.` };
    }
    return { values: parsed, problem: '' };
  } catch (err) {
    if (err.code === 'ENOENT') return { values: {}, problem: '' };
    return { values: {}, problem: `Could not parse ${path.basename(file)}. Check that it is valid JSON.` };
  }
}

function pickNonEmpty(source) {
  const out = {};
  for (const key of KNOWN) {
    const value = source?.[key];
    if (typeof value === 'string' && value.trim()) out[key] = value.trim();
    else if (typeof value === 'number' && Number.isFinite(value)) out[key] = String(value);
  }
  return out;
}

export function loadConfig() {
  const envFile = process.env.CONFIG_FILE || path.join(root, '.env');
  const jsonFile = process.env.LOCAL_CONFIG || path.join(root, 'config.local.json');
  const fromEnv = readEnvFile(envFile);
  const fromJson = readJsonConfig(jsonFile);
  const merged = {
    ...pickNonEmpty(fromEnv.values),
    ...pickNonEmpty(fromJson.values),
    ...pickNonEmpty(process.env),
  };
  const port = Number(merged.API_PORT || 8787);
  const safePort = Number.isInteger(port) && port > 0 && port < 65536 ? port : 8787;
  return {
    root,
    envFile,
    jsonFile,
    problems: [fromEnv.problem, fromJson.problem].filter(Boolean),
    port: safePort,
    dataDir: merged.DATA_DIR || path.join(root, 'data'),
    webOrigin: String(merged.WEB_ORIGIN || 'http://127.0.0.1:5173').replace(/\/+$/, ''),
    redirectUri: merged.SPOTIFY_REDIRECT_URI || `http://127.0.0.1:${safePort}/api/spotify/callback`,
    apiOrigin: `http://127.0.0.1:${safePort}`,
    spotifyClientId: merged.SPOTIFY_CLIENT_ID || '',
    spotifyClientSecret: merged.SPOTIFY_CLIENT_SECRET || '',
    appleTeamId: merged.APPLE_TEAM_ID || '',
    appleKeyId: merged.APPLE_KEY_ID || '',
    applePrivateKeyPath: merged.APPLE_PRIVATE_KEY_PATH || '',
    applePrivateKey: merged.APPLE_PRIVATE_KEY || '',
    appleAppName: merged.APPLE_APP_NAME || 'Apple Music to Spotify',
  };
}

function appleKeyStatus(config) {
  if (config.applePrivateKey) {
    if (config.applePrivateKey.includes('PRIVATE KEY') || /^[A-Za-z0-9+/=\s]+$/.test(config.applePrivateKey)) {
      return { ok: true, problem: '' };
    }
    return { ok: false, problem: 'APPLE_PRIVATE_KEY is set, but it does not look like a PEM private key.' };
  }
  if (!config.applePrivateKeyPath) return { ok: false, problem: '' };
  const resolved = path.resolve(config.root, config.applePrivateKeyPath);
  if (fs.existsSync(resolved)) return { ok: true, problem: '' };
  return {
    ok: false,
    problem: `APPLE_PRIVATE_KEY_PATH is set to ${config.applePrivateKeyPath}, and that file is not there.`,
  };
}

export function describeSetup(config = loadConfig()) {
  const spotifyMissing = [];
  if (!config.spotifyClientId) {
    spotifyMissing.push({
      key: 'SPOTIFY_CLIENT_ID',
      hint: 'Spotify Developer Dashboard → your app → Client ID. Also add the redirect URI below to that app, and in Development Mode add the Spotify account you will sign in with under User Management.',
    });
  }
  const appleMissing = [];
  if (!config.appleTeamId) {
    appleMissing.push({
      key: 'APPLE_TEAM_ID',
      hint: 'developer.apple.com → Membership details → Team ID.',
    });
  }
  if (!config.appleKeyId) {
    appleMissing.push({
      key: 'APPLE_KEY_ID',
      hint: 'developer.apple.com → Certificates, IDs & Profiles → Keys → the Key ID of a key with MusicKit enabled.',
    });
  }
  const key = appleKeyStatus(config);
  if (!key.ok) {
    appleMissing.push({
      key: 'APPLE_PRIVATE_KEY_PATH',
      hint: key.problem || 'Absolute path to the AuthKey_XXXXXXXXXX.p8 file downloaded from Apple. Or set APPLE_PRIVATE_KEY to the PEM, with \\n for line breaks. Also register the domain 127.0.0.1 on the Music ID.',
    });
  }
  return {
    configFile: config.envFile,
    alternateFile: config.jsonFile,
    problems: config.problems,
    redirectUri: config.redirectUri,
    webOrigin: config.webOrigin,
    apiOrigin: config.apiOrigin,
    loginUrl: config.spotifyClientId ? `${config.apiOrigin}/api/spotify/login` : null,
    libraryPlaylistName: 'Apple Music Library',
    spotify: {
      ready: spotifyMissing.length === 0,
      missing: spotifyMissing,
      secretSet: Boolean(config.spotifyClientSecret),
    },
    apple: {
      ready: appleMissing.length === 0,
      missing: appleMissing,
    },
  };
}
