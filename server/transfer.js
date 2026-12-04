import {
  listAppleLibrarySongs,
  listApplePlaylistTracks,
  listApplePlaylists,
  hasAppleUser,
} from './apple.js';
import { recallImport } from './importFile.js';
import {
  acceptIsrc,
  isrcSearchQuery,
  normalizeName,
  pickSpotifyTrack,
  planMatch,
  textSearchQuery,
} from './match.js';
import {
  addTrackUris,
  allTrackUris,
  createPlaylist,
  getPlaylist,
  listPlaylists,
  searchTracks,
  spotifyAccount,
} from './spotify.js';
import { readJson, writeJson } from './store.js';
import { mergeUnmatched, unmatchedId } from './unmatched.js';

const LAST = 'last-transfer.json';

function blankJob() {
  return {
    running: false,
    cancelRequested: false,
    phase: 'idle',
    phaseLabel: '',
    currentPlaylist: '',
    playlistsDone: 0,
    playlistsTotal: 0,
    tracksDone: 0,
    tracksTotal: 0,
    added: 0,
    skipped: 0,
    unmatched: 0,
    startedAt: null,
    finishedAt: null,
    error: '',
    log: [],
  };
}

let job = blankJob();
let buffer = [];

function publicJob(source = job) {
  return {
    running: Boolean(source.running),
    phase: source.phase || 'idle',
    phaseLabel: source.phaseLabel || '',
    currentPlaylist: source.currentPlaylist || '',
    playlistsDone: source.playlistsDone || 0,
    playlistsTotal: source.playlistsTotal || 0,
    tracksDone: source.tracksDone || 0,
    tracksTotal: source.tracksTotal || 0,
    added: source.added || 0,
    skipped: source.skipped || 0,
    unmatched: source.unmatched || 0,
    startedAt: source.startedAt || null,
    finishedAt: source.finishedAt || null,
    error: source.error || '',
    log: Array.isArray(source.log) ? source.log.slice(-80) : [],
  };
}

export function currentJob() {
  if (job.running || job.startedAt) return publicJob();
  return publicJob(readJson(LAST, blankJob()));
}

export function cancelJob() {
  if (job.running) job.cancelRequested = true;
  return publicJob();
}

function log(line) {
  job.log.push(String(line));
  if (job.log.length > 80) job.log.shift();
}

function checkCancel() {
  if (!job.cancelRequested) return;
  const err = new Error('Cancelled');
  err.name = 'Cancelled';
  throw err;
}

