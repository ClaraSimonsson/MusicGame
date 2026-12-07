import {
  addTeam,
  continueTurn,
  createRoomState,
  getPublicRoomState,
  revealSeedSong,
  secureStreak,
  startTurn,
  submitPlacement,
} from '../src/game/roomState.js';

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });

const readJson = async request => {
  try {
    return await request.json();
  } catch {
    return null;
  }
};

const makeToken = () => crypto.randomUUID();
const ROOM_TTL_MS = 24 * 60 * 60 * 1000;

function makeRoomCode() {
  const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, byte => alphabet[byte % alphabet.length]).join('');
}

function normalize(value) {
  return value
    .normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function scoreDiscogsTitle(resultTitle, artist, title) {
  const parts = resultTitle.split(' - ');
  if (parts.length < 2) return 0;

  const resultArtist = normalize(parts.shift());
  const resultSong = normalize(parts.join(' - '));
  const wantedArtist = normalize(artist);
  const wantedSong = normalize(title);

  const artistScore = resultArtist === wantedArtist ? 4 : 0;
  const titleScore = resultSong === wantedSong ? 4 : 0;
  return artistScore + titleScore;
}

async function discogsYear(song, env) {
  let overrides;
  try {
    overrides = env.RELEASE_YEAR_OVERRIDES
      ? JSON.parse(env.RELEASE_YEAR_OVERRIDES)
      : {};
  } catch {
    throw new Error('RELEASE_YEAR_OVERRIDES must contain valid JSON.');
  }

  const overrideYear = overrides[song.id];
  if (Number.isInteger(overrideYear) && overrideYear > 0) {
    return { year: overrideYear, source: 'override' };
  }
  if (!env.DISCOGS_TOKEN) {
    throw new Error('Discogs is not configured. Set the DISCOGS_TOKEN secret.');
  }

  const searchUrl = new URL('https://api.discogs.com/database/search');
  searchUrl.searchParams.set('type', 'master');
  searchUrl.searchParams.set('per_page', '25');
  searchUrl.searchParams.set('q', `${song.artist} ${song.title}`);

  const searchResponse = await fetch(searchUrl, {
    headers: {
      Authorization: `Discogs token=${env.DISCOGS_TOKEN}`,
      'User-Agent': 'MusicGame/1.0',
    },
  });
  if (!searchResponse.ok) {
    throw new Error(`Discogs search failed with status ${searchResponse.status}.`);
  }

  const search = await searchResponse.json();
  const candidates = (search.results || [])
    .map(result => ({
      id: result.id,
      score: scoreDiscogsTitle(result.title || '', song.artist, song.title),
    }))
    .filter(result => result.score === 8);

  if (candidates.length === 0) {
    throw new Error(`Discogs did not find an exact artist/title match for "${song.title}".`);
  }

  const masters = await Promise.all(
    candidates.map(async candidate => {
      const response = await fetch(`https://api.discogs.com/masters/${candidate.id}`, {
        headers: {
          Authorization: `Discogs token=${env.DISCOGS_TOKEN}`,
          'User-Agent': 'MusicGame/1.0',
        },
      });
      if (!response.ok) {
        throw new Error(`Discogs master lookup failed with status ${response.status}.`);
      }
      return response.json();
    })
  );
  const years = [...new Set(masters.map(master => master.year).filter(year => Number.isInteger(year) && year > 0))];
  if (years.length !== 1) {
    throw new Error(`Discogs returned ${years.length ? 'conflicting' : 'no'} release years for "${song.title}".`);
  }

  return { year: years[0], source: 'discogs' };
}

async function resolveSong(song, env) {
  if (
    !song ||
    typeof song.id !== 'string' ||
    typeof song.title !== 'string' ||
    typeof song.artist !== 'string' ||
    typeof song.spotifyUri !== 'string'
  ) {
    throw new Error('Song data must include id, title, artist, and Spotify URI.');
  }

  const resolved = await discogsYear(song, env);
  return {
    id: song.id,
    title: song.title,
    artist: song.artist,
    spotifyUri: song.spotifyUri,
    year: resolved.year,
    yearSource: resolved.source,
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/rooms' && request.method === 'POST') {
      const body = await readJson(request);
      if (!body) return json({ error: 'Request body must be valid JSON.' }, 400);

      try {
        const cardsToWin = Number(body.cardsToWin ?? 10);
        createRoomState({ id: 'validation', cardsToWin });

        for (let attempt = 0; attempt < 3; attempt += 1) {
          const code = makeRoomCode();
          const hostToken = makeToken();
          const id = env.GAME_ROOMS.idFromName(code);
          const stub = env.GAME_ROOMS.get(id);
          const response = await stub.fetch('https://room/create', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code, cardsToWin, hostToken }),
          });
          if (response.status === 409) continue;
          if (!response.ok) return response;
          return json({ ...(await response.json()), code, hostToken });
        }
        return json({ error: 'Could not allocate a unique room code. Try again.' }, 503);
      } catch (error) {
        return json({ error: error.message }, 400);
      }
    }

    const match = url.pathname.match(/^\/api\/rooms\/([A-Z0-9]+)(?:\/(.*))?$/i);
    if (match) {
      const code = match[1].toUpperCase();
      const route = match[2] || 'state';
      const id = env.GAME_ROOMS.idFromName(code);
      return env.GAME_ROOMS.get(id).fetch(
        new Request(`https://room/${route}${url.search}`, request)
      );
    }

    return env.ASSETS.fetch(request);
  },
};

