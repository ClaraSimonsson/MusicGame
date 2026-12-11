import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import {
  completeSpotifyLogin,
  getSpotifyAccessToken,
  startSpotifyLogin,
} from '../game/spotifyAuth';
import { getSpotifyTrackRelease } from '../game/spotifyCatalog';
import { connectRoom, createRoom, getRoomState, joinRoom, roomAction } from '../game/roomApi';
import { didPlaybackAdvance, playbackSnapshot, startSpotifyPlaylist } from '../game/spotifyPlayback';
import './RoomGame.css';

const SESSION_KEY = 'music-game-room';
const PLAYLIST_URI = 'spotify:playlist:6AkPSXrefOXADb7onndgvp';

function readSession() {
  try {
    return JSON.parse(localStorage.getItem(SESSION_KEY));
  } catch {
    localStorage.removeItem(SESSION_KEY);
    return null;
  }
}

function saveSession(session) {
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

function RoomGame() {
  const [session, setSession] = useState(readSession);
  const [roomState, setRoomState] = useState(null);
  const [pendingHostAction, setPendingHostAction] = useState(null);
  const [spotifyToken, setSpotifyToken] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [celebrationKey, setCelebrationKey] = useState(0);
  const [showConfetti, setShowConfetti] = useState(false);
  const [cardsToWin, setCardsToWin] = useState(10);
  const [roomCode, setRoomCode] = useState('');
  const [teamName, setTeamName] = useState('');
  const previousRoomPhase = useRef(null);
  const confettiTimer = useRef(null);

  const leaveRoom = useCallback((message = '') => {
    localStorage.removeItem(SESSION_KEY);
    setSession(null);
    setRoomState(null);
    setPendingHostAction(null);
    setError(message);
  }, []);

  const celebrate = useCallback(() => {
    setCelebrationKey(key => key + 1);
    setShowConfetti(true);
    window.clearTimeout(confettiTimer.current);
    confettiTimer.current = window.setTimeout(() => setShowConfetti(false), 3200);
  }, []);

  useEffect(() => {
    let active = true;
    async function initialize() {
      try {
        const callbackToken = await completeSpotifyLogin();
        const token = callbackToken || await getSpotifyAccessToken();
        if (active) setSpotifyToken(token);
      } catch (loginError) {
        if (active) setError(loginError.message);
      }
    }
    initialize();
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (roomState?.phase === 'ready' && previousRoomPhase.current === 'lobby') {
      celebrate();
    }
    previousRoomPhase.current = roomState?.phase ?? null;
  }, [roomState?.phase, celebrate]);

  useEffect(() => () => window.clearTimeout(confettiTimer.current), []);

  useEffect(() => {
    if (!session) return undefined;
    let active = true;
    const update = message => {
      if (!active) return;
      if (message.type === 'state') {
        setRoomState(message.state);
        setPendingHostAction(message.pendingHostAction || null);
      } else if (message.type === 'host-action') {
        setPendingHostAction(message.action);
      }
    };

    getRoomState(session.code, session.token)
      .then(result => update({ type: 'state', ...result }))
      .catch(requestError => {
        if (!active) return;
        if (requestError.status === 401 || requestError.status === 404) {
          leaveRoom('This room has expired or your saved session is no longer valid. Join or create a room to continue.');
        } else {
          setError(requestError.message);
        }
      });
    const socket = connectRoom(
      session.code,
      session.token,
      update,
      connectionError => setError(connectionError.message)
    );
    return () => {
      active = false;
      socket.close();
    };
  }, [session, leaveRoom]);

  const handleCreateRoom = async event => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const result = await createRoom(Number(cardsToWin));
      const hostSession = { code: result.code, token: result.hostToken, role: 'host' };
      saveSession(hostSession);
      setRoomState(result.state);
      setSession(hostSession);
      celebrate();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  };

  const handleJoinRoom = async event => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const result = await joinRoom(roomCode.trim().toUpperCase(), teamName.trim());
      const teamSession = {
        code: roomCode.trim().toUpperCase(),
        token: result.token,
        teamId: result.teamId,
        role: 'team',
      };
      saveSession(teamSession);
      setRoomState(result.state);
      setSession(teamSession);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  };

  const updateRoomState = useCallback(state => setRoomState(state), []);
  const clearPendingAction = useCallback(() => setPendingHostAction(null), []);

  return (
    <main className="room-app">
      {showConfetti && <ConfettiBurst celebrationKey={celebrationKey} />}
      {error && <div className="room-error" role="alert">{error}</div>}
      {!session ? (
        <Landing
          cardsToWin={cardsToWin}
          setCardsToWin={setCardsToWin}
          roomCode={roomCode}
          setRoomCode={setRoomCode}
          teamName={teamName}
          setTeamName={setTeamName}
          busy={busy}
          onCreate={handleCreateRoom}
          onJoin={handleJoinRoom}
        />
      ) : !roomState ? (
        <div className="room-loading">Connecting to room {session.code}…</div>
      ) : session.role === 'host' ? (
        <HostRoom
          session={session}
          state={roomState}
          token={spotifyToken}
          pendingHostAction={pendingHostAction}
          updateState={updateRoomState}
          clearPendingAction={clearPendingAction}
          onLeave={leaveRoom}
          onConnectSpotify={() => startSpotifyLogin().catch(loginError => setError(loginError.message))}
        />
      ) : (
        <TeamRoom
          session={session}
          state={roomState}
          updateState={updateRoomState}
          onLeave={leaveRoom}
        />
      )}
    </main>
  );
}

