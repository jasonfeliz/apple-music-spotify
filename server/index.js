import path from 'node:path';
import { pathToFileURL } from 'node:url';
import express from 'express';
import {
  appleAccount,
  clearAppleUser,
  getDeveloperToken,
  hasAppleUser,
  saveAppleUserToken,
} from './apple.js';
import { describeSetup, loadConfig } from './config.js';
import { parseImport, publicPreview, rememberImport } from './importFile.js';
import {
  SPOTIFY_SCOPES,
  connectWithCode,
  createPkce,
  createPlaylist,
  disconnectSpotify,
  getPlaylist,
  listPlaylists,
  listTracks,
  removePlaylist,
  renamePlaylist,
  spotifyAccount,
} from './spotify.js';
import { clearUnmatched, listUnmatched } from './unmatched.js';
import { cancelJob, currentJob, startAppleTransfer, startFileTransfer } from './transfer.js';

function bad(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function route(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res)).catch(next);
  };
}

function readCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(part.slice(idx + 1).trim());
    } catch {
      out[key] = '';
    }
  }
  return out;
}

function setCookie(res, name, value, maxAge) {
  const cookie = `${name}=${encodeURIComponent(value)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}`;
  const prev = res.getHeader('Set-Cookie');
  const next = prev ? [...(Array.isArray(prev) ? prev : [prev]), cookie] : [cookie];
  res.setHeader('Set-Cookie', next);
}

function clearCookie(res, name) {
  setCookie(res, name, '', 0);
}

function playlistName(value) {
  return String(value || '').trim().slice(0, 100);
}

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    const started = Date.now();
    res.on('finish', () => {
      console.log(`${req.method} ${req.path} ${res.statusCode} ${Date.now() - started}ms`);
    });
    next();
  });
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.get('/api/setup', (_req, res) => {
    res.json(describeSetup());
  });

  app.get('/api/status', route(async (_req, res) => {
    const [spotify, apple] = await Promise.all([spotifyAccount(), appleAccount()]);
    res.json({ spotify, apple });
  }));

  app.get('/api/spotify/login', (req, res) => {
    const config = loadConfig();
    if (!config.spotifyClientId) {
      res.redirect(`${config.webOrigin}/?spotify=error&reason=missing_config`);
      return;
    }
    const { verifier, challenge, state } = createPkce();
    setCookie(res, 'sf_verifier', verifier, 600);
    setCookie(res, 'sf_state', state, 600);
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: config.spotifyClientId,
      redirect_uri: config.redirectUri,
      code_challenge_method: 'S256',
      code_challenge: challenge,
      state,
      scope: SPOTIFY_SCOPES,
    });
    res.redirect(`https://accounts.spotify.com/authorize?${params}`);
  });

  app.get('/api/spotify/callback', route(async (req, res) => {
    const config = loadConfig();
    const fail = (reason) => {
      clearCookie(res, 'sf_verifier');
      clearCookie(res, 'sf_state');
      res.redirect(`${config.webOrigin}/?spotify=error&reason=${reason}`);
    };
    if (req.query.error) {
      fail('denied');
      return;
    }
    const cookies = readCookies(req);
    if (!req.query.state || req.query.state !== cookies.sf_state || !cookies.sf_verifier) {
      fail('state');
      return;
    }
    try {
      await connectWithCode({ code: String(req.query.code || ''), verifier: cookies.sf_verifier });
      clearCookie(res, 'sf_verifier');
      clearCookie(res, 'sf_state');
      res.redirect(`${config.webOrigin}/?spotify=connected`);
    } catch {
      fail('token');
    }
  }));

  app.post('/api/spotify/disconnect', (_req, res) => {
    disconnectSpotify();
    res.json({ ok: true });
  });

  app.get('/api/spotify/playlists', route(async (_req, res) => {
    res.json({ items: await listPlaylists() });
  }));

  app.post('/api/spotify/playlists', route(async (req, res) => {
    const name = playlistName(req.body?.name);
    if (!name) throw bad('Name the playlist.');
    const playlist = await createPlaylist({ name, isPublic: Boolean(req.body?.isPublic), description: '' });
    res.status(201).json(playlist);
  }));

  app.get('/api/spotify/playlists/:id', route(async (req, res) => {
    res.json(await getPlaylist(req.params.id));
  }));

  app.get('/api/spotify/playlists/:id/tracks', route(async (req, res) => {
    res.json(await listTracks(req.params.id, req.query.offset, req.query.limit));
  }));

  app.patch('/api/spotify/playlists/:id', route(async (req, res) => {
    const name = playlistName(req.body?.name);
    if (!name) throw bad('Name the playlist.');
    res.json(await renamePlaylist(req.params.id, name));
  }));

  app.delete('/api/spotify/playlists/:id', route(async (req, res) => {
    await removePlaylist(req.params.id);
    res.json({ ok: true });
  }));

  app.get('/api/apple/config', (req, res) => {
    const config = loadConfig();
    const token = getDeveloperToken(config);
    res.json({ developerToken: token, appName: config.appleAppName });
  });

  app.post('/api/apple/session', (req, res) => {
    saveAppleUserToken(req.body?.musicUserToken);
    res.json({ ok: true, connected: hasAppleUser() });
  });

  app.delete('/api/apple/session', (_req, res) => {
    clearAppleUser();
    res.json({ ok: true });
  });

  app.post('/api/import/preview', express.raw({ type: '*/*', limit: '20mb' }), (req, res, next) => {
    try {
      let filename = 'import.csv';
      try {
        filename = decodeURIComponent(String(req.get('x-filename') || filename));
      } catch {
        filename = 'import.csv';
      }
      filename = path.basename(filename).slice(0, 180) || 'import.csv';
      const parsed = parseImport(req.body, filename);
      const importId = rememberImport(parsed);
      res.json(publicPreview(parsed, importId));
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/transfer/apple', route(async (req, res) => {
    res.status(202).json(await startAppleTransfer(req.body || {}));
  }));

  app.post('/api/transfer/file', route(async (req, res) => {
    res.status(202).json(await startFileTransfer(req.body || {}));
  }));

  app.get('/api/transfer', (_req, res) => {
    res.json(currentJob());
  });

  app.post('/api/transfer/cancel', (_req, res) => {
    res.json(cancelJob());
  });

  app.get('/api/unmatched', (_req, res) => {
    res.json({ items: listUnmatched().slice().reverse() });
  });

  app.delete('/api/unmatched', (_req, res) => {
    clearUnmatched();
    res.json({ items: [] });
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Not found.' });
  });

  app.use((err, _req, res, _next) => {
    if (err?.type === 'entity.too.large') {
      res.status(413).json({ error: 'That file is larger than 20 MB.' });
      return;
    }
    const status = err.status || 500;
    if (status === 500) console.error(err.message);
    res.status(status).json({
      error: status === 500 ? 'Something went wrong on the local server.' : err.message,
    });
  });

  return app;
}

export function start() {
  const { port } = loadConfig();
  const server = createApp().listen(port, '127.0.0.1');
  server.on('error', (err) => {
    console.error(err.code === 'EADDRINUSE' ? `Port ${port} is already in use.` : err.message);
    process.exit(1);
  });
  server.on('listening', () => {
    const setup = describeSetup();
    console.log(`API http://127.0.0.1:${port}`);
    console.log('UI  http://127.0.0.1:5173');
    console.log(`Spotify credentials: ${setup.spotify.ready ? 'found' : 'missing'}`);
    console.log(`Apple credentials: ${setup.apple.ready ? 'found' : 'missing'}`);
  });
  return server;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) start();
