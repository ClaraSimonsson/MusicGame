import {
  addTeam,
  continueTurn,
  createRoomState,
  getPublicRoomState,
  revealSeedSong,
  restartGame,
  secureStreak,
  startTurn,
  submitPlacement,
  updateSongYear,
} from './roomState';

const song = (id, year) => ({
  id,
  title: `Song ${id}`,
  artist: `Artist ${id}`,
  year,
});

function roomWithSeed(cardsToWin = 10) {
  let room = createRoomState({ id: 'room-1', cardsToWin });
  room = addTeam(room, { id: 'team-a', name: 'Team A' });
  room = addTeam(room, { id: 'team-b', name: 'Team B' });
  room = revealSeedSong(room, song('seed-a', 1980));
  return revealSeedSong(room, song('seed-b', 1981));
}

test('the answer stays private until a placement is submitted', () => {
  const room = startTurn(roomWithSeed(), song('hidden', 1990));

  expect(room.currentSong.title).toBe('Song hidden');
  expect(getPublicRoomState(room)).not.toHaveProperty('currentSong');
  expect(getPublicRoomState(room).result).toBeNull();

  const revealed = submitPlacement(room, { teamId: 'team-a', insertionIndex: 1 });
  expect(getPublicRoomState(revealed).result.song.title).toBe('Song hidden');
});

test('a single team can start a game and take a turn', () => {
  let room = createRoomState({ id: 'room-1' });
  room = addTeam(room, { id: 'team-a', name: 'Team A' });
  room = revealSeedSong(room, song('seed', 1980));
  expect(room.phase).toBe('ready');

  room = startTurn(room, song('first', 1990));
  room = submitPlacement(room, { teamId: 'team-a', insertionIndex: 1 });
  room = secureStreak(room);

  expect(room.teams).toHaveLength(1);
  expect(room.activeTeamId).toBe('team-a');
  expect(room.phase).toBe('result');
});

test('each team receives a distinct starting year before play begins', () => {
  let room = createRoomState({ id: 'room-1' });
  room = addTeam(room, { id: 'team-a', name: 'Team A' });
  room = addTeam(room, { id: 'team-b', name: 'Team B' });
  room = revealSeedSong(room, song('seed-a', 1980));

  expect(room.phase).toBe('lobby');
  expect(room.activeTeamId).toBeNull();
  expect(room.teams.map(team => team.timeline[0]?.year)).toEqual([1980, undefined]);
  expect(() => revealSeedSong(room, song('same-year', 1980)))
    .toThrow(/different release year/i);

  room = revealSeedSong(room, song('seed-b', 1981));
  expect(room.phase).toBe('ready');
  expect(room.teams.map(team => team.timeline[0].year)).toEqual([1980, 1981]);
  expect(() => updateSongYear(room, { songId: 'seed-b', year: 1980 }))
    .toThrow(/different release year/i);
});

test('teams cannot join after the opening round has started', () => {
  let room = createRoomState({ id: 'room-1' });
  room = addTeam(room, { id: 'team-a', name: 'Team A' });
  room = addTeam(room, { id: 'team-b', name: 'Team B' });
  room = revealSeedSong(room, song('seed-a', 1980));

  expect(room.phase).toBe('lobby');
  expect(() => addTeam(room, { id: 'team-c', name: 'Team C' }))
    .toThrow(/before the seed song/i);
  expect(room.teams).toHaveLength(2);
});

test('correct placements build a streak; securing commits it and ends the turn', () => {
  let room = startTurn(roomWithSeed(), song('first', 1990));
  room = submitPlacement(room, { teamId: 'team-a', insertionIndex: 1 });
  room = continueTurn(room, song('second', 1985));
  room = submitPlacement(room, { teamId: 'team-a', insertionIndex: 1 });

  expect(room.teams[0].timeline.map(card => card.year)).toEqual([1980, 1985, 1990]);
  expect(room.teams[0].timeline.filter(card => !card.secured)).toHaveLength(2);

  room = secureStreak(room);
  expect(room.teams[0].timeline.every(card => card.secured)).toBe(true);
  expect(room.activeTeamId).toBe('team-b');
});

