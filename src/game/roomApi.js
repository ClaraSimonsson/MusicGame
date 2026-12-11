async function request(path, { token, method = 'GET', body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const response = await fetch(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error || `Room request failed (${response.status}).`);
    error.status = response.status;
    throw error;
  }
  return result;
}

export function createRoom(cardsToWin) {
  return request('/api/rooms', { method: 'POST', body: { cardsToWin } });
}

export function joinRoom(code, name) {
  return request(`/api/rooms/${encodeURIComponent(code)}/join`, {
    method: 'POST',
    body: { name },
  });
}

export function getRoomState(code, token) {
  return request(`/api/rooms/${encodeURIComponent(code)}`, { token });
}

export function roomAction(code, token, action, body = {}) {
  return request(`/api/rooms/${encodeURIComponent(code)}/${action}`, {
    token,
    method: 'POST',
    body,
  });
}

export function connectRoom(code, token, onMessage, onError) {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = new WebSocket(
    `${protocol}//${window.location.host}/api/rooms/${encodeURIComponent(code)}/ws`,
    ['music-game', `token.${token}`]
  );
  socket.addEventListener('message', event => {
    try {
      onMessage(JSON.parse(event.data));
    } catch {
      onError(new Error('The room sent an invalid update.'));
    }
  });
  socket.addEventListener('error', () => onError(new Error('Room connection was interrupted.')));
  return socket;
}
