export async function getSpotifyTrackRelease(trackId, accessToken) {
  const response = await fetch(
    `https://api.spotify.com/v1/tracks/${encodeURIComponent(trackId)}`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!response.ok) {
    throw new Error(`Spotify track lookup failed (${response.status}).`);
  }

  const track = await response.json();
  const releaseDate = track.album?.release_date;
  const dateParts = typeof releaseDate === 'string'
    ? /^(\d{4})(?:-\d{2}(?:-\d{2})?)?$/.exec(releaseDate)
    : null;
  const year = Number(dateParts?.[1]);
  if (!Number.isInteger(year) || year < 1) {
    throw new Error(`Spotify did not return a release year for "${track.name || trackId}".`);
  }

  return {
    year,
    yearSource: track.album?.album_type === 'single' ? 'spotify-single' : 'spotify-album',
  };
}
