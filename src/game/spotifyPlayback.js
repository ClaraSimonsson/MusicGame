const PLAYER_API = 'https://api.spotify.com/v1/me/player';
const DEVICE_POLLS = 12;
const COMMAND_RETRIES = 3;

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
  request = fetch,
  delay = wait,
  refreshAccessToken,
}) {
  const apiRequest = createAuthenticatedRequest({
    accessToken,
    request,
    refreshAccessToken,
  });
  let deviceReady = false;
  for (let attempt = 0; attempt < DEVICE_POLLS; attempt += 1) {
    const response = await apiRequest(`${PLAYER_API}/devices`);
    if (!response.ok) {
      const permissionHint = response.status === 403
        ? ' Reconnect Spotify and approve playback-state access.'
        : '';
      throw new Error(`Spotify could not check for the browser player (${response.status}).${permissionHint}`);
    }
    const { devices } = await response.json();
    if (devices?.some(device => device.id === deviceId)) {
      deviceReady = true;
      break;
    }
    if (attempt < DEVICE_POLLS - 1) await delay(250);
  }
  if (!deviceReady) {
    throw new Error('Spotify has not registered the browser player yet. Wait a moment and try again.');
  }

  const playUrl = `${PLAYER_API}/play?device_id=${encodeURIComponent(deviceId)}`;
  let playResponse;
  for (let attempt = 0; attempt < COMMAND_RETRIES; attempt += 1) {
    playResponse = await apiRequest(playUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ context_uri: playlistUri }),
    });
    if (playResponse.ok) break;
    if (playResponse.status !== 404 || attempt === COMMAND_RETRIES - 1) {
      throw new Error(`Spotify could not start the browser player (${playResponse.status}).`);
    }
    await delay(300);
  }

  const shuffleUrl = `${PLAYER_API}/shuffle?state=true&device_id=${encodeURIComponent(deviceId)}`;
  for (let attempt = 0; attempt < COMMAND_RETRIES; attempt += 1) {
    const response = await apiRequest(shuffleUrl, { method: 'PUT' });
    if (response.ok) return;
    if (response.status !== 404 || attempt === COMMAND_RETRIES - 1) {
      throw new Error(`Spotify could not enable shuffle on the browser player (${response.status}).`);
    }
    await delay(300);
  }
}
