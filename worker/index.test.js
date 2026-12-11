import worker, { GameRoom } from './index.js';

function createContext({ setAlarm = async () => {} } = {}) {
  let storedValue = null;
  return {
    blockConcurrencyWhile: callback => callback(),
    storage: {
      sql: {
        exec(query, ...values) {
          if (query.startsWith('SELECT')) {
            return { toArray: () => storedValue ? [{ value: storedValue }] : [] };
          }
          if (query.startsWith('INSERT')) storedValue = values.at(-1);
          if (query.startsWith('DELETE')) storedValue = null;
          return { toArray: () => [] };
        },
      },
      setAlarm,
    },
    getWebSockets: () => [],
    acceptWebSocket: () => {},
  };
}

test('public room routes cannot invoke the internal room-creation route', async () => {
  const get = vi.fn();
  const response = await worker.fetch(
    new Request('https://game.example/api/rooms/ROOM1234/create', {
      method: 'POST',
      body: JSON.stringify({ code: 'ROOM1234', hostToken: 'attacker-token' }),
    }),
    {
      GAME_ROOMS: { idFromName: vi.fn(), get },
      ASSETS: { fetch: vi.fn() },
    }
  );

  expect(response.status).toBe(404);
  expect(get).not.toHaveBeenCalled();
});

test('room creation waits until its expiration alarm has been scheduled', async () => {
  let releaseAlarm;
  let alarmStarted;
  const started = new Promise(resolve => { alarmStarted = resolve; });
  const context = createContext({
    setAlarm: () => {
      alarmStarted();
      return new Promise(resolve => { releaseAlarm = resolve; });
    },
  });
  const room = new GameRoom(context, {});
  let settled = false;
  const creation = room.fetch(post('create', {
    code: 'ROOM1234',
    cardsToWin: 2,
    hostToken: 'host-token',
  })).then(response => {
    settled = true;
    return response;
  });

  await started;
  expect(settled).toBe(false);
  releaseAlarm();
  expect((await creation).status).toBe(201);
});

function createPlayedSongBinding() {
  const songs = new Map();
  return {
    idFromName: name => name,
    get: () => ({
      async fetch(input, init) {
        const request = new Request(input, init);
        const { songId, roomId, reservationId } = await request.json();
        if (new URL(request.url).pathname === '/reserve') {
          const current = songs.get(songId);
          if (current && current.expiresAt > Date.now()) {
            return Response.json(
              { error: 'This song was already played in a room during the last 24 hours.' },
              { status: 409 }
            );
          }
          songs.set(songId, {
            roomId,
            reservationId,
            expiresAt: Date.now() + 24 * 60 * 60 * 1000,
          });
          return Response.json({ reserved: true }, { status: 201 });
        }
        const current = songs.get(songId);
        if (current?.roomId === roomId && current.reservationId === reservationId) {
          songs.delete(songId);
        }
        return Response.json({ released: true });
      },
    }),
  };
}

