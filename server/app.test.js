import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dir = mkdtempSync(path.join(tmpdir(), 'apple-music-spotify-'));
process.env.DATA_DIR = path.join(dir, 'data');
process.env.CONFIG_FILE = path.join(dir, '.env');
process.env.LOCAL_CONFIG = path.join(dir, 'missing.json');
const secret = 'super-secret-value-should-not-leak';
fs.writeFileSync(process.env.CONFIG_FILE, `SPOTIFY_CLIENT_ID=test-client\nSPOTIFY_CLIENT_SECRET=${secret}\n`);

const { createApp } = await import('./index.js');

async function withServer(fn) {
  const server = createApp().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
}

test('setup names missing Apple values and does not echo the Spotify secret', async () => {
  await withServer(async (base) => {
    const res = await fetch(`${base}/api/setup`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.spotify.ready, true);
    assert.equal(body.spotify.secretSet, true);
    assert.equal(body.apple.ready, false);
    const keys = body.apple.missing.map((item) => item.key);
    assert.ok(keys.includes('APPLE_TEAM_ID'));
    assert.ok(keys.includes('APPLE_KEY_ID'));
    assert.ok(keys.includes('APPLE_PRIVATE_KEY_PATH'));
    assert.equal(JSON.stringify(body).includes(secret), false);
    assert.match(body.redirectUri, /\/api\/spotify\/callback$/);
  });
});

test('file preview works without Apple or a Spotify session', async () => {
  await withServer(async (base) => {
    const csv = fs.readFileSync(new URL('../examples/playlist.csv', import.meta.url));
    const preview = await fetch(`${base}/api/import/preview`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Filename': encodeURIComponent('playlist.csv'),
      },
      body: csv,
    });
    const body = await preview.json();
    assert.equal(preview.status, 200);
    assert.equal(body.songCount, 3);
    assert.equal(body.groups[0].name, 'Road Trip');
    const transfer = await fetch(`${base}/api/transfer/file`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ importId: body.importId, destinationPlaylistName: 'Imported' }),
    });
    const denied = await transfer.json();
    assert.equal(transfer.status, 400);
    assert.match(denied.error, /Connect Spotify/);
  });
});

test('unmatched list starts empty and transfer requires Spotify', async () => {
  await withServer(async (base) => {
    const unmatched = await fetch(`${base}/api/unmatched`);
    assert.deepEqual(await unmatched.json(), { items: [] });
    const apple = await fetch(`${base}/api/transfer/apple`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(apple.status, 400);
    const health = await fetch(`${base}/api/health`);
    assert.deepEqual(await health.json(), { ok: true });
  });
});
