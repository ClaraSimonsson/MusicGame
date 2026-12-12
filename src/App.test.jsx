import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from './App';
import { connectRoom, createRoom, getRoomState, roomAction } from './game/roomApi';
import { getSpotifyAccessToken, startSpotifyLogin } from './game/spotifyAuth';

vi.mock('./game/roomApi', () => ({
  connectRoom: vi.fn(),
  createRoom: vi.fn(),
  getRoomState: vi.fn(),
  joinRoom: vi.fn(),
  roomAction: vi.fn(),
}));

vi.mock('./game/spotifyAuth', () => ({
  completeSpotifyLogin: vi.fn().mockResolvedValue(null),
  getSpotifyAccessToken: vi.fn().mockResolvedValue(null),
  startSpotifyLogin: vi.fn(),
}));

vi.mock('./game/spotifyCatalog', () => ({
  getSpotifyTrackRelease: vi.fn().mockResolvedValue({
    year: 1990,
    yearSource: 'spotify-album',
  }),
}));

const lobbyState = {
  id: 'ROOM1234',
  cardsToWin: 10,
  phase: 'lobby',
  teams: [],
  activeTeamId: null,
  result: null,
  winnerTeamId: null,
  seedSong: null,
};

const readyState = {
  ...lobbyState,
  phase: 'ready',
  activeTeamId: 'team-a',
  seedSong: { id: 'seed', title: 'Seed', artist: 'Artist', year: 1980 },
  teams: [{
    id: 'team-a',
    name: 'Team A',
    timeline: [{ id: 'seed', title: 'Seed', artist: 'Artist', year: 1980, secured: true, seed: true }],
  }],
};

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  roomAction.mockReset();
  getSpotifyAccessToken.mockResolvedValue(null);
  connectRoom.mockReturnValue({ close: vi.fn() });
  createRoom.mockResolvedValue({
    code: 'ROOM1234',
    hostToken: 'host-token',
    state: lobbyState,
  });
  getRoomState.mockResolvedValue({ state: lobbyState, pendingHostAction: null });
});

afterEach(() => {
  delete window.Spotify;
  vi.unstubAllGlobals();
});

test('clears an expired remembered room and returns to room setup', async () => {
  localStorage.setItem('music-game-room', JSON.stringify({
    code: 'ROOM1234',
    token: 'expired-token',
    role: 'team',
    teamId: 'team-a',
  }));
  const error = new Error('Room not found.');
  error.status = 404;
  getRoomState.mockRejectedValue(error);

  render(<App />);

  expect(await screen.findByRole('button', { name: 'Create room' })).toBeInTheDocument();
  expect(localStorage.getItem('music-game-room')).toBeNull();
  expect(screen.getByRole('alert')).toHaveTextContent(/room has expired/i);
});

test('host can close the room for all participants', async () => {
  const user = userEvent.setup();
  localStorage.setItem('music-game-room', JSON.stringify({
    code: 'ROOM1234',
    token: 'host-token',
    role: 'host',
  }));
  getRoomState.mockResolvedValue({ state: lobbyState, pendingHostAction: null });
  roomAction.mockResolvedValue({ ended: true });

  render(<App />);

  await user.click(await screen.findByRole('button', { name: 'End room' }));
  expect(screen.getByRole('alertdialog')).toHaveTextContent(/closes the room and disconnects all teams/i);
  await user.click(screen.getByRole('button', { name: 'End room for everyone' }));

  expect(await screen.findByRole('button', { name: 'Create room' })).toBeInTheDocument();
  expect(roomAction).toHaveBeenCalledWith('ROOM1234', 'host-token', 'end');
  expect(localStorage.getItem('music-game-room')).toBeNull();
  expect(screen.getByRole('alert')).toHaveTextContent(/host ended this room/i);
});

