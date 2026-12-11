import { describe, expect, it, vi } from 'vitest';
import {
  didPlaybackAdvance,
  playbackSnapshot,
  startSpotifyPlaylist,
} from './spotifyPlayback.js';

describe('startSpotifyPlaylist', () => {
  it('enables shuffle before starting the playlist without a hard-coded offset', async () => {
    const request = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));

    await startSpotifyPlaylist({
      accessToken: 'token',
      deviceId: 'device',
      playlistUri: 'spotify:playlist:playlist-id',
      request,
    });

    expect(request.mock.calls.map(([url]) => url)).toEqual([
      'https://api.spotify.com/v1/me/player/shuffle?state=true&device_id=device',
      'https://api.spotify.com/v1/me/player/play?device_id=device',
    ]);
    expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({
      context_uri: 'spotify:playlist:playlist-id',
    });
  });
});

describe('didPlaybackAdvance', () => {
  const state = (id, position, nextIds = [], uid = undefined) => ({
    position,
    track_window: {
      current_track: { id, uid },
      next_tracks: nextIds.map(trackId => ({ id: trackId })),
    },
  });

  it('detects an identical track advancing by its position reset or changed queue window', () => {
    const previous = playbackSnapshot(state('same-track', 42_000, ['same-track', 'other']));

    expect(didPlaybackAdvance(previous, state('same-track', 0, ['other', 'same-track']))).toBe(true);
    expect(didPlaybackAdvance(previous, state('same-track', 43_000, ['same-track', 'other']))).toBe(false);
  });

  it('detects a repeated Spotify track with a distinct playback uid', () => {
    const previous = playbackSnapshot(state('same-track', 42_000, [], 'entry-1'));

    expect(didPlaybackAdvance(previous, state('same-track', 0, [], 'entry-2'))).toBe(true);
  });
});
