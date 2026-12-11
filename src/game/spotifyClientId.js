export function isValidSpotifyClientId(clientId) {
  return typeof clientId === 'string' && /^[A-Za-z0-9]{20,128}$/.test(clientId.trim());
}