function bad(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function queueUnmatched({ track, reason, playlist, source }) {
  buffer.push({
    id: unmatchedId({ source, playlist, track, reason }),
    title: track.title || '',
    artist: track.artist || '',
    album: track.album || '',
    reason,
    playlist,
    source,
    at: new Date().toISOString(),
  });
  if (buffer.length >= 25) flushUnmatched();
}

function flushUnmatched() {
  if (!buffer.length) return;
  const batch = buffer;
  buffer = [];
  mergeUnmatched(batch);
}

function resetJob() {
  buffer = [];
  job = {
    ...blankJob(),
    running: true,
    phase: 'starting',
    phaseLabel: 'Starting',
    startedAt: new Date().toISOString(),
  };
}

function finish(phase, error) {
  flushUnmatched();
  job.running = false;
  job.phase = phase;
  job.finishedAt = new Date().toISOString();
  job.error = error || '';
  job.currentPlaylist = '';
  if (phase === 'cancelled') log('Cancelled.');
  else if (phase === 'error') log(error || 'Transfer failed.');
  else log(`Finished. Added ${job.added}, already there ${job.skipped}, could not add ${job.unmatched}.`);
  const snapshot = publicJob();
  writeJson(LAST, snapshot);
}

async function requireSpotify() {
  const account = await spotifyAccount();
  if (!account.connected) throw bad(account.error || 'Connect Spotify first.');
  return account;
}

async function resolveTrack(track, cache) {
  const plan = planMatch(track);
  if (plan.type === 'reject') return plan;
  if (plan.type === 'uri') return { uri: plan.uri };
  if (plan.type === 'isrc') {
    const key = `isrc:${plan.isrc}`;
    if (!cache.has(key)) {
      const hits = await searchTracks(isrcSearchQuery(plan.isrc));
      cache.set(key, acceptIsrc(plan, hits));
    }
    const uri = cache.get(key);
    if (uri) return { uri };
    if (!plan.artist) return { reason: 'Missing artist' };
  }
  const textKey = `text:${normalizeName(plan.title)}|${normalizeName(plan.artist)}`;
  if (!cache.has(textKey)) {
    const hits = await searchTracks(textSearchQuery(plan.title, plan.artist));
    cache.set(textKey, pickSpotifyTrack(plan, hits)?.uri || '');
  }
  const uri = cache.get(textKey);
  if (!uri) return { reason: 'No confident Spotify match' };
  return { uri };
}

async function destinationFor(group, owned) {
  if (group.playlistId) return { id: group.playlistId, name: group.name };
  const exact = owned.find((playlist) => playlist.isOwner && playlist.name === group.name);
  const folded = owned.find((playlist) => playlist.isOwner && playlist.name.toLowerCase() === group.name.toLowerCase());
  if (exact || folded) return exact || folded;
  const created = await createPlaylist({
    name: group.name,
    isPublic: false,
    description: group.description || '',
  });
  owned.push({ ...created, isOwner: true });
  return created;
}

async function flushAdds(playlistId, playlistName, source, pending, counts) {
  if (!pending.length) return;
  const batch = pending.splice(0, pending.length);
  try {
    await addTrackUris(playlistId, batch.map((item) => item.uri));
    counts.added += batch.length;
    job.added += batch.length;
  } catch {
    for (const item of batch) {
      checkCancel();
      try {
        await addTrackUris(playlistId, [item.uri]);
        counts.added += 1;
        job.added += 1;
      } catch (err) {
        counts.unmatched += 1;
        job.unmatched += 1;
        queueUnmatched({
          track: item.track,
          reason: `Spotify could not add this track: ${String(err.message || 'rejected').slice(0, 180)}`,
          playlist: playlistName,
          source,
        });
      }
    }
  }
}

async function runGroups(groups) {
  const kept = groups.filter((group) => !(group.skipIfEmpty && group.tracks.length === 0));
  for (const group of groups) {
    if (group.skipIfEmpty && group.tracks.length === 0) {
      log(`No songs were outside a named playlist, so “${group.name}” was not created.`);
    }
  }
  job.playlistsTotal = kept.length;
  job.tracksTotal = kept.reduce((sum, group) => sum + group.tracks.length, 0);
  if (!kept.length) {
    log('Nothing to add.');
    return;
  }
  const owned = await listPlaylists();
  const cache = new Map();
  for (const group of kept) {
    checkCancel();
    job.phase = 'playlist';
    job.currentPlaylist = group.name;
    job.phaseLabel = `Adding to “${group.name}”`;
    const destination = await destinationFor(group, owned);
    const existing = await allTrackUris(destination.id);
    const pending = [];
    const counts = { added: 0, skipped: 0, unmatched: 0 };
    for (const track of group.tracks) {
      checkCancel();
      job.tracksDone += 1;
      job.phaseLabel = `“${group.name}” · ${job.tracksDone} of ${job.tracksTotal}`;
      let resolved;
      try {
        resolved = await resolveTrack(track, cache);
      } catch (err) {
        resolved = { reason: `Spotify search failed: ${String(err.message || 'request failed').slice(0, 180)}` };
      }
      if (!resolved.uri) {
        counts.unmatched += 1;
        job.unmatched += 1;
        queueUnmatched({
          track,
          reason: resolved.reason || 'No confident Spotify match',
          playlist: group.name,
          source: group.source,
        });
        continue;
      }
      if (existing.has(resolved.uri)) {
        counts.skipped += 1;
        job.skipped += 1;
        continue;
      }
      existing.add(resolved.uri);
      pending.push({ uri: resolved.uri, track });
      if (pending.length >= 100) {
        await flushAdds(destination.id, group.name, group.source, pending, counts);
      }
    }
    await flushAdds(destination.id, group.name, group.source, pending, counts);
    job.playlistsDone += 1;
    log(`${group.name}: added ${counts.added}, already there ${counts.skipped}, could not add ${counts.unmatched}.`);
  }
}

async function guard(work) {
  try {
    await work();
    finish(job.cancelRequested ? 'cancelled' : 'done', '');
  } catch (err) {
    if (err?.name === 'Cancelled') finish('cancelled', '');
    else finish('error', err.message || 'Transfer failed.');
  }
}

export async function startAppleTransfer(body = {}) {
  if (job.running) throw bad('A transfer is already running.', 409);
  await requireSpotify();
  if (!hasAppleUser()) throw bad('Connect Apple Music first, or import a file instead.');
  const copyPlaylists = body.copyPlaylists !== false;
  const copyLooseSongs = body.copyLooseSongs !== false;
  const libraryPlaylistName = String(body.libraryPlaylistName || 'Apple Music Library').trim().slice(0, 100) || 'Apple Music Library';
  if (!copyPlaylists && !copyLooseSongs) throw bad('Choose playlists, songs that are not in a playlist, or both.');
  resetJob();
  guard(async () => {
    const groups = [];
    const seen = new Set();
    job.phase = 'scanning';
    job.phaseLabel = 'Reading Apple Music playlists';
    const playlists = await listApplePlaylists((count) => {
      job.phaseLabel = `Reading Apple Music playlists (${count})`;
    });
    for (const playlist of playlists) {
      checkCancel();
      job.currentPlaylist = playlist.name;
      job.phaseLabel = `Reading “${playlist.name}”`;
      let tracks = [];
      try {
        tracks = await listApplePlaylistTracks(playlist.id, (count) => {
          job.phaseLabel = `Reading “${playlist.name}” (${count} songs)`;
        });
      } catch (err) {
        log(`Could not read “${playlist.name}”: ${err.message}`);
        continue;
      }
      for (const track of tracks) {
        if (track.sourceId) seen.add(track.sourceId);
        if (track.catalogId) seen.add(`catalog:${track.catalogId}`);
      }
      if (copyPlaylists) {
        groups.push({
          name: playlist.name.slice(0, 100),
          tracks,
          description: 'Copied from Apple Music',
          source: 'Apple Music',
        });
      }
    }
    if (copyLooseSongs) {
      checkCancel();
      job.phaseLabel = 'Reading Apple Music library songs';
      const songs = await listAppleLibrarySongs((count) => {
        job.phaseLabel = `Reading Apple Music library songs (${count})`;
      });
      const loose = songs.filter((song) => {
        if (song.sourceId && seen.has(song.sourceId)) return false;
        if (song.catalogId && seen.has(`catalog:${song.catalogId}`)) return false;
        return true;
      });
      groups.push({
        name: libraryPlaylistName,
        tracks: loose,
        description: 'Apple Music songs that were not in a named playlist',
        source: 'Apple Music',
        skipIfEmpty: true,
      });
    }
    await runGroups(groups);
  });
  return publicJob();
}

export async function startFileTransfer(body = {}) {
  if (job.running) throw bad('A transfer is already running.', 409);
  await requireSpotify();
  const item = recallImport(body.importId);
  if (!item) throw bad('That import expired. Choose the file again.');
  const useFilePlaylists = body.useFilePlaylists !== false && item.groups.length > 0;
  const looseTracks = useFilePlaylists
    ? item.loose
    : [...item.groups.flatMap((group) => group.tracks), ...item.loose];
  const destinationName = String(body.destinationPlaylistName || item.suggestedName || 'Imported music').trim().slice(0, 100);
  let destination = null;
  if (looseTracks.length) {
    if (body.destinationPlaylistId) {
      destination = await getPlaylist(String(body.destinationPlaylistId));
      if (!destination.isOwner) throw bad('Choose a Spotify playlist you own, or create a new one.');
    } else if (!destinationName) {
      throw bad('Name the Spotify playlist that should receive these songs.');
    }
  }
  const groups = [];
  if (useFilePlaylists) {
    for (const group of item.groups) {
      groups.push({
        name: group.name,
        tracks: group.tracks,
        description: 'Imported from a file',
        source: 'File',
      });
    }
  }
  if (looseTracks.length) {
    groups.push({
      name: destination?.name || destinationName,
      playlistId: destination?.id,
      tracks: looseTracks,
      description: 'Imported from a file',
      source: 'File',
    });
  }
  if (!groups.length) throw bad('That file has no songs to add.');
  resetJob();
  guard(() => runGroups(groups));
  return publicJob();
}
