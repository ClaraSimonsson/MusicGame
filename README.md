# Music Timeline Game

A team music game: teams join a shared room, listen to a song, and place it in chronological order on their timeline. Correct guesses build a temporary streak; securing it banks the cards and ends the turn, while a wrong guess loses the streak.

## Local development

Use Node.js 22.12 or newer.

```sh
npm install
cp .env.example .env
npm run dev
```

Create an app in the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard), select Web Playback SDK if asked which products you'll use, then open its settings and copy its **Client ID** (not the Client Secret) into `.env`:

```env
VITE_SPOTIFY_CLIENT_ID=your-client-id-from-the-dashboard
```

Add this exact redirect URI to the Spotify app's **Redirect URIs**:

```text
http://127.0.0.1:5173/auth/callback
```

Run `npm run dev` and open the printed `127.0.0.1` address; Spotify does not accept `localhost` for this local redirect. For production, register `https://your-deployed-host/auth/callback` as well. Restart Vite after changing `.env`. The Client ID is public and is embedded in the browser build; never put the Client Secret there. The host needs Spotify Premium for the browser player.

The host authorization requests `streaming`, `user-read-email`, `user-read-private`, `user-modify-playback-state`, and `playlist-read-private`. Reconnect Spotify after permission changes and approve the requested scopes.

The host connects the browser-based Spotify Web Playback SDK player; no phone or separate Spotify app needs to be actively playing. Before starting, the host can search public Spotify playlists, paste a playlist link (including a private playlist they can access), and select one or two. One selection plays as a shuffled playlist; two selections are combined into a shuffled track list using up to 50 playable songs from each, with duplicates removed. Private playlist contents require the `playlist-read-private` permission; reconnect Spotify after adding that permission. Spotify editorial playlists may not expose their tracks through the API. Teams join with the room code on their own devices. The host plays a distinct opening song with a unique release year for each team; opening cards do not count toward the host-selected win target. After a team wins, the host can restart in the same room, choose a new card target, and change the selected playlists.

The host can correct the release year on each currently revealed song. Corrections re-evaluate an unbanked guess; after a team secures its streak, the displayed card year is corrected without changing the awarded result.

The game starts playback on its browser player, then verifies each track against the SDK's playback state before adding it. Spotify may show upcoming tracks in the browser player, so keep its screen private if spoilers matter.

Release years come from Spotify's track endpoint. If that catalog track is classified as a single, its single release date is used; otherwise the date of its attached album is used. Discogs lookup is disabled for now, and the app does not search for other Spotify versions of the track.

Spotify track IDs are excluded across all rooms for 24 hours after a song is accepted into a room. If the playlist repeats a recently used track, the game skips it and tries the next track (up to 10 attempts); Spotify can still repeat songs, so this is not a guarantee that a playlist contains no duplicates.

## Checks and deployment

```sh
npm test
npm run build
npm run preview
```

The Vite Cloudflare plugin runs the Worker and Durable Objects locally. For deployment, log in with `npx wrangler login`, configure the Spotify client ID as a Vite build variable, then run:

```sh
npm run deploy
```

Each room is a SQLite-backed Durable Object. Its state is sent to clients over WebSockets; the current answer is withheld until the active team submits its placement.

The host can leave their own view without affecting the room, or explicitly end the room for everyone. Ending it closes connected clients, invalidates their sessions, and prevents the room code from being reused.