test('connected teams return to setup when the host ends their room', async () => {
  localStorage.setItem('music-game-room', JSON.stringify({
    code: 'ROOM1234',
    token: 'team-token',
    role: 'team',
    teamId: 'team-a',
  }));
  getRoomState.mockResolvedValue({
    state: {
      ...lobbyState,
      teams: [{ id: 'team-a', name: 'Team A', timeline: [] }],
    },
    pendingHostAction: null,
  });

  render(<App />);
  await waitFor(() => expect(connectRoom).toHaveBeenCalled());
  const onMessage = connectRoom.mock.calls.at(-1)[2];
  act(() => onMessage({ type: 'room-closed' }));

  expect(await screen.findByRole('button', { name: 'Create room' })).toBeInTheDocument();
  expect(localStorage.getItem('music-game-room')).toBeNull();
  expect(screen.getByRole('alert')).toHaveTextContent(/host ended this room/i);
});

test('renders room setup', () => {
  render(<App />);
  expect(screen.getByRole('heading', { name: /guess your music timeline/i })).toBeInTheDocument();
});

test('shows confetti when inviting teams and when the seed round starts', async () => {
  const user = userEvent.setup();
  render(<App />);

  await user.click(screen.getByRole('button', { name: 'Create room' }));
  await waitFor(() => expect(connectRoom).toHaveBeenCalled());
  const burst = screen.getByTestId('confetti-burst');
  expect(burst).toHaveAttribute('data-celebration', '1');

  const onMessage = connectRoom.mock.calls.at(-1)[2];
  act(() => onMessage({ type: 'state', state: readyState, pendingHostAction: null }));

  expect(await screen.findByTestId('confetti-burst')).toHaveAttribute('data-celebration', '2');
  expect(screen.getByTestId('confetti-burst')).not.toHaveClass('continuous');
});

test('lobby confetti keeps running until each team has an opening song', async () => {
  const user = userEvent.setup();
  render(<App />);
  await user.click(screen.getByRole('button', { name: 'Create room' }));

  expect(await screen.findByTestId('confetti-burst')).toHaveClass('continuous');
  const onMessage = connectRoom.mock.calls.at(-1)[2];
  act(() => onMessage({ type: 'state', state: readyState, pendingHostAction: null }));

  await waitFor(() => expect(screen.getByTestId('confetti-burst')).not.toHaveClass('continuous'));
});

test('host can correct a revealed year and restart in the same room', async () => {
  const user = userEvent.setup();
  const finishedState = {
    ...lobbyState,
    phase: 'finished',
    cardsToWin: 1,
    winnerTeamId: 'team-a',
    teams: [{
      id: 'team-a',
      name: 'Team A',
      timeline: [
        { id: 'seed', title: 'Seed', artist: 'Artist', year: 1980, secured: true, seed: true },
        { id: 'winner', title: 'Winner', artist: 'Artist', year: 1990, secured: true, seed: false },
      ],
    }],
    result: {
      teamId: 'team-a',
      correct: true,
      song: { id: 'winner', title: 'Winner', artist: 'Artist', year: 1990 },
      lostStreak: [],
      turnEnded: true,
      secured: true,
    },
  };
  localStorage.setItem('music-game-room', JSON.stringify({
    code: 'ROOM1234',
    token: 'host-token',
    role: 'host',
  }));
  getRoomState.mockResolvedValue({ state: finishedState, pendingHostAction: null });
  roomAction.mockImplementation(async (code, token, action, body) => ({
    state: action === 'restart'
      ? { ...lobbyState, cardsToWin: Number(body.cardsToWin) }
      : finishedState,
  }));

  render(<App />);

  const yearInput = await screen.findByRole('spinbutton', { name: 'Correct release year' });
  await user.clear(yearInput);
  await user.type(yearInput, '1991');
  await user.click(screen.getByRole('button', { name: 'Update year' }));
  await waitFor(() => expect(roomAction).toHaveBeenCalledWith(
    'ROOM1234',
    'host-token',
    'year',
    { songId: 'winner', year: 1991 }
  ));

  const targetInput = screen.getByRole('spinbutton', { name: 'Cards needed to win the next game' });
  await user.clear(targetInput);
  await user.type(targetInput, '3');
  await user.click(screen.getByRole('button', { name: 'Restart game in this room' }));
  await waitFor(() => expect(roomAction).toHaveBeenCalledWith(
    'ROOM1234',
    'host-token',
    'restart',
    { cardsToWin: 3 }
  ));
});

