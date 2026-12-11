import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from './App';
import { connectRoom, createRoom, getRoomState } from './game/roomApi';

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
  connectRoom.mockReturnValue({ close: vi.fn() });
  createRoom.mockResolvedValue({
    code: 'ROOM1234',
    hostToken: 'host-token',
    state: lobbyState,
  });
  getRoomState.mockResolvedValue({ state: lobbyState, pendingHostAction: null });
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
});
