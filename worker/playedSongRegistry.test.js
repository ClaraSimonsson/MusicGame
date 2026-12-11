import { PlayedSongRegistry } from './playedSongRegistry.js';

const DAY_MS = 24 * 60 * 60 * 1000;

function createContext() {
  const songs = new Map();
  return {
    blockConcurrencyWhile: callback => callback(),
    storage: {
      sql: {
        exec(query, ...values) {
          if (query.startsWith('SELECT MIN')) {
            const expiresAt = Math.min(...[...songs.values()].map(song => song.expiresAt));
            return { toArray: () => [{ expires_at: Number.isFinite(expiresAt) ? expiresAt : null }] };
          }
          if (query.startsWith('SELECT song_id')) {
            return { toArray: () => songs.has(values[0]) ? [{ song_id: values[0] }] : [] };
          }
          if (query.startsWith('DELETE') && query.includes('expires_at')) {
            for (const [songId, song] of songs) {
              if (song.expiresAt <= values[0]) songs.delete(songId);
            }
          } else if (query.startsWith('DELETE')) {
            const [songId, roomId, reservationId] = values;
            const song = songs.get(songId);
            if (song?.roomId === roomId && song.reservationId === reservationId) {
              songs.delete(songId);
            }
          } else if (query.startsWith('INSERT')) {
            const [songId, roomId, reservationId, expiresAt] = values;
            songs.set(songId, { roomId, reservationId, expiresAt });
          }
          return { toArray: () => [] };
        },
      },
      setAlarm: async () => {},
      deleteAlarm: async () => {},
    },
  };
}

function reserve(registry, { songId, roomId, reservationId }) {
  return registry.fetch(new Request('https://played-songs/reserve', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ songId, roomId, reservationId }),
  }));
}

test('reserves songs globally and permits reuse after the 24-hour exclusion expires', async () => {
  const registry = new PlayedSongRegistry(createContext());
  const now = 1_000_000;
  const dateNow = vi.spyOn(Date, 'now').mockReturnValue(now);

  try {
    expect((await reserve(registry, {
      songId: 'track-1',
      roomId: 'room-a',
      reservationId: 'reservation-a',
    })).status).toBe(201);
    expect((await reserve(registry, {
      songId: 'track-1',
      roomId: 'room-b',
      reservationId: 'reservation-b',
    })).status).toBe(409);

    dateNow.mockReturnValue(now + DAY_MS + 1);
    expect((await reserve(registry, {
      songId: 'track-1',
      roomId: 'room-b',
      reservationId: 'reservation-b',
    })).status).toBe(201);
  } finally {
    dateNow.mockRestore();
  }
});

test('only the reservation owner can release a song', async () => {
  const registry = new PlayedSongRegistry(createContext());
  const details = { songId: 'track-1', roomId: 'room-a', reservationId: 'reservation-a' };
  await reserve(registry, details);

  const release = (reservationId, roomId = details.roomId) =>
    registry.fetch(new Request('https://played-songs/release', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...details, reservationId, roomId }),
    }));

  await release('wrong-reservation');
  expect((await reserve(registry, { ...details, roomId: 'room-b' })).status).toBe(409);
  await release(details.reservationId);
  expect((await reserve(registry, { ...details, roomId: 'room-b' })).status).toBe(201);
});
