export async function startSpotifyPlaylist({ accessToken, deviceId, playlistUri, request = fetch }) {
  const headers = { Authorization: `Bearer ${accessToken}` };
  const shuffleResponse = await request(
    `https://api.spotify.com/v1/me/player/shuffle?state=true&device_id=${deviceId}`,
    { method: 'PUT', headers }
  );
  if (!shuffleResponse.ok) {
    throw new Error(`Spotify could not enable shuffle (${shuffleResponse.status}).`);
  }

  const playResponse = await request(
    `https://api.spotify.com/v1/me/player/play?device_id=${deviceId}`,
    {
      method: 'PUT',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ context_uri: playlistUri }),
    }
  );
  if (!playResponse.ok) {
    throw new Error(`Spotify could not start the playlist (${playResponse.status}).`);
  }
}

export function playbackSnapshot(state) {
  if (!state?.track_window?.current_track) return null;
  return {
    trackId: state.track_window.current_track.id,
    trackUid: state.track_window.current_track.uid,
    position: state.position,
    nextTrackIds: state.track_window.next_tracks
      ?.map(track => track.uid || track.id)
      .join(','),
  };
}

export function didPlaybackAdvance(previous, state) {
  const current = playbackSnapshot(state);
  if (!current) return false;
  if (!previous || current.trackId !== previous.trackId) return true;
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
