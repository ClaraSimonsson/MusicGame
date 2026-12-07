import { GameRoom } from './index.js';

function createContext() {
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
      setAlarm: async () => {},
    },
    getWebSockets: () => [],
    acceptWebSocket: () => {},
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
  const room = new GameRoom(createContext(), {
    RELEASE_YEAR_OVERRIDES: JSON.stringify({ seed: 1980, turn: 1990 }),
  });
  const hostToken = 'host-token';
  await room.fetch(post('create', { code: 'ROOM1234', cardsToWin: 2, hostToken }));
  const teamA = await json(await room.fetch(post('join', { name: 'Team A' })));
  await room.fetch(post('join', { name: 'Team B' }));

  const song = id => ({
    id,
    title: `Song ${id}`,
    artist: `Artist ${id}`,
    spotifyUri: `spotify:track:${id}`,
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
