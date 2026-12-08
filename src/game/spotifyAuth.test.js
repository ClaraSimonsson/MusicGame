import { isValidSpotifyClientId } from './spotifyClientId';

test('accepts a Spotify Client ID but rejects missing or non-ID values', () => {
  expect(isValidSpotifyClientId('Abcdef0123456789Abcdef0123456789')).toBe(true);
  expect(isValidSpotifyClientId('')).toBe(false);
  expect(isValidSpotifyClientId('your-spotify-client-id')).toBe(false);
  expect(isValidSpotifyClientId('x'.repeat(254))).toBe(false);
});