const confettiColors = ['#b89bec', '#f4c95d', '#63d2b4', '#ff7892', '#f7f3ed'];
const confettiPieces = Array.from({ length: 48 }, (_, index) => ({
  x: `${(index * 37) % 100}%`,
  delay: `${(index % 12) * 55}ms`,
  duration: `${2100 + (index % 8) * 140}ms`,
  drift: `${((index * 17) % 161) - 80}px`,
  rotation: `${180 + ((index * 31) % 540)}deg`,
  color: confettiColors[index % confettiColors.length],
  radius: index % 4 === 0 ? '50%' : '2px',
}));

function ConfettiBurst({ celebrationKey }) {
  return (
    <div
      className="confetti-burst"
      data-testid="confetti-burst"
      data-celebration={celebrationKey}
      aria-hidden="true"
    >
      {confettiPieces.map((piece, index) => (
        <span
          className="confetti-piece"
          key={`${celebrationKey}-${index}`}
          style={{
            '--confetti-x': piece.x,
            '--confetti-delay': piece.delay,
            '--confetti-duration': piece.duration,
            '--confetti-drift': piece.drift,
            '--confetti-rotation': piece.rotation,
            '--confetti-color': piece.color,
            '--confetti-radius': piece.radius,
          }}
        />
      ))}
    </div>
  );
}

function Landing({
  cardsToWin,
  setCardsToWin,
  roomCode,
  setRoomCode,
  teamName,
  setTeamName,
  busy,
  onCreate,
  onJoin,
}) {
  return (
    <section className="landing-panel">
      <p className="eyebrow">A shared music party game</p>
      <h1>Guess your music timeline</h1>
      <p className="intro">Create a room for your teams, then place each song in the right year.</p>
      <div className="landing-grid">
        <form className="setup-card" onSubmit={onCreate}>
          <h2>Host a game</h2>
          <label htmlFor="cards-to-win">Earned cards to win</label>
          <input
            id="cards-to-win"
            type="number"
            min="1"
            max="50"
            value={cardsToWin}
            onChange={event => setCardsToWin(event.target.value)}
          />
          <p>The shared seed song does not count toward this target.</p>
          <button className="primary-button" disabled={busy}>Create room</button>
        </form>
        <form className="setup-card" onSubmit={onJoin}>
          <h2>Join a team</h2>
          <label htmlFor="room-code">Room code</label>
          <input
            id="room-code"
            value={roomCode}
            maxLength="8"
            autoComplete="off"
            onChange={event => setRoomCode(event.target.value.toUpperCase())}
          />
          <label htmlFor="team-name">Team name</label>
          <input
            id="team-name"
            value={teamName}
            maxLength="24"
            autoComplete="off"
            onChange={event => setTeamName(event.target.value)}
          />
          <button className="primary-button" disabled={busy}>Join room</button>
        </form>
      </div>
    </section>
  );
}