test('host searches and selects an additional playlist for a two-playlist mix', async () => {
  const user = userEvent.setup();
  const request = vi.fn().mockResolvedValue(Response.json({
    playlists: {
      items: [{
        id: 'playlist-two',
        uri: 'spotify:playlist:playlist-two',
        name: 'Road Songs',
        owner: { display_name: 'Listener' },
        images: [],
      }],
    },
  }));
  vi.stubGlobal('fetch', request);
  getSpotifyAccessToken.mockResolvedValue('spotify-token');
  localStorage.setItem('music-game-room', JSON.stringify({
    code: 'ROOM1234',
    token: 'host-token',
    role: 'host',
  }));
  getRoomState.mockResolvedValue({ state: lobbyState, pendingHostAction: null });

  render(<App />);

  expect(await screen.findByRole('heading', { name: 'Choose game playlists' })).toBeInTheDocument();
  expect(screen.getByText('Selected (1/2)')).toBeInTheDocument();
  await user.type(
    screen.getByRole('searchbox', { name: 'Search public playlists or paste a Spotify playlist link' }),
    'road'
  );

  const addButton = await screen.findByRole('button', { name: 'Add' });
  await user.click(addButton);

  expect(screen.getByText('Selected (2/2)')).toBeInTheDocument();
  expect(screen.getAllByText('Road Songs')).toHaveLength(2);
  const searchUrl = new URL(request.mock.calls[0][0]);
  expect(searchUrl.searchParams.get('q')).toBe('road');
  expect(searchUrl.searchParams.get('type')).toBe('playlist');
  expect(JSON.parse(localStorage.getItem('music-game-playlists:ROOM1234'))).toHaveLength(2);
});

test('host starts playback from a shuffled combination of two selected playlists', async () => {
  const user = userEvent.setup();
  const listeners = {};
  const trackUri = uri => ({
    id: uri.split(':').at(-1),
    name: uri.split(':').at(-1),
    artists: [{ name: 'Artist' }],
    uri,
  });
  let currentPlayback = null;
  const request = vi.fn((url, options) => {
    if (url.includes('/playlists/first/items')) {
      return Promise.resolve(Response.json({
        limit: 50,
        total: 2,
        next: null,
        items: [
          { item: { type: 'track', uri: 'spotify:track:first-a' } },
          { item: { type: 'track', uri: 'spotify:track:shared' } },
        ],
      }));
    }
    if (url.includes('/playlists/second/items')) {
      return Promise.resolve(Response.json({
        limit: 50,
        total: 2,
        next: null,
        items: [
          { item: { type: 'track', uri: 'spotify:track:second-b' } },
          { item: { type: 'track', uri: 'spotify:track:shared' } },
        ],
      }));
    }
    if (url.includes('/me/player/play?device_id=')) {
      const { uris } = JSON.parse(options.body);
      currentPlayback = {
        context: {},
        position: 0,
        track_window: {
          current_track: trackUri(uris[0]),
          next_tracks: uris.slice(1).map(trackUri),
        },
      };
    }
    return Promise.resolve(new Response(null, { status: 204 }));
  });
  vi.stubGlobal('fetch', request);
  window.Spotify = {
    Player: class {
      addListener(event, callback) {
        listeners[event] = callback;
      }

      connect() {
        listeners.ready({ device_id: 'device-1' });
        return Promise.resolve(true);
      }

      getCurrentState() {
        return Promise.resolve(currentPlayback);
      }

      activateElement() {
        return Promise.resolve();
      }

      disconnect() {}
    },
  };
  getSpotifyAccessToken.mockResolvedValue('spotify-token');
  roomAction.mockResolvedValue({ state: readyState });
  localStorage.setItem('music-game-room', JSON.stringify({
    code: 'ROOM1234',
    token: 'host-token',
    role: 'host',
  }));
  localStorage.setItem('music-game-playlists:ROOM1234', JSON.stringify([
    { id: 'first', uri: 'spotify:playlist:first', name: 'First mix' },
    { id: 'second', uri: 'spotify:playlist:second', name: 'Second mix' },
  ]));
  getRoomState.mockResolvedValue({
    state: {
      ...lobbyState,
      teams: [{ id: 'team-a', name: 'Team A', timeline: [] }],
    },
    pendingHostAction: null,
  });

  render(<App />);

  await user.click(await screen.findByRole('button', { name: 'Connect browser player' }));
  const startButton = await screen.findByRole('button', { name: 'Start opening song for Team A' });
  await waitFor(() => expect(startButton).toBeEnabled());
  await user.click(startButton);

  await waitFor(() => expect(roomAction).toHaveBeenCalledWith(
    'ROOM1234',
    'host-token',
    'seed',
    expect.objectContaining({ song: expect.objectContaining({ id: currentPlayback.track_window.current_track.id }) })
  ));
  const playCall = request.mock.calls.find(([url]) => url.includes('/me/player/play?device_id='));
  expect(JSON.parse(playCall[1].body).uris).toHaveLength(3);
  expect(request.mock.calls.some(([url]) => url.includes('/shuffle?state=false'))).toBe(true);
});

