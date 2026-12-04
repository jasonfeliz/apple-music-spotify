import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { parseImport } from './importFile.js';

test('CSV groups playlist rows and keeps songs with no playlist', () => {
  const csv = fs.readFileSync(new URL('../examples/playlist.csv', import.meta.url));
  const parsed = parseImport(csv, 'playlist.csv');
  assert.equal(parsed.format, 'csv');
  assert.equal(parsed.groups.length, 1);
  assert.equal(parsed.groups[0].name, 'Road Trip');
  assert.equal(parsed.groups[0].tracks.length, 2);
  assert.equal(parsed.groups[0].tracks[0].title, 'Example Song');
  assert.equal(parsed.groups[0].tracks[0].isrc, 'USAAA0000001');
  assert.equal(parsed.groups[0].tracks[1].title, 'Song, With a Comma');
  assert.equal(parsed.loose.length, 1);
  assert.equal(parsed.loose[0].title, 'Loose Song');
});

test('UTF-16 tab text and a Spotify link are accepted', () => {
  const text = 'Name\tArtist\tSpotify URI\nSong\tPerson\thttps://open.spotify.com/track/abc123\n';
  const buffer = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
  const parsed = parseImport(buffer, 'Library.txt');
  assert.equal(parsed.encoding, 'utf-16le');
  assert.equal(parsed.format, 'tsv');
  assert.equal(parsed.loose[0].spotifyUri, 'spotify:track:abc123');
  assert.equal(parsed.suggestedName, 'Library');
});

test('a header without a title column is rejected', () => {
  assert.throws(() => parseImport(Buffer.from('Artist,Album\nPerson,Record\n'), 'bad.csv'), /No title column/);
});

test('Music app XML skips the master library playlist and non-songs', () => {
  const xml = fs.readFileSync(new URL('../examples/playlist.xml', import.meta.url));
  const parsed = parseImport(xml, 'playlist.xml');
  assert.equal(parsed.format, 'xml');
  assert.deepEqual(parsed.groups.map((group) => group.name), ['Road Trip']);
  assert.equal(parsed.groups[0].tracks[0].title, 'Song & More');
  assert.equal(parsed.groups[0].tracks[0].isrc, 'USAAA0000001');
  assert.deepEqual(parsed.loose.map((track) => track.title), ['Only In Library']);
  assert.match(parsed.warnings.join(' '), /non-song/);
});
