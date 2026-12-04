import assert from 'node:assert/strict';
import test from 'node:test';
import {
  acceptIsrc,
  normalizeIsrc,
  normalizeSpotifyUri,
  pickSpotifyTrack,
  planMatch,
} from './match.js';

test('planMatch prefers a Spotify link, then ISRC, then title and artist', () => {
  assert.deepEqual(planMatch({ spotifyUri: 'https://open.spotify.com/track/abc123DEF' }), {
    type: 'uri',
    uri: 'spotify:track:abc123DEF',
  });
  assert.equal(planMatch({ title: '' }).reason, 'Missing title');
  assert.equal(planMatch({ title: 'Song' }).reason, 'Missing artist');
  assert.equal(planMatch({ title: 'Song', isrc: 'us-aaa-00-00001' }).type, 'isrc');
  assert.equal(planMatch({ title: 'Song', artist: 'Person' }).type, 'text');
});

test('normalize helpers reject junk and keep real ids', () => {
  assert.equal(normalizeIsrc('US-AAA-00-00001'), 'USAAA0000001');
  assert.equal(normalizeIsrc('not-an-isrc'), '');
  assert.equal(normalizeSpotifyUri('spotify:track:abc'), 'spotify:track:abc');
  assert.equal(normalizeSpotifyUri('nope'), '');
});

test('title and artist must agree before a text search is accepted', () => {
  const wanted = { title: 'Purple Rain (2015 Remaster)', artist: 'Prince' };
  const hit = pickSpotifyTrack(wanted, [
    { uri: 'spotify:track:no', name: 'Purple Rain', artists: 'Someone Else' },
    { uri: 'spotify:track:yes', name: 'Purple Rain', artists: 'Prince' },
  ]);
  assert.equal(hit.uri, 'spotify:track:yes');
  assert.equal(pickSpotifyTrack(
    { title: 'Yellow', artist: 'Coldplay' },
    [{ uri: 'spotify:track:no', name: 'Yellow Ledbetter', artists: 'Coldplay' }],
  ), null);
  const feat = pickSpotifyTrack(
    { title: 'Hello', artist: 'Adele' },
    [{ uri: 'spotify:track:yes', name: 'Hello', artists: 'Adele feat. Someone' }],
  );
  assert.equal(feat.uri, 'spotify:track:yes');
});

test('a single ISRC hit is kept when the title or artist still agrees', () => {
  const accepted = acceptIsrc(
    { title: 'Purple Rain (Remastered)', artist: 'Prince', isrc: 'USAAA0000001' },
    [{ uri: 'spotify:track:yes', name: 'Purple Rain', artists: 'Prince' }],
  );
  assert.equal(accepted, 'spotify:track:yes');
  const rejected = acceptIsrc(
    { title: 'Hello', artist: 'Adele' },
    [{ uri: 'spotify:track:no', name: 'Goodbye', artists: 'Someone Else' }],
  );
  assert.equal(rejected, '');
});
