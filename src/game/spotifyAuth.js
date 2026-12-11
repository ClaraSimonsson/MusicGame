import { isValidSpotifyClientId } from './spotifyClientId';

const CLIENT_ID = import.meta.env.VITE_SPOTIFY_CLIENT_ID?.trim();
const REDIRECT_URI = `${window.location.origin}/auth/callback`;
const CLIENT_ID_ERROR =
  'Spotify Client ID is missing or malformed. Copy the Client ID (not the Client Secret) from your Spotify Developer Dashboard into VITE_SPOTIFY_CLIENT_ID in .env, then restart Vite.';
const SCOPES = [
  'streaming',
  'user-read-email',
  'user-read-private',
  'user-modify-playback-state',
  'user-read-playback-state',
];

function base64Url(bytes) {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function randomValue(size = 32) {
  return base64Url(crypto.getRandomValues(new Uint8Array(size)));
}

export async function startSpotifyLogin() {
  if (!isValidSpotifyClientId(CLIENT_ID)) throw new Error(CLIENT_ID_ERROR);

  const verifier = randomValue(64);
  const state = randomValue(24);
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(verifier)
  );
  const challenge = base64Url(new Uint8Array(digest));
  sessionStorage.setItem('spotify_code_verifier', verifier);
  sessionStorage.setItem('spotify_oauth_state', state);

  const authorizationUrl = new URL('https://accounts.spotify.com/authorize');
  authorizationUrl.search = new URLSearchParams({
    client_id: CLIENT_ID,
    response_type: 'code',
    redirect_uri: REDIRECT_URI,
    scope: SCOPES.join(' '),
    state,
    code_challenge_method: 'S256',
    code_challenge: challenge,
  }).toString();
  window.location.assign(authorizationUrl);
}

export async function completeSpotifyLogin() {
  const url = new URL(window.location.href);
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  if (!code && !state) return null;
  if (!isValidSpotifyClientId(CLIENT_ID)) throw new Error(CLIENT_ID_ERROR);
  if (!code || !state || state !== sessionStorage.getItem('spotify_oauth_state')) {
    throw new Error('Spotify authorization state did not match. Please try again.');
  }

  const verifier = sessionStorage.getItem('spotify_code_verifier');
  if (!verifier) throw new Error('Spotify authorization expired. Please try again.');
  const response = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: CLIENT_ID,
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT_URI,
      code_verifier: verifier,
    }),
  });
  const result = await response.json();
  if (!response.ok) {
    throw new Error(result.error_description || 'Spotify authorization failed.');
  }

  saveToken(result);
  sessionStorage.removeItem('spotify_code_verifier');
  sessionStorage.removeItem('spotify_oauth_state');
  window.history.replaceState({}, document.title, '/');
  return result.access_token;
}

function saveToken(token) {
  sessionStorage.setItem('spotify_access_token', token.access_token);
  sessionStorage.setItem(
    'spotify_expires_at',
    String(Date.now() + token.expires_in * 1000)
  );
  if (token.refresh_token) {
    sessionStorage.setItem('spotify_refresh_token', token.refresh_token);
  }
}

export async function getSpotifyAccessToken({ forceRefresh = false } = {}) {
  const accessToken = sessionStorage.getItem('spotify_access_token');
  const expiresAt = Number(sessionStorage.getItem('spotify_expires_at') || 0);
  if (!forceRefresh && accessToken && expiresAt > Date.now() + 60_000) return accessToken;

  const refreshToken = sessionStorage.getItem('spotify_refresh_token');
  if (!refreshToken) {
    if (forceRefresh) sessionStorage.removeItem('spotify_access_token');
    return null;
  }
  if (!isValidSpotifyClientId(CLIENT_ID)) throw new Error(CLIENT_ID_ERROR);
  const response = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: CLIENT_ID,
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    }),
  });
  const result = await response.json();
  if (!response.ok) {
    sessionStorage.removeItem('spotify_access_token');
    sessionStorage.removeItem('spotify_refresh_token');
    throw new Error(result.error_description || 'Spotify token refresh failed.');
  }
  saveToken(result);
  return result.access_token;
}