function HostRoom({
  session,
  state,
  token,
  pendingHostAction,
  updateState,
  clearPendingAction,
  onLeave,
  onConnectSpotify,
}) {
  return (
    <div className="host-layout">
      <header className="room-header">
        <div>
          <p className="eyebrow">Host display</p>
          <h1>Room {session.code}</h1>
        </div>
        <button className="quiet-button" onClick={onLeave}>Leave room</button>
      </header>
      <div className="host-columns">
        <section className="host-main">
          <RevealPanel state={state} />
          <TeamScoreboard state={state} />
          {state.phase === 'lobby' && (
            <div className="host-action-card">
              <h2>Waiting for teams</h2>
              <p>Share room code <strong>{session.code}</strong>. Each team joins on its own device.</p>
              <p>You can start with one team for testing. Teams cannot join after the seed round starts.</p>
            </div>
          )}
          {state.phase === 'ready' && (
            <div className="host-action-card">
              <h2>Ready for {teamNameFor(state, state.activeTeamId)}</h2>
              <p>Start a song for this team. Its answer stays hidden until the team locks in a placement.</p>
            </div>
          )}
          {state.phase === 'guessing' && (
            <div className="host-action-card">
              <h2>{teamNameFor(state, state.activeTeamId)} is guessing</h2>
              <p>Waiting for the team to lock in its timeline position.</p>
            </div>
          )}
          {state.phase === 'finished' && (
            <div className="host-action-card winner">
              <h2>{teamNameFor(state, state.winnerTeamId)} wins!</h2>
              <p>They secured {state.cardsToWin} earned cards.</p>
            </div>
          )}
        </section>
        <aside className="host-controls">
          {!token ? (
            <section className="setup-card">
              <h2>Connect Spotify</h2>
              <p>The host device needs an eligible Spotify Premium account to play songs.</p>
              <p>
                Set the Spotify app Client ID in <code>.env</code> and register this redirect URI:
                <br />
                <code>{window.location.origin}/auth/callback</code>
              </p>
              <button className="primary-button" onClick={onConnectSpotify}>Connect Spotify</button>
            </section>
          ) : (
            <HostSpotify
              session={session}
              state={state}
              pendingHostAction={pendingHostAction}
              updateState={updateState}
              clearPendingAction={clearPendingAction}
              onReconnectSpotify={onConnectSpotify}
            />
          )}
        </aside>
      </div>
    </div>
  );
}

function HostSpotify({
  session,
  state,
  pendingHostAction,
  updateState,
  clearPendingAction,
  onReconnectSpotify,
}) {
  return (
    <HostPlayer
      session={session}
      state={state}
      pendingHostAction={pendingHostAction}
      updateState={updateState}
      clearPendingAction={clearPendingAction}
      onReconnectSpotify={onReconnectSpotify}
    />
  );
}

