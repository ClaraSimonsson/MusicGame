const SPOTIFY_API = 'https://api.spotify.com/v1';
const MAX_PLAYLIST_TRACKS = 50;

async function spotifyJson(url, accessToken, request, refreshAccessToken) {
  const send = token => request(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  let response = await send(accessToken);
  if (response.status === 401 && refreshAccessToken) {
    const refreshedToken = await refreshAccessToken();
    if (!refreshedToken) {
      throw new Error('Spotify authorization expired. Reconnect Spotify.');
    }
    response = await send(refreshedToken);
  }
  if (!response.ok) {
    const message = response.status === 403
      ? ' Spotify did not grant playlist access. Reconnect Spotify and approve playlist permissions.'
      : response.status === 404
        ? ' This playlist is unavailable through Spotify API.'
        : '';
    throw new Error(`Spotify playlist request failed (${response.status}).${message}`);
  }
  return response.json();
}

export async function searchSpotifyPlaylists(
  query,
  accessToken,
  { request = fetch, refreshAccessToken } = {}
) {
  const trimmedQuery = query.trim();
  if (!trimmedQuery) return [];

  const url = new URL(`${SPOTIFY_API}/search`);
  url.search = new URLSearchParams({
    q: trimmedQuery,
    type: 'playlist',
    limit: '10',
  }).toString();
  const result = await spotifyJson(url.toString(), accessToken, request, refreshAccessToken);
  return (result.playlists?.items || [])
    .filter(playlist => playlist?.id && playlist.uri)
    .map(playlist => ({
      id: playlist.id,
      uri: playlist.uri,
      name: playlist.name,
      owner: playlist.owner?.display_name || 'Spotify user',
      imageUrl: playlist.images?.[0]?.url || '',
    }));
}

export function parseSpotifyPlaylistId(value) {
  const uriMatch = /^spotify:playlist:([A-Za-z0-9]+)$/.exec(value.trim());
  if (uriMatch) return uriMatch[1];

  try {
    const url = new URL(value.trim());
    if (url.hostname !== 'open.spotify.com') return null;
    return /^\/playlist\/([A-Za-z0-9]+)\/?$/.exec(url.pathname)?.[1] || null;
  } catch {
    return null;
  }
}

export async function getSpotifyPlaylistDetails(
  playlistId,
  accessToken,
  { request = fetch, refreshAccessToken } = {}
) {
  const url = new URL(`${SPOTIFY_API}/playlists/${encodeURIComponent(playlistId)}`);
  url.search = new URLSearchParams({
    fields: 'id,uri,name,owner(display_name),images',
  }).toString();
  const playlist = await spotifyJson(url.toString(), accessToken, request, refreshAccessToken);
  if (!playlist?.id || !playlist.name) {
    throw new Error('Spotify did not return details for this playlist.');
  }
  return {
    id: playlist.id,
    uri: playlist.uri || `spotify:playlist:${playlist.id}`,
    name: playlist.name,
    owner: playlist.owner?.display_name || 'Spotify user',
    imageUrl: playlist.images?.[0]?.url || '',
  };
}

export async function getSpotifyPlaylistTrackUris(
  playlistId,
  accessToken,
  { request = fetch, refreshAccessToken } = {}
) {
  const trackUris = [];
  const seenUris = new Set();
  let offset = 0;
  let hasMore = true;

  while (hasMore && trackUris.length < MAX_PLAYLIST_TRACKS) {
    const url = new URL(`${SPOTIFY_API}/playlists/${encodeURIComponent(playlistId)}/items`);
    url.search = new URLSearchParams({
      limit: String(MAX_PLAYLIST_TRACKS),
      offset: String(offset),
      fields: 'items(is_local,item(id,uri,type,is_playable)),next,total',
    }).toString();
    const page = await spotifyJson(url.toString(), accessToken, request, refreshAccessToken);
    for (const entry of page.items || []) {
      const item = entry.item || entry.track;
      if (
        entry.is_local ||
        item?.type !== 'track' ||
        item.is_local ||
        item.is_playable === false ||
        typeof item.uri !== 'string' ||
        !item.uri.startsWith('spotify:track:') ||
        seenUris.has(item.uri)
      ) continue;
      trackUris.push(item.uri);
      seenUris.add(item.uri);
      if (trackUris.length === MAX_PLAYLIST_TRACKS) break;
    }
    offset += page.limit || MAX_PLAYLIST_TRACKS;
    hasMore = Boolean(page.next) && offset < page.total;
  }

  return trackUris;
}

export async function getMixedPlaylistTrackUris(
  playlists,
  accessToken,
  { request = fetch, refreshAccessToken, random = Math.random } = {}
) {
  if (playlists.length < 2) {
    throw new Error('Choose at least two playlists to create a mix.');
  }
  if (playlists.length > 2) {
    throw new Error('A mix can contain up to two playlists.');
  }

  const playlistTracks = await Promise.all(
    playlists.map(playlist =>
      getSpotifyPlaylistTrackUris(playlist.id, accessToken, { request, refreshAccessToken })
    )
  );
  const uniqueTrackUris = [...new Set(playlistTracks.flat())];
  if (uniqueTrackUris.length === 0) {
    throw new Error('No playable tracks were found in the selected playlists.');
  }

  for (let index = uniqueTrackUris.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(random() * (index + 1));
    [uniqueTrackUris[index], uniqueTrackUris[swapIndex]] =
      [uniqueTrackUris[swapIndex], uniqueTrackUris[index]];
  }
  return uniqueTrackUris;
}
