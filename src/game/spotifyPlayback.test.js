import { describe, expect, it, vi } from 'vitest';
import {
  didPlaybackAdvance,
  playbackSnapshot,
  startSpotifyPlaylist,
} from './spotifyPlayback.js';

describe('startSpotifyPlaylist', () => {
  it('starts and shuffles the browser player without polling the device list', async () => {
    const request = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));

    await startSpotifyPlaylist({
      accessToken: 'token',
      deviceId: 'browser-device',
      playlistUri: 'spotify:playlist:playlist-id',
      request,
    });

    expect(request.mock.calls.map(([url, options]) => [url, options?.method])).toEqual([
      ['https://api.spotify.com/v1/me/player/play?device_id=browser-device', 'PUT'],
      ['https://api.spotify.com/v1/me/player/shuffle?state=true&device_id=browser-device', 'PUT'],
    ]);
    expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({
      context_uri: 'spotify:playlist:playlist-id',
    });
  });

  it('retries a transient 404 while the browser player becomes active', async () => {
    const request = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));

    await startSpotifyPlaylist({
      accessToken: 'token',
      deviceId: 'browser-device',
      playlistUri: 'spotify:playlist:playlist-id',
      request,
      delay: vi.fn().mockResolvedValue(),
    });

    expect(request.mock.calls.map(([url]) => url)).toEqual([
      'https://api.spotify.com/v1/me/player/play?device_id=browser-device',
      'https://api.spotify.com/v1/me/player/play?device_id=browser-device',
      'https://api.spotify.com/v1/me/player/shuffle?state=true&device_id=browser-device',
    ]);
  });

  it('starts a shuffled list of tracks from multiple playlists without re-shuffling it', async () => {
    const trackUris = ['spotify:track:one', 'spotify:track:two'];
    const request = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));

    await startSpotifyPlaylist({
      accessToken: 'token',
      deviceId: 'browser-device',
      trackUris,
      request,
    });

    expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({ uris: trackUris });
    expect(request.mock.calls[1][0]).toBe(
      'https://api.spotify.com/v1/me/player/shuffle?state=false&device_id=browser-device'
    );
  });

  it('refreshes an expired token and retries the failed request once', async () => {
    const request = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const refreshAccessToken = vi.fn().mockResolvedValue('fresh-token');

    await startSpotifyPlaylist({
      accessToken: 'expired-token',
      deviceId: 'browser-device',
      playlistUri: 'spotify:playlist:playlist-id',
      request,
      refreshAccessToken,
    });

    expect(refreshAccessToken).toHaveBeenCalledOnce();
    expect(request.mock.calls[0][1].headers.Authorization).toBe('Bearer expired-token');
    expect(request.mock.calls[1][1].headers.Authorization).toBe('Bearer fresh-token');
  });
});

describe('didPlaybackAdvance', () => {
  const state = (id, position, nextIds = [], uid = undefined, contextUri) => ({
    context: { uri: contextUri },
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

  it('ignores a stale track outside the expected playback context', () => {
    const playlistUri = 'spotify:playlist:game';
    const stale = state('currently-playing', 12_000, [], 'stale-entry', 'spotify:album:old');
    const playlistTrack = state('playlist-track', 0, [], 'playlist-entry', playlistUri);

    expect(didPlaybackAdvance(null, stale, playlistUri)).toBe(false);
    expect(didPlaybackAdvance(playbackSnapshot(stale), playlistTrack, playlistUri)).toBe(true);
  });
});
