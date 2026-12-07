# Music Timeline Game

A team music game: teams join a shared room, listen to a song, and place it in chronological order on their timeline. Correct guesses build a temporary streak; securing it banks the cards and ends the turn, while a wrong guess loses the streak.

## Local development

Use Node.js 22.12 or newer.

```sh
npm install
cp .env.example .env
cp .dev.vars.example .dev.vars
npm run dev
```

Set `VITE_SPOTIFY_CLIENT_ID` in `.env` and `DISCOGS_TOKEN` in `.dev.vars`. Register both `http://localhost:5173/auth/callback` and the deployed `/auth/callback` URL as Spotify redirect URIs. The Spotify client ID is public; do not put a Spotify client secret in the client app.

The host connects a Spotify Premium account and plays the playlist configured in `src/Components/RoomGame.jsx`. Teams join with the room code on their own devices. The first song is revealed to all teams as their shared seed card; it does not count toward the host-selected win target.

Discogs is queried by the Worker when a song enters the room. It only accepts exact artist/title matches with a single release year. If a track cannot be matched or Discogs returns conflicting years, add a reviewed correction keyed by Spotify track ID to `RELEASE_YEAR_OVERRIDES` in `wrangler.jsonc` (or `.dev.vars` locally). The game does not silently substitute Spotify's album date.

## Checks and deployment

```sh
npm test
npm run build
npm run preview
```

The Vite Cloudflare plugin runs the Worker and Durable Objects locally. For deployment, log in with `npx wrangler login`, set the production secret with `npx wrangler secret put DISCOGS_TOKEN`, configure the Spotify client ID as a Vite build variable, then run:

```sh
npm run deploy
```

Each room is a SQLite-backed Durable Object. Its state is sent to clients over WebSockets; the current answer is withheld until the active team submits its placement.
