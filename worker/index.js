import {
  addTeam,
  continueTurn,
  createRoomState,
  getPublicRoomState,
  revealSeedSong,
  restartGame,
  secureStreak,
  startTurn,
  submitPlacement,
  updateSongYear,
} from '../src/game/roomState.js';
import { PlayedSongRegistry } from './playedSongRegistry.js';

export { PlayedSongRegistry };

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

function resolveSong(song) {
  if (
    !song ||
    typeof song.id !== 'string' ||
    typeof song.title !== 'string' ||
    typeof song.artist !== 'string' ||
    typeof song.spotifyUri !== 'string' ||
    !Number.isInteger(song.year) ||
    song.year < 1 ||
    !['spotify-single', 'spotify-album'].includes(song.yearSource)
  ) {
    throw new Error('Song data must include Spotify track details and a valid release year.');
  }

  return {
    id: song.id,
    title: song.title,
    artist: song.artist,
    spotifyUri: song.spotifyUri,
    year: song.year,
    yearSource: song.yearSource,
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
      if (route === 'create') return json({ error: 'Route not found.' }, 404);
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
        await this.persist();
        return json({ state: getPublicRoomState(this.record.state) }, 201);
      } catch (error) {
        return json({ error: error.message }, 400);
      }
    }

    if (this.record?.closed) return json({ error: 'This room has ended.' }, 404);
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
    if (route === 'year' && request.method === 'POST') {
      if (identity.role !== 'host') return json({ error: 'Only the host can correct a release year.' }, 403);
      return this.withJson(request, body =>
        updateSongYear(this.record.state, { songId: body.songId, year: body.year })
      );
    }
    if (route === 'restart' && request.method === 'POST') {
      if (identity.role !== 'host') return json({ error: 'Only the host can restart the game.' }, 403);
      return this.withJson(request, body =>
        restartGame(this.record.state, Number(body.cardsToWin))
      );
    }
    if (route === 'end' && request.method === 'POST') {
      if (identity.role !== 'host') return json({ error: 'Only the host can end this room.' }, 403);
      this.record = { closed: true };
      this.ctx.storage.sql.exec(
        'INSERT OR REPLACE INTO room_state (id, value) VALUES (1, ?)',
        JSON.stringify(this.record)
      );
      await this.ctx.storage.deleteAlarm();
      this.broadcast({ type: 'room-closed' });
      for (const socket of this.ctx.getWebSockets()) {
        try {
          socket.close(1000, 'Room ended by host.');
        } catch (error) {
          console.warn('A room socket could not be closed after the room ended.', error);
        }
      }
      return json({ ended: true });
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
        await this.persist();
      } else if (this.record.pendingHostAction) {
        this.record.pendingHostAction = null;
        await this.persist();
        this.broadcastState();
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
      await this.persist();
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
      const song = resolveSong(body.song);
      const reservationId = makeToken();
      const registry = this.env.PLAYED_SONGS.get(
        this.env.PLAYED_SONGS.idFromName('global-played-song-history')
      );
      const reservation = await registry.fetch('https://played-songs/reserve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          songId: song.id,
          roomId: this.record.state.id,
          reservationId,
        }),
      });
      if (!reservation.ok) return reservation;

      const releaseReservation = async () => {
        const release = await registry.fetch('https://played-songs/release', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            songId: song.id,
            roomId: this.record.state.id,
            reservationId,
          }),
        });
        if (!release.ok) throw new Error('Could not release the unused song reservation.');
      };

      let response;
      try {
        response = await this.update(() => transition(song));
      } catch (error) {
        await releaseReservation();
        throw error;
      }
      if (!response.ok) await releaseReservation();
      return response;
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
    if (this.record?.closed) return;
    this.ctx.storage.sql.exec('DELETE FROM room_state WHERE id = 1');
    this.record = null;
    for (const socket of this.ctx.getWebSockets()) {
      socket.close(1000, 'This room has expired.');
    }
  }
}
