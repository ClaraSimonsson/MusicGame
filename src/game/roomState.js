function validateSong(song) {
  if (
    !song ||
    typeof song.id !== 'string' ||
    typeof song.title !== 'string' ||
    typeof song.artist !== 'string' ||
    !Number.isInteger(song.year) ||
    song.year < 1
  ) {
    throw new Error('A song needs an id, title, artist, and release year.');
  }
}

function copyTeam(team) {
  return {
    ...team,
    timeline: team.timeline.map(card => ({ ...card })),
  };
}

function copyRoom(room) {
  return {
    ...room,
    seedSong: room.seedSong ? { ...room.seedSong } : null,
    currentSong: room.currentSong ? { ...room.currentSong } : null,
    result: room.result
      ? {
          ...room.result,
          song: { ...room.result.song },
          lostStreak: room.result.lostStreak.map(card => ({ ...card })),
          timelineBefore: room.result.timelineBefore?.map(card => ({ ...card })),
        }
      : null,
    teams: room.teams.map(copyTeam),
    playedSongIds: [...room.playedSongIds],
  };
}

function nextTeamId(room, teamId) {
  const index = room.teams.findIndex(team => team.id === teamId);
  return room.teams[(index + 1) % room.teams.length].id;
}

function assertUnusedSong(room, song) {
  validateSong(song);
  if (room.playedSongIds.includes(song.id)) {
    throw new Error('A song cannot be played twice in the same room.');
  }
}

export function createRoomState({ id, cardsToWin = 10 }) {
  if (typeof id !== 'string' || id.length === 0) {
    throw new Error('A room needs an id.');
  }
  if (!Number.isInteger(cardsToWin) || cardsToWin < 1) {
    throw new Error('The winning target must be at least one earned card.');
  }

  return {
    id,
    cardsToWin,
    phase: 'lobby',
    teams: [],
    seedSong: null,
    currentSong: null,
    activeTeamId: null,
    result: null,
    winnerTeamId: null,
    playedSongIds: [],
  };
}

export function addTeam(room, { id, name }) {
  if (room.phase !== 'lobby' || room.teams.some(team => team.timeline.some(card => card.seed))) {
    throw new Error('Teams can only join before the seed song is revealed.');
  }
  if (typeof id !== 'string' || id.length === 0 || room.teams.some(team => team.id === id)) {
    throw new Error('Team ids must be unique and non-empty.');
  }
  if (typeof name !== 'string' || name.trim().length === 0) {
    throw new Error('A team needs a name.');
  }

  return {
    ...copyRoom(room),
    teams: [...room.teams, { id, name: name.trim(), timeline: [] }],
  };
}

export function revealSeedSong(room, song) {
  if (room.phase !== 'lobby' || room.teams.length < 1) {
    throw new Error('At least one team must join before the seed song.');
  }
  assertUnusedSong(room, song);
  if (room.teams.some(team => team.timeline.some(card => card.seed && card.year === song.year))) {
    throw new Error("Each team's starting song must have a different release year.");
  }

  const team = room.teams.find(candidate => !candidate.timeline.some(card => card.seed));
  if (!team) throw new Error('Every team already has a starting song.');
  const allTeamsSeeded = room.teams.every(candidate =>
    candidate.id === team.id || candidate.timeline.some(card => card.seed)
  );

  return {
    ...copyRoom(room),
    phase: allTeamsSeeded ? 'ready' : 'lobby',
    seedSong: { ...song },
    activeTeamId: allTeamsSeeded ? room.teams[0].id : null,
    playedSongIds: [...room.playedSongIds, song.id],
    teams: room.teams.map(candidate => ({
      ...copyTeam(candidate),
      timeline: candidate.id === team.id
        ? [{ ...song, secured: true, seed: true }]
        : candidate.timeline,
    })),
  };
}

export function startTurn(room, song) {
  if (
    room.phase !== 'ready' &&
    !(room.phase === 'result' && room.result?.turnEnded)
  ) {
    throw new Error('The current team must finish its turn first.');
  }
  assertUnusedSong(room, song);

  return {
    ...copyRoom(room),
    phase: 'guessing',
    currentSong: { ...song },
    result: null,
    playedSongIds: [...room.playedSongIds, song.id],
  };
}