function HostPlayer({
  session,
  state,
  pendingHostAction,
  updateState,
  clearPendingAction,
  onReconnectSpotify,
}) {
  const [player, setPlayer] = useState(null);
  const [deviceId, setDeviceId] = useState(null);
  const [playbackState, setPlaybackState] = useState(null);
  const [playerReady, setPlayerReady] = useState(false);
  const [queuedTrack, setQueuedTrack] = useState(null);
  const [playerError, setPlayerError] = useState('');
  const handledAction = useRef('');
  const submittedTrack = useRef('');

  useEffect(() => {
    let active = true;
    let sdkPlayer = null;
    const previousReadyHandler = window.onSpotifyWebPlaybackSDKReady;
    let readyHandler = null;

    const initializePlayer = () => {
      if (!active || sdkPlayer || !window.Spotify?.Player) return;
      sdkPlayer = new window.Spotify.Player({
        name: 'Music Game Host',
        volume: 0.5,
        getOAuthToken: callback => {
          getSpotifyAccessToken()
            .then(currentToken => {
              if (!currentToken) throw new Error('Spotify authorization expired. Reconnect Spotify.');
              callback(currentToken);
            })
            .catch(error => setPlayerError(error.message));
        },
      });

      sdkPlayer.addListener('ready', ({ device_id: readyDeviceId }) => {
        if (!active) return;
        setDeviceId(readyDeviceId);
        setPlayerReady(true);
      });
      sdkPlayer.addListener('not_ready', () => {
        if (active) setPlayerReady(false);
      });
      sdkPlayer.addListener('player_state_changed', state => {
        if (active) setPlaybackState(state);
      });
      sdkPlayer.addListener('initialization_error', error => {
        if (active) setPlayerError(error.message);
      });
      sdkPlayer.addListener('authentication_error', error => {
        if (!active) return;
        setPlayerError(
          error.message.toLowerCase().includes('invalid token scopes')
            ? 'Spotify did not grant the required playback permissions. Reconnect Spotify to approve them.'
            : error.message
        );
      });
      sdkPlayer.addListener('account_error', error => {
        if (active) setPlayerError(error.message);
      });
      sdkPlayer.connect().then(connected => {
        if (active && !connected) setPlayerError('Could not connect the Spotify player.');
      });
      setPlayer(sdkPlayer);
    };

    if (window.Spotify?.Player) {
      initializePlayer();
    } else {
      readyHandler = () => {
        previousReadyHandler?.();
        initializePlayer();
      };
      window.onSpotifyWebPlaybackSDKReady = readyHandler;
      let script = document.querySelector('script[data-spotify-player-sdk]');
      if (!script) {
        script = document.createElement('script');
        script.src = 'https://sdk.scdn.co/spotify-player.js';
        script.async = true;
        script.dataset.spotifyPlayerSdk = 'true';
        script.onerror = () => {
          if (active) setPlayerError('Could not load the Spotify player SDK.');
        };
        document.body.appendChild(script);
      }
    }

    return () => {
      active = false;
      sdkPlayer?.disconnect();
      if (readyHandler && window.onSpotifyWebPlaybackSDKReady === readyHandler) {
        window.onSpotifyWebPlaybackSDKReady = previousReadyHandler;
      }
    };
  }, []);

  const sendCurrentTrack = useCallback(async (action, track) => {
    let completed = false;
    try {
      const accessToken = await getSpotifyAccessToken();
      if (!accessToken) throw new Error('Spotify authorization expired. Reconnect Spotify.');
      const release = await getSpotifyTrackRelease(track.id, accessToken);
      const song = {
        id: track.id,
        title: track.name,
        artist: track.artists.map(artist => artist.name).join(', '),
        spotifyUri: track.uri,
        ...release,
      };
      const result = await roomAction(session.code, session.token, action, { song });
      completed = true;
      if (result.state) updateState(result.state);
      setPlayerError('');
    } catch (requestError) {
      setPlayerError(requestError.message);
    } finally {
      setQueuedTrack(null);
      if (action !== 'continue-song' || completed) clearPendingAction();
    }
  }, [session, updateState, clearPendingAction]);

  useEffect(() => {
    const track = playbackState?.track_window?.current_track;
    if (!queuedTrack || !track || !didPlaybackAdvance(queuedTrack.previousPlayback, playbackState)) return;
    const key = `${queuedTrack.id}:${track.id}`;
    if (submittedTrack.current === key) return;
    submittedTrack.current = key;
    sendCurrentTrack(queuedTrack.action, track);
  }, [playbackState, queuedTrack, sendCurrentTrack]);

  const queueNextTrack = useCallback(async (action, startPlaylist = false) => {
    if (!deviceId || !player) {
      setPlayerError('The Spotify player is not ready yet.');
      return;
    }
    setQueuedTrack({
      id: crypto.randomUUID(),
      action,
      previousPlayback: playbackSnapshot(playbackState),
    });
    setPlayerError('');

    try {
      if (startPlaylist) {
        const currentToken = await getSpotifyAccessToken();
        if (!currentToken) throw new Error('Spotify authorization expired. Reconnect Spotify.');
        await startSpotifyPlaylist({
          accessToken: currentToken,
          deviceId,
          playlistUri: PLAYLIST_URI,
        });
      } else {
        await player.nextTrack();
      }
    } catch (requestError) {
      setQueuedTrack(null);
      if (action !== 'continue-song') clearPendingAction();
      setPlayerError(requestError.message);
    }
  }, [deviceId, player, playbackState, clearPendingAction]);

  useEffect(() => {
    if (
      !pendingHostAction ||
      !playerReady ||
      !deviceId ||
      !player ||
      handledAction.current === pendingHostAction.id
    ) return;
    handledAction.current = pendingHostAction.id;
    queueNextTrack('continue-song');
  }, [pendingHostAction, playerReady, deviceId, player, queueNextTrack]);

  const startSeed = () => queueNextTrack('seed', true);
  const startNextTeam = () => queueNextTrack('turn');

  return (
    <section className="setup-card host-playback">
      <h2>Spotify playback</h2>
      {!playerReady ? (
        <p>Connecting to the Spotify player…</p>
      ) : (
        <>
          {state.phase === 'lobby' && (
            <button
              className="primary-button"
              onClick={startSeed}
              disabled={state.teams.length < 1 || Boolean(queuedTrack)}
            >
              Start shared seed song
            </button>
          )}
          {state.phase === 'ready' && (
            <button className="primary-button" onClick={startNextTeam} disabled={Boolean(queuedTrack)}>
              Play for {teamNameFor(state, state.activeTeamId)}
            </button>
          )}
          {state.phase === 'result' && state.result?.turnEnded && (
            <button className="primary-button" onClick={startNextTeam} disabled={Boolean(queuedTrack)}>
              Play for {teamNameFor(state, state.activeTeamId)}
            </button>
          )}
          {state.phase === 'guessing' && (
            <p>Song is playing. The answer remains hidden on this display.</p>
          )}
          {queuedTrack && <p>Loading the next song…</p>}
          {pendingHostAction && playerError && !queuedTrack && (
            <button
              className="secondary-button"
              onClick={() => queueNextTrack('continue-song')}
            >
              Retry next song
            </button>
          )}
          <div className="playback-buttons">
            <button className="quiet-button" onClick={() => player?.pause()}>Pause</button>
            <button className="quiet-button" onClick={() => player?.resume()}>Resume</button>
            <button className="quiet-button" onClick={onReconnectSpotify}>Reconnect Spotify</button>
          </div>
        </>
      )}
      {playerError && <p className="inline-error" role="alert">{playerError}</p>}
    </section>
  );
}