export class GameRoom {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.record = null;
    this.ready = ctx.blockConcurrencyWhile(async () => {
      ctx.storage.sql.exec(
        'CREATE TABLE IF NOT EXISTS room_state (id INTEGER PRIMARY KEY, value TEXT NOT NULL)'
      );
      const rows = ctx.storage.sql.exec('SELECT value FROM room_state WHERE id = 1').toArray();
      if (rows.length) this.record = JSON.parse(rows[0].value);
    });
  }

  async fetch(request) {
    await this.ready;
    const url = new URL(request.url);
    const route = url.pathname.replace(/^\//, '');

    if (route === 'create' && request.method === 'POST') {
      if (this.record) return json({ error: 'Room code already exists.' }, 409);
      const body = await readJson(request);
      if (!body) return json({ error: 'Request body must be valid JSON.' }, 400);
      try {
        this.record = {
          state: createRoomState({ id: body.code, cardsToWin: body.cardsToWin }),
          hostToken: body.hostToken,
          teamTokens: {},
          pendingHostAction: null,
        };
        this.persist();
        return json({ state: getPublicRoomState(this.record.state) }, 201);
      } catch (error) {
        return json({ error: error.message }, 400);
      }
    }

    if (!this.record) return json({ error: 'Room not found.' }, 404);
    if (route === 'join' && request.method === 'POST') return this.join(request);
    if (route === 'ws' && request.headers.get('Upgrade') === 'websocket') return this.connect(request);

    const identity = this.authenticate(request.headers.get('Authorization'));
    if (!identity) return json({ error: 'A valid room token is required.' }, 401);

    if (route === 'state' && request.method === 'GET') {
      return json({
        state: getPublicRoomState(this.record.state),
        pendingHostAction: identity.role === 'host' ? this.record.pendingHostAction : null,
      });
    }
    if (route === 'seed' && request.method === 'POST') {
      if (identity.role !== 'host') return json({ error: 'Only the host can start the seed round.' }, 403);
      return this.withSong(request, song => revealSeedSong(this.record.state, song));
    }
    if (route === 'turn' && request.method === 'POST') {
      if (identity.role !== 'host') return json({ error: 'Only the host can start a turn.' }, 403);
      return this.withSong(request, song => startTurn(this.record.state, song));
    }
    if (route === 'guess' && request.method === 'POST') {
      if (identity.role !== 'team') return json({ error: 'Join a team before guessing.' }, 403);
      return this.withJson(request, body =>
        submitPlacement(this.record.state, {
          teamId: identity.teamId,
          insertionIndex: body.insertionIndex,
        })
      );
    }
    if (route === 'continue' && request.method === 'POST') {
      if (identity.role !== 'team' || identity.teamId !== this.record.state.activeTeamId) {
        return json({ error: 'Only the active team can continue.' }, 403);
      }
      if (
        this.record.state.phase !== 'result' ||
        !this.record.state.result?.correct ||
        this.record.state.result.turnEnded
      ) {
        return json({ error: 'The team cannot continue this turn.' }, 409);
      }
      if (this.record.pendingHostAction?.teamId === identity.teamId) {
        return json({ accepted: true });
      }
      this.record.pendingHostAction = {
        id: crypto.randomUUID(),
        type: 'play-next-song',
        teamId: identity.teamId,
      };
      await this.persist();
      this.broadcast({ type: 'host-action', action: this.record.pendingHostAction });
      return json({ accepted: true });
    }
    if (route === 'continue-song' && request.method === 'POST') {
      if (identity.role !== 'host') return json({ error: 'Only the host can start Spotify playback.' }, 403);
      const response = await this.withSong(request, song =>
        continueTurn(this.record.state, song)
      );
      if (response.ok) {
        this.record.pendingHostAction = null;
        this.persist();
      }
      return response;
    }
    if (route === 'secure' && request.method === 'POST') {
      if (identity.role !== 'team' || identity.teamId !== this.record.state.activeTeamId) {
        return json({ error: 'Only the active team can secure its streak.' }, 403);
      }
      return this.update(() => secureStreak(this.record.state));
    }

    return json({ error: 'Route not found.' }, 404);
  }

  async join(request) {
    const body = await readJson(request);
    if (!body) return json({ error: 'Request body must be valid JSON.' }, 400);
    const teamId = crypto.randomUUID();
    const token = makeToken();
    try {
      const state = addTeam(this.record.state, { id: teamId, name: body.name });
      this.record.state = state;
      this.record.teamTokens[token] = teamId;
      this.persist();
      this.broadcastState();
      return json({ teamId, token, state: getPublicRoomState(state) }, 201);
    } catch (error) {
      return json({ error: error.message }, 409);
    }
  }

  async connect(request) {
    const tokenProtocol = request.headers
      .get('Sec-WebSocket-Protocol')
      ?.split(',')
      .map(protocol => protocol.trim())
      .find(protocol => protocol.startsWith('token.'));
    const identity = tokenProtocol
      ? this.authenticate(`Bearer ${tokenProtocol.slice('token.'.length)}`)
      : null;
    if (!identity) return json({ error: 'A valid room token is required.' }, 401);
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.send(JSON.stringify({
      type: 'state',
      state: getPublicRoomState(this.record.state),
      pendingHostAction: identity.role === 'host' ? this.record.pendingHostAction : null,
    }));
    return new Response(null, {
      status: 101,
      webSocket: client,
      headers: { 'Sec-WebSocket-Protocol': 'music-game' },
    });
  }

  async withSong(request, transition) {
    const body = await readJson(request);
    if (!body) return json({ error: 'Request body must be valid JSON.' }, 400);
    try {
      const song = await resolveSong(body.song, this.env);
      return this.update(() => transition(song));
    } catch (error) {
      return json({ error: error.message }, 422);
    }
  }

  async withJson(request, transition) {
    const body = await readJson(request);
    if (!body) return json({ error: 'Request body must be valid JSON.' }, 400);
    try {
      return this.update(() => transition(body));
    } catch (error) {
      return json({ error: error.message }, 409);
    }
  }

  async update(transition) {
    let state;
    try {
      state = transition();
    } catch (error) {
      return json({ error: error.message }, 409);
    }
    this.record.state = state;
    this.record.pendingHostAction = null;
    await this.persist();
    this.broadcastState();
    return json({ state: getPublicRoomState(this.record.state) });
  }

  authenticate(header) {
    const token = header?.replace(/^Bearer\s+/i, '');
    if (!token) return null;
    if (token === this.record.hostToken) return { role: 'host' };
    const teamId = this.record.teamTokens[token];
    return teamId ? { role: 'team', teamId } : null;
  }

  async persist() {
    this.ctx.storage.sql.exec(
      'INSERT OR REPLACE INTO room_state (id, value) VALUES (1, ?)',
      JSON.stringify(this.record)
    );
    await this.ctx.storage.setAlarm(Date.now() + ROOM_TTL_MS);
  }

  broadcastState() {
    this.broadcast({ type: 'state', state: getPublicRoomState(this.record.state) });
  }

  broadcast(message) {
    const encoded = JSON.stringify(message);
    for (const socket of this.ctx.getWebSockets()) {
      try {
        socket.send(encoded);
      } catch (error) {
        console.warn('A room update could not be sent to a connected client.', error);
      }
    }
  }

  webSocketMessage(socket) {
    socket.close(1008, 'Room sockets are read-only.');
  }

  async alarm() {
    await this.ready;
    this.ctx.storage.sql.exec('DELETE FROM room_state WHERE id = 1');
    this.record = null;
    for (const socket of this.ctx.getWebSockets()) {
      socket.close(1000, 'This room has expired.');
    }
  }
}
