import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import {
  completeSpotifyLogin,
  getSpotifyAccessToken,
  startSpotifyLogin,
} from '../game/spotifyAuth';
import { getSpotifyTrackRelease } from '../game/spotifyCatalog';
import { connectRoom, createRoom, getRoomState, joinRoom, roomAction } from '../game/roomApi';
import {
  didPlaybackAdvance,
  playbackSnapshot,
  startSpotifyPlaylist,
} from '../game/spotifyPlayback';
import {
  getMixedPlaylistTrackUris,
  getSpotifyPlaylistDetails,
  parseSpotifyPlaylistId,
  searchSpotifyPlaylists,
} from '../game/spotifyPlaylists';
import './RoomGame.css';

const SESSION_KEY = 'music-game-room';
const PLAYLIST_URI = 'spotify:playlist:6AkPSXrefOXADb7onndgvp';
const DEFAULT_PLAYLIST = {
  id: '6AkPSXrefOXADb7onndgvp',
  uri: PLAYLIST_URI,
  name: 'Original MusicGame playlist',
  owner: 'MusicGame',
  imageUrl: '',
};
const MAX_SELECTED_PLAYLISTS = 2;

function playlistStorageKey(roomCode) {
  return `music-game-playlists:${roomCode}`;
}

function readSelectedPlaylists(roomCode) {
  try {
    const saved = localStorage.getItem(playlistStorageKey(roomCode));
    if (saved === null) return [DEFAULT_PLAYLIST];
    const playlists = JSON.parse(saved);
    if (
      Array.isArray(playlists) &&
      playlists.length > 0 &&
      playlists.length <= MAX_SELECTED_PLAYLISTS &&
      playlists.every(playlist =>
        typeof playlist.id === 'string' &&
        typeof playlist.uri === 'string' &&
        typeof playlist.name === 'string'
      )
    ) return playlists;
    localStorage.removeItem(playlistStorageKey(roomCode));
  } catch {
    localStorage.removeItem(playlistStorageKey(roomCode));
  }
  return [DEFAULT_PLAYLIST];
}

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
  const [continuousConfetti, setContinuousConfetti] = useState(false);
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
    setContinuousConfetti(false);
    setShowConfetti(true);
    window.clearTimeout(confettiTimer.current);
    confettiTimer.current = window.setTimeout(() => setShowConfetti(false), 3200);
  }, []);

  const startLobbyConfetti = useCallback(() => {
    setCelebrationKey(key => key + 1);
    setContinuousConfetti(true);
    setShowConfetti(true);
    window.clearTimeout(confettiTimer.current);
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
    if (roomState?.phase === 'lobby') {
      if (previousRoomPhase.current !== 'lobby') startLobbyConfetti();
    } else if (roomState?.phase === 'ready' && previousRoomPhase.current === 'lobby') {
      celebrate();
    } else if (!roomState) {
      setContinuousConfetti(false);
      setShowConfetti(false);
    }
    previousRoomPhase.current = roomState?.phase ?? null;
  }, [roomState?.phase, roomState, celebrate, startLobbyConfetti]);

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
      } else if (message.type === 'room-closed') {
        leaveRoom('The host ended this room. Join or create another room.');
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
      {showConfetti && (
        <ConfettiBurst celebrationKey={celebrationKey} continuous={continuousConfetti} />
      )}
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

function ConfettiBurst({ celebrationKey, continuous }) {
  return (
    <div
      className={`confetti-burst ${continuous ? 'continuous' : ''}`}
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
  const [cardsToWin, setCardsToWin] = useState(state.cardsToWin);
  const [restartBusy, setRestartBusy] = useState(false);
  const [restartError, setRestartError] = useState('');
  const [playerConnectionConfirmed, setPlayerConnectionConfirmed] = useState(Boolean(state.seedSong));
  const [selectedPlaylists, setSelectedPlaylists] = useState(() =>
    readSelectedPlaylists(session.code)
  );
  const [playlistStorageError, setPlaylistStorageError] = useState('');
  const [confirmEndRoom, setConfirmEndRoom] = useState(false);
  const [endingRoom, setEndingRoom] = useState(false);
  const [endRoomError, setEndRoomError] = useState('');

  useEffect(() => setCardsToWin(state.cardsToWin), [state.cardsToWin]);
  useEffect(() => {
    if (state.seedSong) setPlayerConnectionConfirmed(true);
  }, [state.seedSong]);

  const updateSelectedPlaylists = playlists => {
    setSelectedPlaylists(playlists);
    try {
      localStorage.setItem(playlistStorageKey(session.code), JSON.stringify(playlists));
      setPlaylistStorageError('');
    } catch (storageError) {
      setPlaylistStorageError(`Could not save the selected playlists: ${storageError.message}`);
    }
  };

  const correctYear = async (songId, year) => {
    const result = await roomAction(session.code, session.token, 'year', { songId, year });
    if (result.state) updateState(result.state);
  };

  const restart = async event => {
    event.preventDefault();
    setRestartBusy(true);
    setRestartError('');
    try {
      const result = await roomAction(session.code, session.token, 'restart', {
        cardsToWin: Number(cardsToWin),
      });
      if (result.state) {
        setPlayerConnectionConfirmed(false);
        updateState(result.state);
      }
    } catch (requestError) {
      setRestartError(requestError.message);
    } finally {
      setRestartBusy(false);
    }
  };

  const endRoom = async () => {
    setEndingRoom(true);
    setEndRoomError('');
    try {
      await roomAction(session.code, session.token, 'end');
      onLeave('The host ended this room. Join or create another room.');
    } catch (requestError) {
      setEndRoomError(requestError.message);
      setEndingRoom(false);
    }
  };

  return (
    <div className="host-layout">
      <header className="room-header">
        <div>
          <p className="eyebrow">Host display</p>
          <h1>Room {session.code}</h1>
        </div>
        <div className="header-actions">
          <button className="quiet-button" onClick={onLeave}>Leave room</button>
          <button className="danger-button" onClick={() => setConfirmEndRoom(true)}>End room</button>
        </div>
      </header>
      {confirmEndRoom && (
        <section
          className="host-action-card end-room-confirmation"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="end-room-title"
        >
          <h2 id="end-room-title">End this room for everyone?</h2>
          <p>This closes the room and disconnects all teams. They will need a new room to keep playing.</p>
          <div className="action-row">
            <button className="danger-button" onClick={endRoom} disabled={endingRoom}>
              {endingRoom ? 'Ending room…' : 'End room for everyone'}
            </button>
            <button
              className="quiet-button"
              onClick={() => {
                setConfirmEndRoom(false);
                setEndRoomError('');
              }}
              disabled={endingRoom}
            >
              Cancel
            </button>
          </div>
          {endRoomError && <p className="inline-error" role="alert">{endRoomError}</p>}
        </section>
      )}
      <div className="host-columns">
        <section className="host-main">
          <RevealPanel state={state} onCorrectYear={correctYear} />
          <TeamScoreboard state={state} />
          {state.phase === 'lobby' && (
            <div className="host-action-card">
              <h2>Waiting for teams</h2>
              <p>Share room code <strong>{session.code}</strong>. Each team joins on its own device.</p>
              <p>Each team needs a different starting year. Teams cannot join after the opening round starts.</p>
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
              <form className="restart-form" onSubmit={restart}>
                <label htmlFor="restart-cards-to-win">Cards needed to win the next game</label>
                <input
                  id="restart-cards-to-win"
                  type="number"
                  min="1"
                  max="50"
                  required
                  value={cardsToWin}
                  onChange={event => setCardsToWin(event.target.value)}
                />
                <button className="primary-button" disabled={restartBusy}>
                  {restartBusy ? 'Restarting…' : 'Restart game in this room'}
                </button>
                {restartError && <p className="inline-error" role="alert">{restartError}</p>}
              </form>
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
            state.phase === 'lobby' && !state.seedSong && !playerConnectionConfirmed ? (
              <HostPlaylistPicker
                selectedPlaylists={selectedPlaylists}
                onChange={updateSelectedPlaylists}
                onConnect={() => setPlayerConnectionConfirmed(true)}
                storageError={playlistStorageError}
              />
            ) : (
              <HostSpotify
                session={session}
                state={state}
                selectedPlaylists={selectedPlaylists}
                pendingHostAction={pendingHostAction}
                updateState={updateState}
                clearPendingAction={clearPendingAction}
                onReconnectSpotify={onConnectSpotify}
              />
            )
          )}
        </aside>
      </div>
    </div>
  );
}

function HostPlaylistPicker({
  selectedPlaylists,
  onChange,
  onConnect,
  storageError,
}) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');

  useEffect(() => {
    const trimmedQuery = query.trim();
    const playlistId = parseSpotifyPlaylistId(trimmedQuery);
    let active = true;
    setResults([]);
    if (!playlistId && trimmedQuery.length < 2) {
      setSearching(false);
      setSearchError('');
      return () => { active = false; };
    }

    const timer = setTimeout(async () => {
      setSearching(true);
      setSearchError('');
      try {
        const accessToken = await getSpotifyAccessToken();
        if (!accessToken) throw new Error('Spotify authorization expired. Reconnect Spotify.');
        const requestOptions = {
          refreshAccessToken: () => getSpotifyAccessToken({ forceRefresh: true }),
        };
        const playlists = playlistId
          ? [await getSpotifyPlaylistDetails(playlistId, accessToken, requestOptions)]
          : await searchSpotifyPlaylists(trimmedQuery, accessToken, requestOptions);
        if (active) setResults(playlists);
      } catch (requestError) {
        if (active) setSearchError(requestError.message);
      } finally {
        if (active) setSearching(false);
      }
    }, 350);

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [query]);

  const togglePlaylist = playlist => {
    if (selectedPlaylists.some(selected => selected.id === playlist.id)) {
      onChange(selectedPlaylists.filter(selected => selected.id !== playlist.id));
    } else if (selectedPlaylists.length < MAX_SELECTED_PLAYLISTS) {
      onChange([...selectedPlaylists, playlist]);
    }
  };

  return (
    <section className="setup-card queue-confirmation playlist-setup">
      <h2>Choose game playlists</h2>
      <p>
        Select one playlist or combine two. With two selected, the game mixes and shuffles up to
        50 playable songs from each.
      </p>
      <label htmlFor="spotify-playlist-search">Search public playlists or paste a Spotify playlist link</label>
      <input
        id="spotify-playlist-search"
        type="search"
        value={query}
        onChange={event => setQuery(event.target.value)}
        placeholder="Playlist name or link"
        autoComplete="off"
      />
      {searching && <p>Searching Spotify…</p>}
      {searchError && <p className="inline-error" role="alert">{searchError}</p>}
      {!parseSpotifyPlaylistId(query) && query.trim().length > 0 && query.trim().length < 2 && (
        <p>Enter at least two characters to search.</p>
      )}
      {!searching && !searchError && results.length === 0 &&
        (parseSpotifyPlaylistId(query) || query.trim().length >= 2) && (
          <p>No playlists found. Try a different name or playlist link.</p>
        )}
      {results.length > 0 && (
        <ul className="playlist-results">
          {results.map(playlist => {
            const selected = selectedPlaylists.some(item => item.id === playlist.id);
            return (
              <li key={playlist.id}>
                <span>
                  <strong>{playlist.name}</strong>
                  <small>by {playlist.owner}</small>
                </span>
                <button
                  type="button"
                  className={selected ? 'secondary-button' : 'quiet-button'}
                  aria-pressed={selected}
                  disabled={!selected && selectedPlaylists.length >= MAX_SELECTED_PLAYLISTS}
                  onClick={() => togglePlaylist(playlist)}
                >
                  {selected ? 'Selected' : 'Add'}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <div className="selected-playlists">
        <h3>Selected ({selectedPlaylists.length}/{MAX_SELECTED_PLAYLISTS})</h3>
        {selectedPlaylists.map(playlist => (
          <div className="selected-playlist" key={playlist.id}>
            <span>{playlist.name}</span>
            <button
              type="button"
              className="quiet-button"
              aria-label={`Remove ${playlist.name}`}
              onClick={() => togglePlaylist(playlist)}
            >
              Remove
            </button>
          </div>
        ))}
      </div>
      {storageError && <p className="inline-error" role="alert">{storageError}</p>}
      <p>
        The browser player uses Spotify Premium and plays directly in this browser; no separate
        Spotify app needs to be active.
      </p>
      <button
        className="primary-button"
        onClick={onConnect}
        disabled={selectedPlaylists.length === 0}
      >
        Connect browser player
      </button>
    </section>
  );
}

function HostSpotify({
  session,
  state,
  selectedPlaylists,
  pendingHostAction,
  updateState,
  clearPendingAction,
  onReconnectSpotify,
}) {
  return (
    <HostPlayer
      session={session}
      state={state}
      selectedPlaylists={selectedPlaylists}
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
  selectedPlaylists,
  pendingHostAction,
  updateState,
  clearPendingAction,
  onReconnectSpotify,
}) {
  const [player, setPlayer] = useState(null);
  const [deviceId, setDeviceId] = useState(null);
  const [playerReady, setPlayerReady] = useState(false);
  const [queuedTrack, setQueuedTrack] = useState(null);
  const [playerError, setPlayerError] = useState('');
  const handledAction = useRef('');
  const gamePlayback = useRef(null);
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
      sdkPlayer.connect()
        .then(connected => {
          if (active && !connected) setPlayerError('Could not connect the Spotify browser player.');
        })
        .catch(error => {
          if (active) setPlayerError(error.message);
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

  const waitForTrack = useCallback((previousPlayback, expectedContextUri, expectedTrackUris) => (
    new Promise((resolve, reject) => {
      let settled = false;
      const finish = (callback, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        player.removeListener?.('player_state_changed', onStateChanged);
        callback(value);
      };
      const onStateChanged = currentState => {
        const trackUri = currentState?.track_window?.current_track?.uri;
        if (
          (!expectedTrackUris || expectedTrackUris.includes(trackUri)) &&
          didPlaybackAdvance(previousPlayback, currentState, expectedContextUri)
        ) {
          finish(resolve, currentState.track_window.current_track);
        }
      };
      const timeout = setTimeout(() => {
        finish(reject, new Error('The browser player did not start a new song. Try again.'));
      }, 8000);

      player.addListener('player_state_changed', onStateChanged);
      player.getCurrentState().then(onStateChanged).catch(error => finish(reject, error));
    })
  ), [player]);

  const advanceBrowserPlayer = useCallback(async accessToken => {
    const currentState = await player.getCurrentState();
    const previousPlayback = playbackSnapshot(currentState);
    const currentTrackUri = currentState?.track_window?.current_track?.uri;
    const activeGamePlayback = gamePlayback.current;
    const isCurrentGamePlayback = activeGamePlayback && (
      activeGamePlayback.playlistUri
        ? previousPlayback?.contextUri === activeGamePlayback.playlistUri
        : activeGamePlayback.trackUris.includes(currentTrackUri)
    );
    if (previousPlayback && isCurrentGamePlayback) {
      await player.nextTrack();
      return waitForTrack(
        previousPlayback,
        activeGamePlayback.playlistUri,
        activeGamePlayback.trackUris
      );
    }

    if (selectedPlaylists.length === 0) {
      throw new Error('Select at least one playlist before starting the game.');
    }
    const playlistUri = selectedPlaylists.length === 1 ? selectedPlaylists[0].uri : null;
    const trackUris = selectedPlaylists.length > 1
      ? await getMixedPlaylistTrackUris(selectedPlaylists, accessToken, {
        refreshAccessToken: () => getSpotifyAccessToken({ forceRefresh: true }),
      })
      : null;
    await startSpotifyPlaylist({
      accessToken,
      deviceId,
      playlistUri,
      trackUris,
      refreshAccessToken: () => getSpotifyAccessToken({ forceRefresh: true }),
    });
    gamePlayback.current = { playlistUri, trackUris };
    return waitForTrack(null, playlistUri, trackUris);
  }, [player, deviceId, waitForTrack, selectedPlaylists]);

  const queueNextTrack = useCallback(async action => {
    if (queuedTrack) return;
    if (!playerReady || !player || !deviceId) {
      setPlayerError('The Spotify browser player is not ready yet.');
      return;
    }
    setQueuedTrack({ action });
    setPlayerError('');
    let completed = false;
    try {
      const accessToken = await getSpotifyAccessToken();
      if (!accessToken) throw new Error('Spotify authorization expired. Reconnect Spotify.');

      for (let attempt = 0; attempt < 10; attempt += 1) {
        const track = await advanceBrowserPlayer(accessToken);
        const currentToken = await getSpotifyAccessToken();
        if (!currentToken) throw new Error('Spotify authorization expired. Reconnect Spotify.');
        const release = await getSpotifyTrackRelease(track.id, currentToken);
        const song = {
          id: track.id,
          title: track.name,
          artist: track.artists.map(artist => artist.name).join(', '),
          spotifyUri: track.uri,
          ...release,
        };
        try {
          const result = await roomAction(session.code, session.token, action, { song });
          completed = true;
          if (result.state) updateState(result.state);
          setPlayerError('');
          return;
        } catch (requestError) {
          const duplicate = requestError.status === 409 &&
            /already played|cannot be played twice/i.test(requestError.message);
          if (!duplicate) throw requestError;
        }
      }

      throw new Error('The next 10 playlist tracks were already used in recent games. Choose another playlist and try again.');
    } catch (requestError) {
      setPlayerError(requestError.message);
    } finally {
      setQueuedTrack(null);
      if (action !== 'continue-song' || completed) clearPendingAction();
    }
  }, [
    queuedTrack,
    playerReady,
    player,
    deviceId,
    advanceBrowserPlayer,
    session,
    updateState,
    clearPendingAction,
  ]);

  useEffect(() => {
    if (!pendingHostAction || handledAction.current === pendingHostAction.id) return;
    handledAction.current = pendingHostAction.id;
    queueNextTrack('continue-song');
  }, [pendingHostAction, queueNextTrack]);

  const startPlaybackAction = action => {
    try {
      const activation = player?.activateElement?.();
      Promise.resolve(activation)
        .then(() => queueNextTrack(action))
        .catch(error => setPlayerError(error.message));
    } catch (error) {
      setPlayerError(error.message);
    }
  };
  const changePlayback = async playing => {
    setPlayerError('');
    try {
      await (playing ? player?.resume() : player?.pause());
    } catch (requestError) {
      setPlayerError(requestError.message);
    }
  };
  const nextSeedTeam = state.teams.find(team => !team.timeline.some(card => card.seed));

  return (
    <section className="setup-card host-playback">
      <h2>Spotify playback</h2>
      {!playerReady && <p>Connecting to the Spotify player in this browser…</p>}
      {state.phase === 'lobby' && (
        <button
          className="primary-button"
          onClick={() => startPlaybackAction('seed')}
          disabled={!nextSeedTeam || Boolean(queuedTrack) || !playerReady}
        >
          Start opening song for {nextSeedTeam?.name || 'each team'}
        </button>
      )}
      {state.phase === 'ready' && (
        <button
          className="primary-button"
          onClick={() => startPlaybackAction('turn')}
          disabled={Boolean(queuedTrack) || !playerReady}
        >
          Play for {teamNameFor(state, state.activeTeamId)}
        </button>
      )}
      {state.phase === 'result' && state.result?.turnEnded && (
        <button
          className="primary-button"
          onClick={() => startPlaybackAction('turn')}
          disabled={Boolean(queuedTrack) || !playerReady}
        >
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
          onClick={() => startPlaybackAction('continue-song')}
        >
          Retry next song
        </button>
      )}
      <div className="playback-buttons">
        <button
          className="quiet-button"
          onClick={() => changePlayback(false)}
          disabled={Boolean(queuedTrack) || !playerReady}
        >
          Pause
        </button>
        <button
          className="quiet-button"
          onClick={() => changePlayback(true)}
          disabled={Boolean(queuedTrack) || !playerReady}
        >
          Resume
        </button>
        {!playerError && (
          <button className="quiet-button" onClick={onReconnectSpotify}>Reconnect Spotify</button>
        )}
      </div>
      {playerError && (
        <div className="playback-error">
          <p className="inline-error" role="alert">{playerError}</p>
          <button className="secondary-button" onClick={onReconnectSpotify}>
            Reconnect Spotify
          </button>
        </div>
      )}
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
      ) : state.phase === 'lobby' ? (
        <section className="team-action-card">
          <h2>Opening round</h2>
          <p>The host is setting up a different starting song for each team.</p>
        </section>
      ) : (
        <section className="team-action-card">
          <h2>{isActive ? 'Your turn is ready' : `${teamNameFor(state, state.activeTeamId)} is up next`}</h2>
          <p>The host will start the next song when ready.</p>
        </section>
      )}
      <TimelineBoard team={team} />
      {error && <p className="inline-error" role="alert">{error}</p>}
      <TeamScoreboard state={state} excludeTeamId={session.teamId} />
    </div>
  );
}

function RevealPanel({ state, onCorrectYear }) {
  const result = state.result;
  if (!result) {
    if (state.phase === 'guessing') return null;
    return state.seedSong ? (
      <section className="reveal-panel seed-reveal">
        <p className="eyebrow">Opening song</p>
        <h2>{state.seedSong.title}</h2>
        <p>
          {state.seedSong.artist} · {state.seedSong.year}
          <span className="release-source"> ({releaseSourceLabel(state.seedSong)})</span>
        </p>
        {onCorrectYear && <YearCorrection song={state.seedSong} onCorrectYear={onCorrectYear} />}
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
      {onCorrectYear && <YearCorrection song={result.song} onCorrectYear={onCorrectYear} />}
    </section>
  );
}

function YearCorrection({ song, onCorrectYear }) {
  const [year, setYear] = useState(song.year);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => setYear(song.year), [song.id, song.year]);

  const submit = async event => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await onCorrectYear(song.id, Number(year));
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="year-correction" onSubmit={submit}>
      <label htmlFor={`release-year-${song.id}`}>Correct release year</label>
      <input
        id={`release-year-${song.id}`}
        type="number"
        min="1"
        max="9999"
        required
        value={year}
        onChange={event => setYear(event.target.value)}
      />
      <button className="secondary-button" disabled={busy || Number(year) === song.year}>
        {busy ? 'Saving…' : 'Update year'}
      </button>
      {error && <p className="inline-error" role="alert">{error}</p>}
    </form>
  );
}

function releaseSourceLabel(song) {
  if (song.yearSource === 'host-override') return 'Host corrected';
  return song.yearSource === 'spotify-single' ? 'Spotify single' : 'Spotify album';
}

function TeamScoreboard({ state, excludeTeamId = null }) {
  const teams = state.teams.filter(team => team.id !== excludeTeamId);
  if (teams.length === 0) return null;
  return (
    <section className="scoreboard">
      <h2>{excludeTeamId ? 'Opponent timelines' : 'Team timelines'}</h2>
      {teams.map(team => (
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
    <div className={`song-card ${kind} ${card?.seed ? 'seed' : ''} ${card ? '' : 'empty'}`}>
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