test('host starts the browser player and skips tracks rejected as duplicates', async () => {
  const user = userEvent.setup();
  const listeners = {};
  const playerCreated = vi.fn();
  const playerConnect = vi.fn();
  const playerNextTrack = vi.fn();
  const playerPlayback = (
    id,
    uid,
    contextUri = 'spotify:playlist:6AkPSXrefOXADb7onndgvp'
  ) => ({
    context: { uri: contextUri },
    position: 0,
    track_window: {
      current_track: {
        id,
        uid,
        name: id,
        artists: [{ name: 'Artist' }],
        uri: `spotify:track:${id}`,
      },
      next_tracks: [],
    },
  });
  const duplicateTrack = playerPlayback('duplicate-track', 'entry-1');
  const nextTrackState = playerPlayback('playlist-track', 'entry-2');
  let currentPlayback = playerPlayback(
    'unrelated-track',
    'unrelated-entry',
    'spotify:album:unrelated'
  );
  let returnStaleState = false;
  const request = vi.fn(url => {
    if (url.endsWith('/me/player/devices')) {
      return Promise.resolve(Response.json({ devices: [{ id: 'device-1' }] }));
    }
    if (url.includes('/me/player/play?device_id=')) {
      currentPlayback = duplicateTrack;
      return Promise.resolve(new Response(null, { status: 204 }));
    }
    return Promise.resolve(new Response(null, { status: 204 }));
  });
  vi.stubGlobal('fetch', request);
  window.Spotify = {
    Player: class {
      constructor() {
        playerCreated();
      }

      addListener(event, callback) {
        listeners[event] = callback;
      }

      connect() {
        playerConnect();
        listeners.ready({ device_id: 'device-1' });
        return Promise.resolve(true);
      }

      getCurrentState() {
        if (returnStaleState) {
          returnStaleState = false;
          return Promise.resolve(duplicateTrack);
        }
        return Promise.resolve(currentPlayback);
      }

      nextTrack() {
        playerNextTrack();
        currentPlayback = nextTrackState;
        returnStaleState = true;
        setTimeout(() => listeners.player_state_changed(currentPlayback), 0);
        return Promise.resolve();
      }

      activateElement() {
        return Promise.resolve();
      }

      pause() {
        return Promise.resolve();
      }

      resume() {
        return Promise.resolve();
      }

      disconnect() {}
    },
  };
  getSpotifyAccessToken.mockResolvedValue('spotify-token');
  roomAction
    .mockRejectedValueOnce(Object.assign(
      new Error('This song was already played in a room during the last 24 hours.'),
      { status: 409 }
    ))
    .mockResolvedValueOnce({ state: readyState });
  localStorage.setItem('music-game-room', JSON.stringify({
    code: 'ROOM1234',
    token: 'host-token',
    role: 'host',
  }));
  getRoomState.mockResolvedValue({
    state: {
      ...lobbyState,
      teams: [{ id: 'team-a', name: 'Team A', timeline: [] }],
    },
    pendingHostAction: null,
  });

  render(<App />);

  expect(await screen.findByRole('heading', { name: 'Choose game playlists' })).toBeInTheDocument();
  expect(screen.getByText(/no separate spotify app needs to be active/i))
    .toBeInTheDocument();
  expect(request).not.toHaveBeenCalled();
  expect(playerCreated).not.toHaveBeenCalled();

  await user.click(screen.getByRole('button', { name: 'Connect browser player' }));
  await waitFor(() => expect(playerConnect).toHaveBeenCalled());
  expect(request).not.toHaveBeenCalled();
  expect(playerCreated).toHaveBeenCalledOnce();

  const startButton = await screen.findByRole('button', { name: 'Start opening song for Team A' });
  await waitFor(() => expect(startButton).toBeEnabled());
  await user.click(startButton);
  await waitFor(() => expect(roomAction).toHaveBeenCalledWith(
    'ROOM1234',
    'host-token',
    'seed',
    {
      song: {
        id: 'playlist-track',
        title: 'playlist-track',
        artist: 'Artist',
        spotifyUri: 'spotify:track:playlist-track',
        year: 1990,
        yearSource: 'spotify-album',
      },
    }
  ));
  expect(roomAction).toHaveBeenCalledTimes(2);
  expect(roomAction.mock.calls[0][3].song.id).toBe('duplicate-track');
  expect(playerNextTrack).toHaveBeenCalledOnce();
  expect(request.mock.calls.map(([url, options]) => [url, options?.method])).toEqual([
    ['https://api.spotify.com/v1/me/player/play?device_id=device-1', 'PUT'],
    ['https://api.spotify.com/v1/me/player/shuffle?state=true&device_id=device-1', 'PUT'],
  ]);
  expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({
    context_uri: 'spotify:playlist:6AkPSXrefOXADb7onndgvp',
  });
});