test('an incorrect placement reveals the answer, discards the streak, and passes the turn', () => {
  let room = startTurn(roomWithSeed(), song('first', 1990));
  room = submitPlacement(room, { teamId: 'team-a', insertionIndex: 1 });
  room = continueTurn(room, song('wrong', 1970));
  room = submitPlacement(room, { teamId: 'team-a', insertionIndex: 2 });

  expect(room.result.correct).toBe(false);
  expect(room.result.song.id).toBe('wrong');
  expect(room.result.lostStreak.map(card => card.id)).toEqual(['first']);
  expect(room.teams[0].timeline.map(card => card.id)).toEqual(['seed-a']);
  expect(room.activeTeamId).toBe('team-b');
});

test('equal-year cards can be placed adjacent to one another', () => {
  let room = startTurn(roomWithSeed(), song('same-year', 1980));
  room = submitPlacement(room, { teamId: 'team-a', insertionIndex: 0 });

  expect(room.result.correct).toBe(true);
  expect(room.teams[0].timeline.map(card => card.year)).toEqual([1980, 1980]);
});

test('the seed does not count toward the host-selected win target', () => {
  let room = startTurn(roomWithSeed(2), song('winner', 1990));
  room = submitPlacement(room, { teamId: 'team-a', insertionIndex: 1 });
  room = secureStreak(room);

  expect(room.phase).toBe('result');
  expect(room.winnerTeamId).toBeNull();
  room = startTurn(room, song('winner-two', 2000));
  room = submitPlacement(room, { teamId: 'team-b', insertionIndex: 1 });
  room = secureStreak(room);

  expect(room.phase).toBe('result');
  expect(room.winnerTeamId).toBeNull();
  room = startTurn(room, song('winner-three', 2000));
  room = submitPlacement(room, { teamId: 'team-a', insertionIndex: 2 });
  room = secureStreak(room);

  expect(room.phase).toBe('finished');
  expect(room.winnerTeamId).toBe('team-a');
});

test('correcting an unbanked release year re-evaluates the placement', () => {
  let room = startTurn(roomWithSeed(), song('guess', 1990));
  room = submitPlacement(room, { teamId: 'team-a', insertionIndex: 1 });
  room = updateSongYear(room, { songId: 'guess', year: 1970 });

  expect(room.result.correct).toBe(false);
  expect(room.result.turnEnded).toBe(true);
  expect(room.result.song.year).toBe(1970);
  expect(room.result.song.yearSource).toBe('host-override');
  expect(room.teams[0].timeline.map(card => card.id)).toEqual(['seed-a']);
  expect(room.activeTeamId).toBe('team-b');
});

test('correcting a secured song updates its year without changing the result', () => {
  let room = startTurn(roomWithSeed(1), song('winner', 1990));
  room = submitPlacement(room, { teamId: 'team-a', insertionIndex: 1 });
  room = secureStreak(room);
  room = updateSongYear(room, { songId: 'winner', year: 1985 });

  expect(room.phase).toBe('finished');
  expect(room.winnerTeamId).toBe('team-a');
  expect(room.result.correct).toBe(true);
  expect(room.teams[0].timeline.map(card => card.year)).toEqual([1980, 1985]);
});

test('restarting keeps teams and played songs while resetting the game target', () => {
  let room = startTurn(roomWithSeed(1), song('winner', 1990));
  room = submitPlacement(room, { teamId: 'team-a', insertionIndex: 1 });
  room = secureStreak(room);
  const playedSongIds = [...room.playedSongIds];

  room = restartGame(room, 5);
  expect(room.phase).toBe('lobby');
  expect(room.cardsToWin).toBe(5);
  expect(room.teams.map(team => team.id)).toEqual(['team-a', 'team-b']);
  expect(room.teams.every(team => team.timeline.length === 0)).toBe(true);
  expect(room.playedSongIds).toEqual(playedSongIds);
});