export function submitPlacement(room, { teamId, insertionIndex }) {
  if (room.phase !== 'guessing' || !room.currentSong) {
    throw new Error('There is no song awaiting a placement.');
  }
  if (teamId !== room.activeTeamId) {
    throw new Error('Only the active team can submit a placement.');
  }
  if (!Number.isInteger(insertionIndex)) {
    throw new Error('A placement index is required.');
  }

  const activeTeam = room.teams.find(team => team.id === teamId);
  if (insertionIndex < 0 || insertionIndex > activeTeam.timeline.length) {
    throw new Error('The placement is outside the team timeline.');
  }

  const previous = activeTeam.timeline[insertionIndex - 1];
  const next = activeTeam.timeline[insertionIndex];
  const year = room.currentSong.year;
  const correct =
    (!previous || previous.year <= year) &&
    (!next || year <= next.year);
  const timelineBefore = activeTeam.timeline.map(card => ({ ...card }));
  const lostStreak = correct
    ? []
    : activeTeam.timeline.filter(card => !card.secured).map(card => ({ ...card }));

  const updatedTeam = {
    ...copyTeam(activeTeam),
    timeline: correct
      ? [
          ...activeTeam.timeline.slice(0, insertionIndex).map(card => ({ ...card })),
          { ...room.currentSong, secured: false },
          ...activeTeam.timeline.slice(insertionIndex).map(card => ({ ...card })),
        ]
      : activeTeam.timeline.filter(card => card.secured).map(card => ({ ...card })),
  };

  return {
    ...copyRoom(room),
    phase: 'result',
    currentSong: null,
    activeTeamId: correct ? teamId : nextTeamId(room, teamId),
    result: {
      teamId,
      correct,
      song: { ...room.currentSong },
      lostStreak,
      turnEnded: !correct,
      secured: false,
      insertionIndex,
      timelineBefore,
    },
    teams: room.teams.map(team => team.id === teamId ? updatedTeam : copyTeam(team)),
  };
}

export function secureStreak(room) {
  if (room.phase !== 'result' || !room.result?.correct || room.result.turnEnded) {
    throw new Error('Only a correctly placed streak can be secured.');
  }

  const teamId = room.result.teamId;
  const team = room.teams.find(candidate => candidate.id === teamId);
  const timeline = team.timeline.map(card => ({ ...card, secured: true }));
  const earnedCards = timeline.filter(card => card.secured && !card.seed).length;
  const won = earnedCards >= room.cardsToWin;

  return {
    ...copyRoom(room),
    phase: won ? 'finished' : 'result',
    activeTeamId: won ? teamId : nextTeamId(room, teamId),
    winnerTeamId: won ? teamId : null,
    result: { ...room.result, turnEnded: true, secured: true },
    teams: room.teams.map(candidate =>
      candidate.id === teamId ? { ...copyTeam(candidate), timeline } : copyTeam(candidate)
    ),
  };
}

