# Apple Music to Spotify

A small local web app that copies playlists into your own Spotify account.

It can read your Apple Music library through the Apple Music API, or a file exported from the Music app if you do not have an Apple developer account. After Spotify is connected it is also a small playlist manager: open a playlist, see its songs, and create, rename, or delete a playlist.

The app binds to `127.0.0.1` only. Login tokens stay in a gitignored `data/` folder and are not written to the log.

Spotify and Apple Music are trademarks of their owners. This project is not affiliated with them.

## Run

Install [Node.js](https://nodejs.org/) 20 or newer, then:

```bash
cd ~/projects/apple-music-spotify
npm install
npm run dev
```

Open http://127.0.0.1:5173

`npm run dev` starts the API on http://127.0.0.1:8787 and the UI on http://127.0.0.1:5173. One command starts both. `npm run check` runs the tests.

You can use the playlist manager and file import without an Apple developer account. Copying the live Apple Music library needs the Apple values below.

## Spotify credentials

1. Open the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard) and create an app.
2. Copy the Client ID into `.env` in this folder (copy `.env.example` to `.env`):

   ```bash
   cp .env.example .env
   ```

   ```
   SPOTIFY_CLIENT_ID=your client id
   ```

   The same keys can go in `config.local.json` instead. Both files are gitignored. A value already set in the environment overrides the files.
3. In the app settings, add this Redirect URI exactly:

   ```
   http://127.0.0.1:8787/api/spotify/callback
   ```

4. If the app is in development mode, add the Spotify account you will sign in with under User Management.
5. Save the file and reload the page. You do not need to restart the server.
6. Click **Connect Spotify** and approve access.

`SPOTIFY_CLIENT_SECRET` is optional. Leave it empty and the app uses PKCE, so no secret is stored. If you paste a secret, the server sends it when exchanging the login code.

The UI lists the exact missing key and the file path when the Client ID is absent.

## Apple Music credentials

Skip this section if you will import a file instead.

1. Sign in at [developer.apple.com/account](https://developer.apple.com/account). A paid Apple Developer membership is required for a MusicKit key.
2. Membership details → copy the Team ID into `APPLE_TEAM_ID`.
3. Certificates, IDs & Profiles → Identifiers → add a Music ID and enable MusicKit. Register the domain `127.0.0.1` (no port, no `http://`).
4. Keys → add a key, enable MusicKit, and download `AuthKey_XXXXXXXXXX.p8`. Apple only lets you download it once. Put it outside git, for example next to the project but not inside a commit.
5. Copy the Key ID into `APPLE_KEY_ID`, and set the absolute path:

   ```
   APPLE_TEAM_ID=your team id
   APPLE_KEY_ID=your key id
   APPLE_PRIVATE_KEY_PATH=/absolute/path/AuthKey_XXXXXXXXXX.p8
   ```

   Or paste the PEM into `APPLE_PRIVATE_KEY` with `\n` for line breaks.
6. Reload the page and click **Connect Apple Music**.

The UI names each missing Apple value and where to paste it. The rest of the app still runs.

## Transfer from Apple Music

Connect both accounts, then use **Transfer from Apple Music**.

- Each named Apple Music playlist is copied into a Spotify playlist with the same name. The Spotify playlist is created if you do not already own one with that name.
- Songs in your Apple Music library that are not in a named playlist go into one playlist. The default name is `Apple Music Library`.
- Both options are on by default. Either can be turned off.
- Matching tries a Spotify track link, then the ISRC, then the title and artist together. A weak match is left unmatched instead of adding the wrong recording.
- Songs already in the destination playlist are skipped.
- Songs that cannot be matched or added are saved and shown under **Could not add**.

## Add from a file

This is the path that does not need an Apple developer account.

In the Mac Music app:

1. Select a playlist (or your songs).
2. Choose **File → Library → Export Playlist**.
3. In the save dialog, choose **XML**, or **Text files** if that option is shown.

The Music app’s own command writes XML or tab-separated text, not a CSV. This app reads all three. A spreadsheet CSV works too. `examples/playlist.csv` and `examples/playlist.xml` are the shapes it expects.

Header names it recognizes, in any order:

| Column | Also accepted |
| --- | --- |
| Name | Title, Track, Song |
| Artist | Artists |
| Album | Album Name |
| ISRC | optional |
| Playlist | Playlist Name, optional |
| Spotify URI | a `spotify:track:…` URI or an open.spotify.com track link, optional |

- Rows with a playlist name become a Spotify playlist of that name.
- Rows with no playlist name go to the playlist you pick: a new one (default: the file name) or one you already own.
- Uncheck “Create a Spotify playlist for each playlist name” to put the whole file into one playlist.
- A Music **library** XML export skips the master “Library” playlist, copies the named playlists, and sends songs that are only in the library to the playlist you name. A single playlist export is copied as that playlist.
- Videos, podcasts, and similar non-songs in an XML export are skipped.

## Playlist manager

After Spotify is connected:

- The list shows your playlists. Open one to see its songs, 50 at a time.
- Create a playlist. It is private unless you check Public.
- Rename a playlist you own.
- Delete removes a playlist you own (Spotify does that when you unfollow your own playlist). Unfollow is offered for a playlist someone else owns.

## Could not add

The list is stored at `data/unmatched.json`. Each row has the title, artist, album, playlist, reason, and time. The same song is updated instead of duplicated. The file keeps the latest 5,000 rows. **Clear list** deletes them.

## Defaults

These are the choices baked in so the app runs without extra questions:

| Choice | Default |
| --- | --- |
| UI | http://127.0.0.1:5173 |
| API | http://127.0.0.1:8787, localhost only |
| Spotify redirect URI | `http://127.0.0.1:8787/api/spotify/callback` |
| Credentials | `.env`, or `config.local.json`. Environment variables win. Reloading the page picks up file edits. |
| Login | PKCE when no client secret is set |
| New transfer playlists | Private. An existing playlist you own is reused, exact name first, then case-insensitive. Other people’s playlists are not modified. |
| Songs not in an Apple playlist | Spotify playlist named `Apple Music Library` |
| File import name | The file name, without the extension |
| Match order | Spotify link, then ISRC, then title + artist. Both title and artist must agree for a text match. |
| Duplicates | Skipped when the track is already in that destination playlist |
| Pages | Apple 100 items, Spotify 50 |
| Rate limits | About 8 Spotify requests/second and 5 Apple requests/second, then Spotify’s `Retry-After` on HTTP 429 (up to 5 retries) |
| One transfer at a time | A second transfer is refused until the current one finishes or you cancel |
| Playlist list cap | 2,000 playlists, and 20,000 tracks when checking duplicates |
| Unmatched list | `data/unmatched.json`, 5,000 rows |
| License | MIT |

## Privacy

Do not expose this server beyond your computer. It holds Spotify refresh tokens and, if you connect Apple Music, a Music user token. Those files are in `data/` and are gitignored. Do not commit `.env`, `config.local.json`, or an `AuthKey_*.p8` file. The server log records the HTTP method, path, and status only.

To report a vulnerability, open a private GitHub security advisory on this repository rather than a public issue.

## Development

```bash
npm run check
```

The UI is a small React app in `client/`. The API is `server/`. Vite proxies `/api` to the API during `npm run dev`.