function TeamRoom({ session, state, updateState, onLeave }) {
  const team = state.teams.find(item => item.id === session.teamId);
  const [insertionIndex, setInsertionIndex] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const isActive = state.activeTeamId === session.teamId;
  const isGuessing = state.phase === 'guessing' && isActive;
  const result = state.result?.teamId === session.teamId ? state.result : null;

  const runAction = async (action, body) => {
    setBusy(true);
    setError('');
    try {
      const response = await roomAction(session.code, session.token, action, body);
      if (response.state) updateState(response.state);
      setInsertionIndex(null);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  };

  if (!team) return <div className="room-loading">This team is no longer in the room.</div>;
  return (
    <div className="team-layout">
      <header className="room-header">
        <div>
          <p className="eyebrow">Room {session.code}</p>
          <h1>{team.name}</h1>
        </div>
        <button className="quiet-button" onClick={onLeave}>Leave room</button>
      </header>
      {result && <RevealPanel state={{ ...state, result }} />}
      {isGuessing ? (
        <section className="team-action-card">
          <h2>Place the song</h2>
          <p>Listen, choose where it belongs, and lock in your guess.</p>
          <TimelineBoard
            team={team}
            selectable
            insertionIndex={insertionIndex}
            onSelect={setInsertionIndex}
          />
          <button
            className="primary-button"
            disabled={insertionIndex === null || busy}
            onClick={() => runAction('guess', { insertionIndex })}
          >
            Lock in guess
          </button>
        </section>
      ) : result?.correct && !result.turnEnded ? (
        <section className="team-action-card">
          <h2>Correct placement</h2>
          <p>Your streak is still live. Keep guessing or bank these cards.</p>
          <div className="action-row">
            <button className="primary-button" disabled={busy} onClick={() => runAction('continue')}>
              Continue streak
            </button>
            <button className="secondary-button" disabled={busy} onClick={() => runAction('secure')}>
              Secure streak
            </button>
          </div>
        </section>
      ) : result && !result.correct ? (
        <section className="team-action-card">
          <h2>Turn over</h2>
          <p>Your streak was lost. Your secured timeline is safe.</p>
          {result.lostStreak.length > 0 && (
            <p>Lost this turn: {result.lostStreak.map(card => card.title).join(', ')}</p>
          )}
        </section>
      ) : state.phase === 'finished' ? (
        <section className="team-action-card">
          <h2>{state.winnerTeamId === team.id ? 'You won!' : `${teamNameFor(state, state.winnerTeamId)} wins`}</h2>
        </section>
      ) : (
        <section className="team-action-card">
          <h2>{isActive ? 'Your turn is ready' : `${teamNameFor(state, state.activeTeamId)} is up next`}</h2>
          <p>The host will start the next song when ready.</p>
        </section>
      )}
      <TimelineBoard team={team} />
      {error && <p className="inline-error" role="alert">{error}</p>}
      <TeamScoreboard state={state} />
    </div>
  );
}

function RevealPanel({ state }) {
  const result = state.result;
  if (!result) {
    return state.seedSong ? (
      <section className="reveal-panel seed-reveal">
        <p className="eyebrow">Shared seed song</p>
        <h2>{state.seedSong.title}</h2>
        <p>
          {state.seedSong.artist} · {state.seedSong.year}
          <span className="release-source"> ({releaseSourceLabel(state.seedSong)})</span>
        </p>
      </section>
    ) : null;
  }
  return (
    <section className={`reveal-panel ${result.correct ? 'correct' : 'incorrect'}`}>
      <p className="eyebrow">{result.correct ? 'Correct placement' : 'Incorrect placement'}</p>
      <h2>{result.song.title}</h2>
      <p>
        {result.song.artist} · {result.song.year}
        <span className="release-source"> ({releaseSourceLabel(result.song)})</span>
      </p>
    </section>
  );
}

function releaseSourceLabel(song) {
  return song.yearSource === 'spotify-single' ? 'Spotify single' : 'Spotify album';
}

function TeamScoreboard({ state }) {
  if (state.teams.length === 0) return null;
  return (
    <section className="scoreboard">
      <h2>Team timelines</h2>
      {state.teams.map(team => (
        <div className="scoreboard-team" key={team.id}>
          <div className="scoreboard-heading">
            <strong>{team.name}</strong>
            <span>{team.timeline.filter(card => card.secured && !card.seed).length}/{state.cardsToWin}</span>
          </div>
          <TimelineBoard team={team} compact />
        </div>
      ))}
    </section>
  );
}

function TimelineBoard({ team, compact = false, selectable = false, insertionIndex, onSelect }) {
  const timeline = team.timeline;
  return (
    <section className={`timeline-board ${compact ? 'compact' : ''}`}>
      <div className="timeline-caption">
        <span>{compact ? team.name : 'Streak above · secured below'}</span>
        {!compact && <span>{timeline.filter(card => card.secured && !card.seed).length} earned</span>}
      </div>
      <div className="timeline-scroll">
        <div className="timeline-track">
          {Array.from({ length: timeline.length + 1 }, (_, index) => (
            <Fragment key={`position-${index}`}>
            <div className="timeline-gap">
              <div className="timeline-card-slot" />
              {selectable && (
                <button
                  type="button"
                  className={`insert-button ${insertionIndex === index ? 'selected' : ''}`}
                  aria-label={`Place song at position ${index + 1}`}
                  onClick={() => onSelect(index)}
                >
                  {insertionIndex === index ? 'Selected' : 'Place'}
                </button>
              )}
              <div className="timeline-card-slot" />
            </div>
            {timeline[index] && (
              <div className="timeline-card-column">
                <SongCard card={timeline[index].secured ? null : timeline[index]} kind="streak" />
                <div className="timeline-connector" />
                <SongCard card={timeline[index].secured ? timeline[index] : null} kind="secured" />
              </div>
            )}
            </Fragment>
          ))}
        </div>
      </div>
      {timeline.length === 0 && <p className="empty-timeline">No cards yet</p>}
    </section>
  );
}

function SongCard({ card, kind }) {
  return (
    <div className={`song-card ${kind} ${card ? '' : 'empty'}`}>
      {card ? (
        <>
          <strong>{card.year}</strong>
          <span>{card.title}</span>
          <small>{card.artist}</small>
        </>
      ) : null}
    </div>
  );
}

function teamNameFor(state, teamId) {
  return state.teams.find(team => team.id === teamId)?.name || 'Next team';
}

export default RoomGame;
