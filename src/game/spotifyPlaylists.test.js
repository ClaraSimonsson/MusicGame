import { describe, expect, it, vi } from 'vitest';
import {
  getSpotifyPlaylistDetails,
  getMixedPlaylistTrackUris,
  getSpotifyPlaylistTrackUris,
  parseSpotifyPlaylistId,
  searchSpotifyPlaylists,
} from './spotifyPlaylists.js';

describe('searchSpotifyPlaylists', () => {
  it('searches Spotify for playlists and returns selectable playlist details', async () => {
    const request = vi.fn().mockResolvedValue(Response.json({
      playlists: {
        items: [
          {
            id: 'playlist-1',
            uri: 'spotify:playlist:playlist-1',
            name: 'Road Trip',
            owner: { display_name: 'Listener' },
            images: [{ url: 'https://example.com/cover.jpg' }],
          },
          null,
        ],
      },
    }));

    await expect(searchSpotifyPlaylists('  road trip  ', 'token', { request }))
      .resolves.toEqual([{
        id: 'playlist-1',
        uri: 'spotify:playlist:playlist-1',
        name: 'Road Trip',
        owner: 'Listener',
        imageUrl: 'https://example.com/cover.jpg',
      }]);

    const url = new URL(request.mock.calls[0][0]);
    expect(url.origin + url.pathname).toBe('https://api.spotify.com/v1/search');
    expect(url.searchParams.get('q')).toBe('road trip');
    expect(url.searchParams.get('type')).toBe('playlist');
    expect(request.mock.calls[0][1].headers.Authorization).toBe('Bearer token');
  });

  it('does not make a request for a blank query', async () => {
    const request = vi.fn();

    await expect(searchSpotifyPlaylists('  ', 'token', { request })).resolves.toEqual([]);

    expect(request).not.toHaveBeenCalled();
  });
});

describe('getSpotifyPlaylistTrackUris', () => {
  it('filters unavailable, local, non-track, and duplicate playlist items', async () => {
    const request = vi.fn().mockResolvedValue(Response.json({
      limit: 50,
      offset: 0,
      total: 6,
      next: null,
      items: [
        { item: { type: 'track', uri: 'spotify:track:one' } },
        { item: { type: 'track', uri: 'spotify:track:one' } },
        { is_local: true, item: { type: 'track', uri: 'spotify:track:local' } },
        { item: { type: 'episode', uri: 'spotify:episode:episode' } },
        { item: { type: 'track', uri: 'spotify:track:unavailable', is_playable: false } },
        { item: null },
      ],
    }));

    await expect(getSpotifyPlaylistTrackUris('playlist id', 'token', { request }))
      .resolves.toEqual(['spotify:track:one']);

    const url = new URL(request.mock.calls[0][0]);
    expect(url.pathname).toBe('/v1/playlists/playlist%20id/items');
    expect(url.searchParams.get('limit')).toBe('50');
  });

  it('surfaces private playlist permission errors with reconnect guidance', async () => {
    const request = vi.fn().mockResolvedValue(new Response(null, { status: 403 }));

    await expect(getSpotifyPlaylistTrackUris('private', 'token', { request }))
      .rejects.toThrow(/Reconnect Spotify and approve playlist permissions/);
  });
});

describe('parseSpotifyPlaylistId and getSpotifyPlaylistDetails', () => {
  it('accepts Spotify playlist links and URIs without accepting other URLs', async () => {
    expect(parseSpotifyPlaylistId('spotify:playlist:playlist123')).toBe('playlist123');
    expect(parseSpotifyPlaylistId(
      'https://open.spotify.com/playlist/playlist123?si=share-token'
    )).toBe('playlist123');
    expect(parseSpotifyPlaylistId('https://example.com/playlist/playlist123')).toBeNull();

    const request = vi.fn().mockResolvedValue(Response.json({
      id: 'playlist123',
      name: 'Private party mix',
      owner: { display_name: 'Listener' },
      images: [],
    }));
    await expect(getSpotifyPlaylistDetails('playlist123', 'token', { request }))
      .resolves.toEqual({
        id: 'playlist123',
        uri: 'spotify:playlist:playlist123',
        name: 'Private party mix',
        owner: 'Listener',
        imageUrl: '',
      });
    expect(request.mock.calls[0][0]).toContain('/playlists/playlist123?');
  });
});

describe('getMixedPlaylistTrackUris', () => {
  it('merges tracks from two playlists, removes duplicates, and shuffles them', async () => {
    const request = vi.fn(url => {
      const playlistId = new URL(url).pathname.split('/')[3];
      return Promise.resolve(Response.json({
        limit: 50,
        offset: 0,
        total: 2,
        next: null,
        items: playlistId === 'first'
          ? [
            { item: { type: 'track', uri: 'spotify:track:a' } },
            { item: { type: 'track', uri: 'spotify:track:shared' } },
          ]
          : [
            { item: { type: 'track', uri: 'spotify:track:b' } },
            { item: { type: 'track', uri: 'spotify:track:shared' } },
          ],
      }));
    });

    const tracks = await getMixedPlaylistTrackUris(
      [{ id: 'first' }, { id: 'second' }],
      'token',
      { request, random: () => 0 }
    );

    expect(tracks).toEqual([
      'spotify:track:shared',
      'spotify:track:b',
      'spotify:track:a',
    ]);
    expect(request).toHaveBeenCalledTimes(2);
  });
});
