import { getSpotifyTrackRelease } from './spotifyCatalog';

afterEach(() => vi.unstubAllGlobals());

test('uses the single release date when Spotify identifies the track as a single', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      name: 'Tequila',
      album: { album_type: 'single', release_date: '1958-01-01' },
    }),
  }));

  await expect(getSpotifyTrackRelease('track-1', 'access-token'))
    .resolves.toEqual({ year: 1958, yearSource: 'spotify-single' });
  expect(fetch).toHaveBeenCalledWith(
    'https://api.spotify.com/v1/tracks/track-1',
    { headers: { Authorization: 'Bearer access-token' } }
  );
});

test('uses the attached album date when the Spotify track is not a single', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      name: 'Tequila',
      album: { album_type: 'album', release_date: '1962' },
    }),
  }));

  await expect(getSpotifyTrackRelease('track-2', 'access-token'))
    .resolves.toEqual({ year: 1962, yearSource: 'spotify-album' });
});

test('reports Spotify lookup failures and missing release dates', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 404 }));
  await expect(getSpotifyTrackRelease('missing', 'access-token'))
    .rejects.toThrow('Spotify track lookup failed (404).');

  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ name: 'Unknown', album: {} }),
  }));
  await expect(getSpotifyTrackRelease('unknown', 'access-token'))
    .rejects.toThrow('Spotify did not return a release year for "Unknown".');
});