export function updateSongYear(room, { songId, year }) {
  if (typeof songId !== 'string' || !Number.isInteger(year) || year < 1) {
    throw new Error('A song id and valid release year are required.');
  }

  if (room.result?.song.id === songId) {
    const result = room.result;
    const updatedSong = { ...result.song, year, yearSource: 'host-override' };
    const team = room.teams.find(candidate => candidate.id === result.teamId);
    if (!team) throw new Error('The team for this revealed song no longer exists.');

    if (result.secured) {
      return {
        ...copyRoom(room),
        result: { ...result, song: updatedSong },
        teams: room.teams.map(candidate => candidate.id === team.id
          ? {
              ...copyTeam(candidate),
              timeline: candidate.timeline
                .map(card => card.id === songId
                  ? { ...card, year, yearSource: 'host-override' }
                  : { ...card })
                .sort((left, right) => left.year - right.year),
            }
          : copyTeam(candidate)),
      };
    }

    let timeline = result.timelineBefore;
    let insertionIndex = result.insertionIndex;
    if (!Array.isArray(timeline) || !Number.isInteger(insertionIndex)) {
      if (!result.correct) {
        return {
          ...copyRoom(room),
          result: { ...result, song: updatedSong },
        };
      }
      insertionIndex = team.timeline.findIndex(card => card.id === songId);
      if (insertionIndex < 0) throw new Error('The placement for this revealed song was not found.');
      timeline = team.timeline.filter(card => card.id !== songId);
    }

    timeline = timeline.map(card => ({ ...card }));
    const previous = timeline[insertionIndex - 1];
    const next = timeline[insertionIndex];
    const correct =
      (!previous || previous.year <= year) &&
      (!next || year <= next.year);
    const updatedTimeline = correct
      ? [
          ...timeline.slice(0, insertionIndex),
          { ...updatedSong, secured: false },
          ...timeline.slice(insertionIndex),
        ]
      : timeline.filter(card => card.secured);
    const lostStreak = correct
      ? []
      : timeline.filter(card => !card.secured).map(card => ({ ...card }));

    return {
      ...copyRoom(room),
      phase: 'result',
      activeTeamId: correct ? team.id : nextTeamId(room, team.id),
      winnerTeamId: null,
      result: {
        ...result,
        correct,
        song: updatedSong,
        lostStreak,
        turnEnded: !correct,
        secured: false,
      },
      teams: room.teams.map(candidate => candidate.id === team.id
        ? { ...copyTeam(candidate), timeline: updatedTimeline }
        : copyTeam(candidate)),
    };
  }

  if (
    room.seedSong?.id === songId &&
    (room.phase === 'lobby' || room.phase === 'ready')
  ) {
    if (room.teams.some(team =>
      team.timeline.some(card => card.seed && card.id !== songId && card.year === year)
    )) {
      throw new Error("Each team's starting song must have a different release year.");
    }
    return {
      ...copyRoom(room),
      seedSong: { ...room.seedSong, year, yearSource: 'host-override' },
      teams: room.teams.map(team => ({
        ...copyTeam(team),
        timeline: team.timeline.map(card => card.id === songId
          ? { ...card, year, yearSource: 'host-override' }
          : { ...card }),
      })),
    };
  }

  throw new Error('That song is no longer the latest revealed song.');
}

export function restartGame(room, cardsToWin) {
  if (room.phase !== 'finished') {
    throw new Error('A game can only be restarted after a team wins.');
  }
  if (!Number.isInteger(cardsToWin) || cardsToWin < 1) {
    throw new Error('The winning target must be at least one earned card.');
  }

  return {
    ...copyRoom(room),
    cardsToWin,
    phase: 'lobby',
    teams: room.teams.map(team => ({ ...copyTeam(team), timeline: [] })),
    seedSong: null,
    currentSong: null,
    activeTeamId: null,
    result: null,
    winnerTeamId: null,
  };
}

export function continueTurn(room, nextSong) {
  if (room.phase !== 'result' || !room.result?.correct || room.result.turnEnded) {
    throw new Error('The active team cannot continue this turn.');
  }
  assertUnusedSong(room, nextSong);

  return {
    ...copyRoom(room),
    phase: 'guessing',
    currentSong: { ...nextSong },
    result: null,
    playedSongIds: [...room.playedSongIds, nextSong.id],
  };
}

export function getPublicRoomState(room) {
  const result = room.result
    ? {
        teamId: room.result.teamId,
        correct: room.result.correct,
        song: { ...room.result.song },
        lostStreak: room.result.lostStreak.map(card => ({ ...card })),
        turnEnded: room.result.turnEnded,
        secured: room.result.secured,
      }
    : null;

  return {
    id: room.id,
    cardsToWin: room.cardsToWin,
    phase: room.phase,
    seedSong: room.seedSong ? { ...room.seedSong } : null,
    activeTeamId: room.activeTeamId,
    result,
    winnerTeamId: room.winnerTeamId,
    teams: room.teams.map(team => ({
      id: team.id,
      name: team.name,
      timeline: team.timeline.map(({ id, title, artist, year, secured, seed }) => ({
        id,
        title,
        artist,
        year,
        secured,
        seed: Boolean(seed),
      })),
    })),
  };
}
