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

const PLAYED_SONG_TTL_MS = 24 * 60 * 60 * 1000;

export class PlayedSongRegistry {
  constructor(ctx) {
    this.ctx = ctx;
    this.ready = ctx.blockConcurrencyWhile(async () => {
      ctx.storage.sql.exec(
        'CREATE TABLE IF NOT EXISTS played_songs (song_id TEXT PRIMARY KEY, room_id TEXT NOT NULL, reservation_id TEXT NOT NULL, expires_at INTEGER NOT NULL)'
      );
    });
  }

  async fetch(request) {
    await this.ready;
    if (request.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);

    const body = await readJson(request);
    if (
      !body ||
      typeof body.songId !== 'string' ||
      body.songId.length === 0 ||
      typeof body.roomId !== 'string' ||
      typeof body.reservationId !== 'string'
    ) {
      return json({ error: 'Song, room, and reservation ids are required.' }, 400);
    }

    const route = new URL(request.url).pathname;
    if (route === '/reserve') return this.reserve(body);
    if (route === '/release') return this.release(body);
    return json({ error: 'Route not found.' }, 404);
  }

  async reserve({ songId, roomId, reservationId }) {
    const now = Date.now();
    this.ctx.storage.sql.exec('DELETE FROM played_songs WHERE expires_at <= ?', now);
    const existing = this.ctx.storage.sql
      .exec('SELECT song_id FROM played_songs WHERE song_id = ?', songId)
      .toArray();
    if (existing.length) {
      await this.scheduleAlarm();
      return json({ error: 'This song was already played in a room during the last 24 hours.' }, 409);
    }

    this.ctx.storage.sql.exec(
      'INSERT INTO played_songs (song_id, room_id, reservation_id, expires_at) VALUES (?, ?, ?, ?)',
      songId,
      roomId,
      reservationId,
      now + PLAYED_SONG_TTL_MS
    );
    await this.scheduleAlarm();
    return json({ reserved: true }, 201);
  }

  async release({ songId, roomId, reservationId }) {
    this.ctx.storage.sql.exec(
      'DELETE FROM played_songs WHERE song_id = ? AND room_id = ? AND reservation_id = ?',
      songId,
      roomId,
      reservationId
    );
    await this.scheduleAlarm();
    return json({ released: true });
  }

  async scheduleAlarm() {
    const [row] = this.ctx.storage.sql
      .exec('SELECT MIN(expires_at) AS expires_at FROM played_songs')
      .toArray();
    if (Number.isInteger(row?.expires_at)) {
      await this.ctx.storage.setAlarm(row.expires_at);
    } else {
      await this.ctx.storage.deleteAlarm();
    }
  }

  async alarm() {
    await this.ready;
    this.ctx.storage.sql.exec('DELETE FROM played_songs WHERE expires_at <= ?', Date.now());
    await this.scheduleAlarm();
  }
}
