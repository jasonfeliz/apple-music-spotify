import { useEffect, useMemo, useState } from 'react';
import { api } from './api.js';
import { musicInstance } from './musickit.js';

function reasonText(code) {
  if (code === 'denied') return 'Spotify login was cancelled.';
  if (code === 'state') return 'Spotify login could not be verified. Try connecting again.';
  if (code === 'missing_config') return 'SPOTIFY_CLIENT_ID is missing in .env.';
  return 'Spotify login failed. Try connecting again.';
}

function formatWhen(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

export default function App() {
  const [setup, setSetup] = useState(null);
  const [status, setStatus] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [banner, setBanner] = useState('');
  const [playlists, setPlaylists] = useState([]);
  const [filter, setFilter] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [detail, setDetail] = useState(null);
  const [tracks, setTracks] = useState([]);
  const [trackPage, setTrackPage] = useState(null);
  const [detailError, setDetailError] = useState('');
  const [newName, setNewName] = useState('');
  const [isPublic, setIsPublic] = useState(false);
  const [rename, setRename] = useState('');
  const [busy, setBusy] = useState('');
  const [copyPlaylists, setCopyPlaylists] = useState(true);
  const [copyLooseSongs, setCopyLooseSongs] = useState(true);
  const [libraryName, setLibraryName] = useState('Apple Music Library');
  const [transfer, setTransfer] = useState(null);
  const [unmatched, setUnmatched] = useState([]);
  const [preview, setPreview] = useState(null);
  const [useFilePlaylists, setUseFilePlaylists] = useState(true);
  const [destinationMode, setDestinationMode] = useState('new');
  const [destinationName, setDestinationName] = useState('');
  const [destinationId, setDestinationId] = useState('');
  const [sectionError, setSectionError] = useState('');

  const spotifyConnected = Boolean(status?.spotify?.connected);
  const appleConnected = Boolean(status?.apple?.connected);

  async function refreshStatus() {
    const next = await api('/api/status');
    setStatus(next);
    return next;
  }

  async function reloadPlaylists(nextStatus = status) {
    if (!nextStatus?.spotify?.connected) {
      setPlaylists([]);
      return [];
    }
    const lists = await api('/api/spotify/playlists');
    setPlaylists(lists.items);
    return lists.items;
  }

  useEffect(() => {
    let gone = false;
    (async () => {
      try {
        const [setupData, statusData, unmatchedData, transferData] = await Promise.all([
          api('/api/setup'),
          api('/api/status'),
          api('/api/unmatched'),
          api('/api/transfer'),
        ]);
        if (gone) return;
        setSetup(setupData);
        setStatus(statusData);
        setUnmatched(unmatchedData.items);
        setTransfer(transferData);
        setLibraryName(setupData.libraryPlaylistName);
        if (statusData.spotify?.connected) {
          const lists = await api('/api/spotify/playlists');
          if (!gone) setPlaylists(lists.items);
        }
        const params = new URLSearchParams(window.location.search);
        if (params.get('spotify') === 'connected') setBanner('Spotify connected.');
        if (params.get('spotify') === 'error') setBanner(reasonText(params.get('reason')));
        if (params.get('spotify')) window.history.replaceState({}, '', window.location.pathname);
      } catch (err) {
        if (!gone) setLoadError(err.message);
      }
    })();
    return () => { gone = true; };
  }, []);

  useEffect(() => {
    if (!transfer?.running) return undefined;
    const timer = setInterval(async () => {
      try {
        const next = await api('/api/transfer');
        setTransfer(next);
        if (!next.running) {
          const rows = await api('/api/unmatched');
          setUnmatched(rows.items);
          const latest = await refreshStatus();
          await reloadPlaylists(latest);
        }
      } catch (err) {
        setSectionError(err.message);
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [transfer?.running]);

  useEffect(() => {
    if (!setup?.apple?.ready || appleConnected) return undefined;
    let gone = false;
    (async () => {
      try {
        const config = await api('/api/apple/config');
        const music = await musicInstance(config.developerToken, config.appName);
        if (gone || !music.isAuthorized || !music.musicUserToken) return;
        await api('/api/apple/session', {
          method: 'POST',
          body: JSON.stringify({ musicUserToken: music.musicUserToken }),
        });
        if (!gone) await refreshStatus();
      } catch {
        // The setup box already lists missing Apple values. A failed restore can wait for Connect.
      }
    })();
    return () => { gone = true; };
  }, [setup?.apple?.ready, appleConnected]);

  const visiblePlaylists = useMemo(() => {
    const query = filter.trim().toLowerCase();
    if (!query) return playlists;
    return playlists.filter((playlist) => playlist.name.toLowerCase().includes(query));
  }, [playlists, filter]);

  async function connectApple() {
    setSectionError('');
    setBusy('apple');
    try {
      const config = await api('/api/apple/config');
      const music = await musicInstance(config.developerToken, config.appName);
      const result = await music.authorize();
      const musicUserToken = typeof result === 'string' ? result : music.musicUserToken;
      if (!musicUserToken) throw new Error('Apple Music did not return a user token.');
      await api('/api/apple/session', {
        method: 'POST',
        body: JSON.stringify({ musicUserToken }),
      });
      await refreshStatus();
      setBanner('Apple Music connected.');
    } catch (err) {
      setSectionError(err.message);
    } finally {
      setBusy('');
    }
  }

  async function disconnectApple() {
    setSectionError('');
    try {
      if (window.MusicKit?.getInstance) {
        const music = window.MusicKit.getInstance();
        if (music?.unauthorize) await music.unauthorize();
      }
    } catch {
      // The server session is the one the transfer uses.
    }
    await api('/api/apple/session', { method: 'DELETE' });
    await refreshStatus();
  }

  async function disconnectSpotify() {
    await api('/api/spotify/disconnect', { method: 'POST' });
    setPlaylists([]);
    setDetail(null);
    setTracks([]);
    setSelectedId('');
    await refreshStatus();
  }

  async function openPlaylist(id) {
    setSelectedId(id);
    setDetailError('');
    setTracks([]);
    setTrackPage(null);
    try {
      const [nextDetail, page] = await Promise.all([
        api(`/api/spotify/playlists/${encodeURIComponent(id)}`),
        api(`/api/spotify/playlists/${encodeURIComponent(id)}/tracks?offset=0&limit=50`),
      ]);
      setDetail(nextDetail);
      setRename(nextDetail.name);
      setTracks(page.items);
      setTrackPage(page);
    } catch (err) {
      setDetailError(err.message);
    }
  }

  async function loadMore() {
    if (!detail || trackPage?.nextOffset == null) return;
    const page = await api(`/api/spotify/playlists/${encodeURIComponent(detail.id)}/tracks?offset=${trackPage.nextOffset}&limit=50`);
    setTracks((current) => [...current, ...page.items]);
    setTrackPage(page);
  }

  async function createPlaylist(event) {
    event.preventDefault();
    setDetailError('');
    setBusy('create');
    try {
      const created = await api('/api/spotify/playlists', {
        method: 'POST',
        body: JSON.stringify({ name: newName, isPublic }),
      });
      setNewName('');
      setIsPublic(false);
      await reloadPlaylists(status);
      await openPlaylist(created.id);
    } catch (err) {
      setDetailError(err.message);
    } finally {
      setBusy('');
    }
  }

  async function saveRename(event) {
    event.preventDefault();
    if (!detail) return;
    setDetailError('');
    setBusy('rename');
    try {
      const updated = await api(`/api/spotify/playlists/${encodeURIComponent(detail.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ name: rename }),
      });
      setDetail(updated);
      await reloadPlaylists(status);
    } catch (err) {
      setDetailError(err.message);
    } finally {
      setBusy('');
    }
  }

  async function deletePlaylist() {
    if (!detail) return;
    const verb = detail.isOwner ? 'Delete' : 'Unfollow';
    const ok = window.confirm(`${verb} “${detail.name}”? Spotify removes a playlist you own when you unfollow it.`);
    if (!ok) return;
    setDetailError('');
    try {
      await api(`/api/spotify/playlists/${encodeURIComponent(detail.id)}`, { method: 'DELETE' });
      setDetail(null);
      setTracks([]);
      setSelectedId('');
      await reloadPlaylists(status);
    } catch (err) {
      setDetailError(err.message);
    }
  }

  async function startApple(event) {
    event.preventDefault();
    setSectionError('');
    try {
      const next = await api('/api/transfer/apple', {
        method: 'POST',
        body: JSON.stringify({
          copyPlaylists,
          copyLooseSongs,
          libraryPlaylistName: libraryName,
        }),
      });
      setTransfer(next);
    } catch (err) {
      setSectionError(err.message);
    }
  }

  async function onFile(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setSectionError('');
    setPreview(null);
    setBusy('file');
    try {
      const bytes = await file.arrayBuffer();
      const next = await api('/api/import/preview', {
        method: 'POST',
        body: bytes,
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-Filename': encodeURIComponent(file.name),
        },
      });
      setPreview(next);
      setUseFilePlaylists(next.groups.length > 0);
      setDestinationName(next.suggestedName);
      setDestinationMode('new');
      setDestinationId('');
    } catch (err) {
      setSectionError(err.message);
    } finally {
      setBusy('');
    }
  }

  async function startFile(event) {
    event.preventDefault();
    if (!preview) return;
    setSectionError('');
    try {
      const next = await api('/api/transfer/file', {
        method: 'POST',
        body: JSON.stringify({
          importId: preview.importId,
          useFilePlaylists,
          destinationPlaylistId: destinationMode === 'existing' ? destinationId : '',
          destinationPlaylistName: destinationName,
        }),
      });
      setTransfer(next);
    } catch (err) {
      setSectionError(err.message);
    }
  }

  async function cancelTransfer() {
    const next = await api('/api/transfer/cancel', { method: 'POST' });
    setTransfer(next);
  }

  async function clearUnmatched() {
    const next = await api('/api/unmatched', { method: 'DELETE' });
    setUnmatched(next.items);
  }

  const owned = playlists.filter((playlist) => playlist.isOwner);
  const needsDestination = Boolean(preview && (!useFilePlaylists || preview.looseCount > 0 || preview.groups.length === 0));

  return (
    <main>
      <header>
        <h1>Apple Music to Spotify</h1>
        <p className="muted">
          Copy playlists into Spotify on this Mac. Connect both accounts, or skip the Apple developer setup and import a file.
        </p>
      </header>
      {loadError && <p className="error" role="alert">{loadError}</p>}
      {banner && <p className="banner" role="status">{banner}</p>}

      {setup && (!setup.spotify.ready || !setup.apple.ready || setup.problems.length > 0) && (
        <section>
          <h2>Setup</h2>
          {setup.problems.map((problem) => <p key={problem} className="error" role="alert">{problem}</p>)}
          {!setup.spotify.ready && (
            <div className="callout">
              <strong>Spotify is not ready.</strong>
              <p>
                Paste the missing value into <code>{setup.configFile}</code> (or the same key in <code>{setup.alternateFile}</code>), save, and reload this page.
              </p>
              <ul className="missing">
                {setup.spotify.missing.map((item) => (
                  <li key={item.key}><code>{item.key}</code> — {item.hint}</li>
                ))}
              </ul>
              <p>Redirect URI to register, exactly:</p>
              <p><code>{setup.redirectUri}</code></p>
            </div>
          )}
          {setup.spotify.ready && (
            <p className="muted">
              Spotify credentials found. {setup.spotify.secretSet ? 'A client secret is set.' : 'No client secret is set, so login uses PKCE.'}
            </p>
          )}
          {!setup.apple.ready && (
            <div className="callout">
              <strong>Apple Music API values are missing. File import does not need them.</strong>
              <p>
                To connect Apple Music directly, paste these into <code>{setup.configFile}</code> (or <code>{setup.alternateFile}</code>), save, and reload.
              </p>
              <ul className="missing">
                {setup.apple.missing.map((item) => (
                  <li key={item.key}><code>{item.key}</code> — {item.hint}</li>
                ))}
              </ul>
            </div>
          )}
          {setup.apple.ready && <p className="muted">Apple Music credentials found.</p>}
        </section>
      )}

      <section>
        <h2>Accounts</h2>
        {sectionError && <p className="error" role="alert">{sectionError}</p>}
        <div className="accounts">
          <div className="account">
            <h3>Spotify</h3>
            {spotifyConnected ? (
              <>
                <p>Connected as {status.spotify.displayName}.</p>
                <button type="button" className="secondary" onClick={disconnectSpotify}>Disconnect</button>
              </>
            ) : (
              <>
                <p>{status?.spotify?.error || 'Not connected.'}</p>
                {setup?.loginUrl ? (
                  <a className="button" href={setup.loginUrl}>Connect Spotify</a>
                ) : (
                  <button type="button" disabled>Connect Spotify</button>
                )}
              </>
            )}
          </div>
          <div className="account">
            <h3>Apple Music</h3>
            {appleConnected ? (
              <>
                <p>Connected{status.apple.storefront ? ` · storefront ${status.apple.storefront}` : ''}.</p>
                <button type="button" className="secondary" onClick={disconnectApple}>Disconnect</button>
              </>
            ) : (
              <>
                <p>{status?.apple?.error || 'Not connected. Optional if you import a file.'}</p>
                <button type="button" onClick={connectApple} disabled={!setup?.apple?.ready || busy === 'apple'}>
                  {busy === 'apple' ? 'Waiting for Apple…' : 'Connect Apple Music'}
                </button>
              </>
            )}
          </div>
        </div>
      </section>

      <section>
        <h2>Spotify playlists</h2>
        {!spotifyConnected && <p>Connect Spotify to see, create, rename, or delete playlists.</p>}
        {spotifyConnected && (
          <>
            <form className="row" onSubmit={createPlaylist}>
              <input className="grow" type="text" value={newName} maxLength={100} placeholder="New playlist name" aria-label="New playlist name" onChange={(event) => setNewName(event.target.value)} required />
              <label><input type="checkbox" checked={isPublic} onChange={(event) => setIsPublic(event.target.checked)} /> Public</label>
              <button type="submit" disabled={busy === 'create'}>Create playlist</button>
            </form>
            <p className="muted">New playlists stay private unless you check Public. Transfers also create private playlists.</p>
            <div className="row">
              <input className="grow" type="search" value={filter} placeholder="Filter playlists" aria-label="Filter playlists" onChange={(event) => setFilter(event.target.value)} />
              <button type="button" className="secondary" onClick={() => reloadPlaylists(status)}>Refresh</button>
            </div>
            <div className="playlist-layout">
              <div className="playlist-list">
                {visiblePlaylists.length === 0 && <p className="muted" style={{ padding: 12 }}>No playlists.</p>}
                {visiblePlaylists.map((playlist) => (
                  <button type="button" key={playlist.id} aria-current={playlist.id === selectedId} onClick={() => openPlaylist(playlist.id)}>
                    <strong>{playlist.name}</strong>
                    <span className="muted"> · {playlist.trackCount} · {playlist.isOwner ? (playlist.public ? 'Public' : 'Private') : playlist.ownerName}</span>
                  </button>
                ))}
              </div>
              <div className="detail">
                {!detail && <p className="muted">Open a playlist to see its songs.</p>}
                {detailError && <p className="error" role="alert">{detailError}</p>}
                {detail && (
                  <>
                    <form className="row" onSubmit={saveRename}>
                      <input className="grow" type="text" value={rename} maxLength={100} aria-label="Playlist name" onChange={(event) => setRename(event.target.value)} disabled={!detail.isOwner} />
                      <button type="submit" className="secondary" disabled={!detail.isOwner || busy === 'rename'}>Rename</button>
                      <button type="button" className="danger" onClick={deletePlaylist}>{detail.isOwner ? 'Delete' : 'Unfollow'}</button>
                    </form>
                    <p className="muted">{detail.ownerName} · {trackPage?.total ?? detail.trackCount} songs</p>
                    <table>
                      <thead>
                        <tr><th>Title</th><th>Artist</th><th>Album</th></tr>
                      </thead>
                      <tbody>
                        {tracks.map((track) => (
                          <tr key={track.uri}>
                            <td>{track.name}</td>
                            <td>{track.artists}</td>
                            <td>{track.album}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {trackPage?.nextOffset != null && (
                      <p><button type="button" className="secondary" onClick={loadMore}>Load more</button></p>
                    )}
                  </>
                )}
              </div>
            </div>
          </>
        )}
      </section>

      <section>
        <h2>Transfer from Apple Music</h2>
        <p>Each Apple Music playlist is copied into a Spotify playlist with the same name. Songs that are not in a named playlist go into one Spotify playlist.</p>
        <form className="stack" onSubmit={startApple}>
          <label><input type="checkbox" checked={copyPlaylists} onChange={(event) => setCopyPlaylists(event.target.checked)} /> Copy each named playlist</label>
          <label><input type="checkbox" checked={copyLooseSongs} onChange={(event) => setCopyLooseSongs(event.target.checked)} /> Copy songs that are not in a named playlist into</label>
          <input type="text" value={libraryName} maxLength={100} aria-label="Playlist name for songs that are not in a playlist" onChange={(event) => setLibraryName(event.target.value)} />
          <div className="row">
            <button type="submit" disabled={!spotifyConnected || !appleConnected || transfer?.running || (!copyPlaylists && !copyLooseSongs)}>
              Transfer from Apple Music
            </button>
            {transfer?.running && <button type="button" className="secondary" onClick={cancelTransfer}>Cancel</button>}
          </div>
        </form>
        <TransferStatus transfer={transfer} />
      </section>

      <section>
        <h2>Add from a file</h2>
        <p>
          You do not need an Apple developer account for this. In the Music app, select a playlist, then choose File → Library → Export Playlist. Save it as XML, or as a text file. A CSV with a header row also works.
        </p>
        <p className="muted">Columns the app looks for: Name or Title, Artist, Album, ISRC, Playlist, and a Spotify track link if you have one. See <code>examples/playlist.csv</code>.</p>
        <label className="button secondary">
          {busy === 'file' ? 'Reading file…' : 'Choose a file'}
          <input type="file" accept=".csv,.tsv,.txt,.xml,text/csv,text/tab-separated-values,text/plain,application/xml" onChange={onFile} hidden />
        </label>
        {preview && (
          <form className="stack" onSubmit={startFile} style={{ marginTop: 16 }}>
            <p>
              <strong>{preview.filename}</strong> · {preview.songCount} songs
              {preview.format === 'xml' ? ' · Music playlist XML' : preview.format === 'tsv' ? ' · tab-separated text' : ' · CSV'}
              {preview.encoding !== 'utf-8' ? ` · read as ${preview.encoding}` : ''}
            </p>
            {preview.columns.length > 0 && <p className="muted">Columns: {preview.columns.join(', ')}</p>}
            {preview.groups.length > 0 && (
              <p>Playlists in the file: {preview.groups.map((group) => `${group.name} (${group.count})`).join(', ')}</p>
            )}
            {preview.warnings.map((warning) => <p key={warning} className="muted">{warning}</p>)}
            <table>
              <thead><tr><th>Title</th><th>Artist</th><th>Album</th><th>Playlist</th></tr></thead>
              <tbody>
                {preview.sample.map((row) => (
                  <tr key={`${row.playlist}-${row.title}-${row.artist}`}>
                    <td>{row.title}</td>
                    <td>{row.artist || '—'}</td>
                    <td>{row.album || '—'}</td>
                    <td>{row.playlist || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {preview.groups.length > 0 && (
              <label>
                <input type="checkbox" checked={useFilePlaylists} onChange={(event) => setUseFilePlaylists(event.target.checked)} />
                Create a Spotify playlist for each playlist name in the file
              </label>
            )}
            {needsDestination && (
              <>
                <label>
                  {useFilePlaylists && preview.groups.length > 0 ? 'Songs without a playlist name go to' : 'Add these songs to'}
                  <select value={destinationMode} onChange={(event) => setDestinationMode(event.target.value)} aria-label="Where songs without a playlist name go">
                    <option value="new">a new playlist</option>
                    <option value="existing">a playlist you already have</option>
                  </select>
                </label>
                {destinationMode === 'new' ? (
                  <input type="text" value={destinationName} maxLength={100} aria-label="New playlist name for the import" onChange={(event) => setDestinationName(event.target.value)} required />
                ) : (
                  <select value={destinationId} onChange={(event) => setDestinationId(event.target.value)} aria-label="Existing Spotify playlist" required>
                    <option value="">Choose a playlist</option>
                    {owned.map((playlist) => <option key={playlist.id} value={playlist.id}>{playlist.name}</option>)}
                  </select>
                )}
              </>
            )}
            <button type="submit" disabled={!spotifyConnected || transfer?.running}>Add to Spotify</button>
            {!spotifyConnected && <p className="muted">Connect Spotify to add these songs.</p>}
          </form>
        )}
      </section>

      <section>
        <h2>Could not add</h2>
        <p className="muted">Songs that could not be matched or added stay in this list on this Mac.</p>
        <div className="row">
          <button type="button" className="secondary" onClick={clearUnmatched} disabled={unmatched.length === 0}>Clear list</button>
          <span className="muted">{unmatched.length} saved</span>
        </div>
        {unmatched.length === 0 ? <p>No songs waiting.</p> : (
          <table>
            <thead>
              <tr><th>Title</th><th>Artist</th><th>Album</th><th>Playlist</th><th>Reason</th><th>When</th></tr>
            </thead>
            <tbody>
              {unmatched.map((row) => (
                <tr key={row.id}>
                  <td>{row.title || '—'}</td>
                  <td>{row.artist || '—'}</td>
                  <td>{row.album || '—'}</td>
                  <td>{row.playlist || '—'}</td>
                  <td>{row.reason}</td>
                  <td>{formatWhen(row.at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <footer>
        <p>Runs only on this computer. Spotify and Apple Music are trademarks of their owners. This project is not affiliated with them. MIT license.</p>
      </footer>
    </main>
  );
}

function TransferStatus({ transfer }) {
  if (!transfer || (!transfer.running && !transfer.startedAt)) return null;
  return (
    <div className="stack" style={{ marginTop: 16 }}>
      <p role="status">
        {transfer.phaseLabel || transfer.phase}
        {transfer.running ? '' : transfer.error ? '' : ' · done'}
      </p>
      {transfer.error && <p className="error" role="alert">{transfer.error}</p>}
      {transfer.tracksTotal > 0 && (
        <progress max={transfer.tracksTotal} value={Math.min(transfer.tracksDone, transfer.tracksTotal)} />
      )}
      <p className="muted">
        Added {transfer.added} · already there {transfer.skipped} · could not add {transfer.unmatched}
        {transfer.playlistsTotal > 0 ? ` · playlists ${transfer.playlistsDone}/${transfer.playlistsTotal}` : ''}
      </p>
      {transfer.log?.length > 0 && (
        <ol className="log">
          {transfer.log.map((line, index) => <li key={`${index}-${line}`}>{line}</li>)}
        </ol>
      )}
    </div>
  );
}
