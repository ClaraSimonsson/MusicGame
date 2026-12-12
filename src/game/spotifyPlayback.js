const PLAYER_API = 'https://api.spotify.com/v1/me/player';
const COMMAND_RETRIES = 3;
const MAX_PLAYBACK_URIS = 100;

export function playbackSnapshot(state) {
  if (!state?.track_window?.current_track) return null;
  return {
    trackId: state.track_window.current_track.id,
    trackUid: state.track_window.current_track.uid,
    contextUri: state.context?.uri,
    position: state.position,
    nextTrackIds: state.track_window.next_tracks
      ?.map(track => track.uid || track.id)
      .join(','),
  };
}

export function didPlaybackAdvance(previous, state, expectedContextUri) {
  const current = playbackSnapshot(state);
  if (!current) return false;
  if (expectedContextUri && current.contextUri !== expectedContextUri) return false;
  if (!previous || current.trackId !== previous.trackId) return true;
  if (current.contextUri !== previous.contextUri) return true;
  if (current.trackUid && previous.trackUid && current.trackUid !== previous.trackUid) {
    return true;
  }
  if (
    Number.isFinite(previous.position) &&
    Number.isFinite(current.position) &&
    current.position < previous.position
  ) {
    return true;
  }
  return (
    previous.nextTrackIds !== undefined &&
    current.nextTrackIds !== previous.nextTrackIds
  );
}

function wait(milliseconds) {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

function createAuthenticatedRequest({ accessToken, request, refreshAccessToken }) {
  let currentToken = accessToken;
  return async (url, options = {}) => {
    const send = token => request(url, {
      ...options,
      headers: { ...options.headers, Authorization: `Bearer ${token}` },
    });
    let response = await send(currentToken);
    if (response.status !== 401) return response;

    try {
      currentToken = await refreshAccessToken?.();
    } catch (refreshError) {
      throw new Error(`Spotify authorization expired. Reconnect Spotify. ${refreshError.message}`);
    }
    if (!currentToken) {
      throw new Error('Spotify authorization expired (401). Reconnect Spotify.');
    }

    response = await send(currentToken);
    if (response.status === 401) {
      throw new Error('Spotify rejected the refreshed access token (401). Reconnect Spotify.');
    }
    return response;
  };
}

export async function startSpotifyPlaylist({
  accessToken,
  deviceId,
  playlistUri,
  trackUris,
  request = fetch,
  delay = wait,
  refreshAccessToken,
}) {
  if (trackUris && (trackUris.length === 0 || trackUris.length > MAX_PLAYBACK_URIS)) {
    throw new Error(`The browser player needs between 1 and ${MAX_PLAYBACK_URIS} tracks to start a mix.`);
  }
  if (!trackUris && !playlistUri) {
    throw new Error('Choose a playlist or a list of tracks to start playback.');
  }

  const apiRequest = createAuthenticatedRequest({
    accessToken,
    request,
    refreshAccessToken,
  });
  const playUrl = `${PLAYER_API}/play?device_id=${encodeURIComponent(deviceId)}`;
  let playResponse;
  for (let attempt = 0; attempt < COMMAND_RETRIES; attempt += 1) {
    playResponse = await apiRequest(playUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        trackUris ? { uris: trackUris } : { context_uri: playlistUri }
      ),
    });
    if (playResponse.ok) break;
    if (playResponse.status !== 404 || attempt === COMMAND_RETRIES - 1) {
      throw new Error(`Spotify could not start the browser player (${playResponse.status}).`);
    }
    await delay(300);
  }

  const shouldShuffle = !trackUris;
  const shuffleUrl = `${PLAYER_API}/shuffle?state=${shouldShuffle}&device_id=${encodeURIComponent(deviceId)}`;
  for (let attempt = 0; attempt < COMMAND_RETRIES; attempt += 1) {
    const response = await apiRequest(shuffleUrl, { method: 'PUT' });
    if (response.ok) return;
    if (response.status !== 404 || attempt === COMMAND_RETRIES - 1) {
      throw new Error(`Spotify could not enable shuffle on the browser player (${response.status}).`);
    }
    await delay(300);
  }
}
