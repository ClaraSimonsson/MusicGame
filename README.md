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

Run `npm run dev` and open the printed `127.0.0.1` address; Spotify does not accept `localhost` for this local redirect. For production, register `https://your-deployed-host/auth/callback` as well. Restart Vite after changing `.env`. The Client ID is public and is embedded in the browser build; never put the Client Secret there. The host needs a Spotify Premium account for Web Playback SDK playback.

The host authorization requests `streaming`, `user-read-email`, `user-read-private`, and `user-modify-playback-state`. If playback reports invalid token scopes after a permission change, use **Reconnect Spotify** in the host controls and approve the updated permissions.

The host connects a Spotify Premium account and plays the playlist configured in `src/Components/RoomGame.jsx`. Teams join with the room code on their own devices. The first song is revealed to all teams as their shared seed card; it does not count toward the host-selected win target.

Release years come from Spotify's track endpoint. If that catalog track is classified as a single, its single release date is used; otherwise the date of its attached album is used. Discogs lookup is disabled for now, and the app does not search for other Spotify versions of the track.

Spotify track IDs are excluded across all rooms for 24 hours after a song is accepted into a room. A duplicate may still play before the game rejects it, because Spotify controls playlist playback.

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