function post(path, body, token) {
  return new Request(`https://room/${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

async function json(response) {
  return response.json();
}

test('duplicate continue requests preserve the pending host action', async () => {
  const room = new GameRoom(createContext(), { PLAYED_SONGS: createPlayedSongBinding() });
  const hostToken = 'host-token';
  await room.fetch(post('create', { code: 'ROOM1234', cardsToWin: 2, hostToken }));
  const teamA = await json(await room.fetch(post('join', { name: 'Team A' })));
  await room.fetch(post('join', { name: 'Team B' }));

  const song = id => ({
    id,
    title: `Song ${id}`,
    artist: `Artist ${id}`,
    spotifyUri: `spotify:track:${id}`,
    year: id === 'seed' ? 1980 : 1990,
    yearSource: 'spotify-album',
  });
  await room.fetch(post('seed', { song: song('seed') }, hostToken));
  await room.fetch(post('turn', { song: song('turn') }, hostToken));
  await room.fetch(post('guess', { insertionIndex: 1 }, teamA.token));

  expect(await json(await room.fetch(post('continue', {}, teamA.token))))
    .toEqual({ accepted: true });
  const firstAction = (await json(await room.fetch(
    new Request('https://room/state', { headers: { Authorization: `Bearer ${hostToken}` } })
  ))).pendingHostAction;

  expect(await json(await room.fetch(post('continue', {}, teamA.token))))
    .toEqual({ accepted: true });
  const secondAction = (await json(await room.fetch(
    new Request('https://room/state', { headers: { Authorization: `Bearer ${hostToken}` } })
  ))).pendingHostAction;

  expect(secondAction).toEqual(firstAction);
});

test('a failed continuation clears its pending action so the team can retry', async () => {
  const room = new GameRoom(createContext(), { PLAYED_SONGS: createPlayedSongBinding() });
  const hostToken = 'host-token';
  await room.fetch(post('create', { code: 'ROOM1234', cardsToWin: 2, hostToken }));
  const team = await json(await room.fetch(post('join', { name: 'Team A' })));
  const song = id => ({
    id,
    title: `Song ${id}`,
    artist: `Artist ${id}`,
    spotifyUri: `spotify:track:${id}`,
    year: id === 'seed' ? 1980 : 1990,
    yearSource: 'spotify-album',
  });

  await room.fetch(post('seed', { song: song('seed') }, hostToken));
  await room.fetch(post('turn', { song: song('turn') }, hostToken));
  await room.fetch(post('guess', { insertionIndex: 1 }, team.token));
  await room.fetch(post('continue', {}, team.token));
  const pendingBeforeFailure = await json(await room.fetch(
    new Request('https://room/state', { headers: { Authorization: `Bearer ${hostToken}` } })
  ));

  const failed = await room.fetch(post('continue-song', { song: song('seed') }, hostToken));
  expect(failed.status).toBe(409);
  const stateAfterFailure = await json(await room.fetch(
    new Request('https://room/state', { headers: { Authorization: `Bearer ${hostToken}` } })
  ));
  expect(stateAfterFailure.pendingHostAction).toBeNull();

  expect(await json(await room.fetch(post('continue', {}, team.token))))
    .toEqual({ accepted: true });
  const retryState = await json(await room.fetch(
    new Request('https://room/state', { headers: { Authorization: `Bearer ${hostToken}` } })
  ));
  expect(retryState.pendingHostAction.id).not.toBe(pendingBeforeFailure.pendingHostAction.id);
});

test('a song reserved by one room cannot be submitted by another room', async () => {
  const binding = createPlayedSongBinding();
  const roomA = new GameRoom(createContext(), { PLAYED_SONGS: binding });
  const roomB = new GameRoom(createContext(), { PLAYED_SONGS: binding });
  const hostA = 'host-a';
  const hostB = 'host-b';
  await roomA.fetch(post('create', { code: 'ROOM1234', cardsToWin: 2, hostToken: hostA }));
  await roomB.fetch(post('create', { code: 'ROOM5678', cardsToWin: 2, hostToken: hostB }));
  await roomA.fetch(post('join', { name: 'Team A' }));
  await roomB.fetch(post('join', { name: 'Team B' }));

  const song = {
    id: 'shared-track',
    title: 'Shared Song',
    artist: 'Shared Artist',
    spotifyUri: 'spotify:track:shared-track',
    year: 1990,
    yearSource: 'spotify-album',
  };
  const seedResponse = await roomA.fetch(post('seed', { song }, hostA));
  expect(await seedResponse.clone().json()).toEqual({ state: expect.any(Object) });
  expect(seedResponse.status).toBe(200);
  const duplicate = await roomB.fetch(post('seed', { song }, hostB));

  expect(duplicate.status).toBe(409);
  expect(await json(duplicate)).toEqual({
    error: 'This song was already played in a room during the last 24 hours.',
  });
  const roomState = await json(await roomB.fetch(
    new Request('https://room/state', { headers: { Authorization: `Bearer ${hostB}` } })
  ));
  expect(roomState.state.phase).toBe('lobby');
});

test('a failed room transition releases its song reservation', async () => {
  const binding = createPlayedSongBinding();
  const roomA = new GameRoom(createContext(), { PLAYED_SONGS: binding });
  const roomB = new GameRoom(createContext(), { PLAYED_SONGS: binding });
  const hostA = 'host-a';
  const hostB = 'host-b';
  await roomA.fetch(post('create', { code: 'ROOM1234', cardsToWin: 2, hostToken: hostA }));
  await roomB.fetch(post('create', { code: 'ROOM5678', cardsToWin: 2, hostToken: hostB }));
  await roomB.fetch(post('join', { name: 'Team B' }));

  const song = {
    id: 'reusable-track',
    title: 'Reusable Song',
    artist: 'Reusable Artist',
    spotifyUri: 'spotify:track:reusable-track',
    year: 1990,
    yearSource: 'spotify-album',
  };
  expect((await roomA.fetch(post('seed', { song }, hostA))).status).toBe(409);
  expect((await roomB.fetch(post('seed', { song }, hostB))).status).toBe(200);
});
