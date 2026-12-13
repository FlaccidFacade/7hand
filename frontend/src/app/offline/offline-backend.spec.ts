import { Lobby } from '../services/lobby.service';
import { OfflineBackend } from './offline-backend';

describe('OfflineBackend', () => {
  const STORAGE_KEYS = ['7hand.offline.users', '7hand.offline.lobbies', 'currentUser', 'cookieConsent'];
  let backend: OfflineBackend;

  const call = (method: string, url: string, body: object = {}) => backend.handle(method, url, body);
  const registerHost = () => call('POST', '/api/user', { username: 'host1', password: 'secret123' }).body as { id: string };
  const startBotGame = () => {
    const host = registerHost();
    const lobby = call('POST', '/api/lobby', { userId: host.id }).body as Lobby;
    const started = call('POST', `/api/lobby/${lobby.lobbyId}/start-bot-game`, { userId: host.id }).body as Lobby;
    return { host, lobby, started };
  };

  beforeEach(() => {
    STORAGE_KEYS.forEach(key => localStorage.removeItem(key));
    backend = new OfflineBackend();
  });

  afterEach(() => STORAGE_KEYS.forEach(key => localStorage.removeItem(key)));

  it('should reject a second account with the same username', () => {
    registerHost();
    expect(call('POST', '/api/user', { username: 'HOST1', password: 'secret123' }).status).toBe(409);
  });

  it('should sign in a local player on first launch', () => {
    backend.prepareDevice();
    const saved = JSON.parse(localStorage.getItem('currentUser')!);
    expect(call('GET', `/api/user/${saved.id}`).status).toBe(200);
  });

  it('should fill the table with bots and deal every player 11 cards', () => {
    const { started } = startBotGame();
    expect(started.users.length).toBe(6);
    expect(started.users.filter(user => user.isBot).length).toBe(5);
    expect(started.gamestate?.botGame).toBeTrue();
    expect(Object.values(started.gamestate?.hands ?? {}).every(hand => hand.length === 11)).toBeTrue();
  });

  it('should not start a game with other people', () => {
    const { host, lobby } = startBotGame();
    expect(call('POST', `/api/lobby/${lobby.lobbyId}/start-game`, { userId: host.id }).status).toBe(409);
  });

  it('should reopen the game in progress, and keep its latest state', () => {
    expect(backend.resumePath()).toBe('lobby/main');
    expect(backend.activeLobby()).toBeNull();

    const { started } = startBotGame();
    backend.saveGameState(started.lobbyId, { ...started.gamestate!, currentTurn: 'bot-2' });

    expect(backend.resumePath()).toBe(`lobby/${started.lobbyId}`);
    const reloaded = call('GET', `/api/lobby/${started.lobbyId}`).body as Lobby;
    expect(reloaded.gamestate?.currentTurn).toBe('bot-2');
    expect(backend.activeLobby()?.gamestate?.currentTurn).toBe('bot-2');
  });
});