test('host can reconnect Spotify directly from a playback authorization error', async () => {
  const user = userEvent.setup();
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 401 })));
  window.Spotify = {
    Player: class {
      listeners = {};

      addListener(event, callback) {
        this.listeners[event] = callback;
      }

      connect() {
        this.listeners.ready({ device_id: 'device-1' });
        return Promise.resolve(true);
      }

      getCurrentState() {
        return Promise.resolve(null);
      }

      disconnect() {}
    },
  };
  startSpotifyLogin.mockResolvedValue(undefined);
  getSpotifyAccessToken.mockImplementation(({ forceRefresh } = {}) =>
    Promise.resolve(forceRefresh ? null : 'expired-token')
  );
  localStorage.setItem('music-game-room', JSON.stringify({
    code: 'ROOM1234',
    token: 'host-token',
    role: 'host',
  }));
  getRoomState.mockResolvedValue({
    state: {
      ...lobbyState,
      teams: [{ id: 'team-a', name: 'Team A', timeline: [] }],
    },
    pendingHostAction: null,
  });

  render(<App />);

  await user.click(await screen.findByRole('button', { name: 'Connect browser player' }));
  const startButton = await screen.findByRole('button', { name: 'Start opening song for Team A' });
  await waitFor(() => expect(startButton).toBeEnabled());
  await user.click(startButton);
  expect(await screen.findByRole('alert')).toHaveTextContent(/Reconnect Spotify/);

  await user.click(screen.getByRole('button', { name: 'Reconnect Spotify' }));
  expect(startSpotifyLogin).toHaveBeenCalledOnce();
});

test('team overview shows opponent timelines and styles the team seed card', async () => {
  const state = {
    ...readyState,
    teams: [
      ...readyState.teams,
      {
        id: 'team-b',
        name: 'Team B',
        timeline: [{ id: 'seed-b', title: 'Other seed', artist: 'Artist', year: 1981, secured: true, seed: true }],
      },
    ],
  };
  localStorage.setItem('music-game-room', JSON.stringify({
    code: 'ROOM1234',
    token: 'team-token',
    role: 'team',
    teamId: 'team-a',
  }));
  getRoomState.mockResolvedValue({ state, pendingHostAction: null });

  const { container } = render(<App />);

  const overview = await screen.findByRole('heading', { name: 'Opponent timelines' });
  expect(overview).toBeInTheDocument();
  expect(overview.closest('.scoreboard').querySelector('.scoreboard-heading strong'))
    .toHaveTextContent('Team B');
  expect(within(overview.closest('.scoreboard')).queryByText('Team A')).not.toBeInTheDocument();
  expect(container.querySelector('.song-card.seed')).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Team timelines' })).not.toBeInTheDocument();
});
