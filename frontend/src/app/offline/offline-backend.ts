import { Injectable } from '@angular/core';
import { GameState, Lobby, LobbyPlayer } from '../services/lobby.service';
import { User } from '../services/user.service';
import { createGameDeck, shuffle } from '../services/game-logic';

export interface OfflineResponse {
  status: number;
  body: unknown;
}

type Body = Record<string, unknown>;
type StoredLobby = Lobby & { updatedAt: number };
type Handler = (params: string[], body: Body) => OfflineResponse;

const USERS_KEY = '7hand.offline.users';
const LOBBIES_KEY = '7hand.offline.lobbies';
const MAX_SAVED_LOBBIES = 5;
const MAX_PLAYERS = 6;
const CARDS_PER_PLAYER = 11;
const TOTAL_HANDS = 7;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const DEFAULT_USERNAME = 'player';

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Saving is best effort; the game keeps running without it
  }
}

function randomId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
}

function randomCode(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(6)), byte => CODE_ALPHABET[byte % CODE_ALPHABET.length]).join('');
}

const ok = (body: unknown, status = 200): OfflineResponse => ({ status, body });
const fail = (status: number, error: string): OfflineResponse => ({ status, body: { error } });
const text = (body: Body, key: string): string => (typeof body[key] === 'string' ? (body[key] as string).trim() : '');
const normalizeCode = (code: string): string => code.trim().toUpperCase();

function dealGame(players: LobbyPlayer[]): GameState {
  const ids = players.map(p => p.id);
  const deck = shuffle(createGameDeck(1));
  const perPlayer = <T>(value: () => T): Record<string, T> => Object.fromEntries(ids.map(id => [id, value()]));
  const hands = perPlayer(() => deck.splice(0, CARDS_PER_PLAYER));
  return {
    phase: 'playing',
    botGame: true,
    handNumber: 1,
    totalHands: TOTAL_HANDS,
    turnOrder: ids,
    currentTurn: ids[0],
    turnPhase: 'draw',
    hands,
    discardPile: deck.splice(0, 1),
    drawPile: deck,
    scores: perPlayer(() => 0),
    board: perPlayer(() => []),
    contractMelded: perPlayer(() => false),
    selectedContracts: perPlayer(() => null),
    completedContracts: perPlayer(() => []),
    bidsUsed: perPlayer(() => 0),
    removedContracts: perPlayer(() => []),
    startedAt: new Date().toISOString()
  };
}

/**
 * Stands in for the server when 7hand runs as a single file on a phone: accounts, lobbies and
 * the bot-game deal all live in this device's storage. Online play is not available.
 */
@Injectable({ providedIn: 'root' })
export class OfflineBackend {
  private readonly routes: [string, RegExp, Handler][] = [
    ['GET', /^\/health$/, () => ok({ api: 'offline', apiVersion: 'offline', db: 'device storage', dbVersion: null })],
    // Names are only ever shown to the person holding this phone, so no word lists are shipped
    ['GET', /^\/config\/profanity-rules$/, () => ok({ slurList: [], obfuscationPatterns: [] })],
    ['POST', /^\/user$/, (_, body) => this.register(body)],
    ['GET', /^\/users$/, () => ok(Object.values(this.users()))],
    ['GET', /^\/user\/username\/([^/]+)$/, ([name]) => this.userResponse(this.findUser(name))],
    ['GET', /^\/user\/([^/]+)$/, ([id]) => this.userResponse(this.users()[id])],
    ['PATCH', /^\/user\/([^/]+)$/, ([id], body) => this.updateUser(id, body)],
    ['DELETE', /^\/user\/([^/]+)$/, ([id]) => this.deleteUser(id)],
    ['POST', /^\/user\/[^/]+\/activity$/, () => ok({ success: true })],
    ['POST', /^\/auth\/login$/, (_, body) => this.login(body)],
    ['POST', /^\/lobby$/, (_, body) => this.createLobby(text(body, 'userId'))],
    ['GET', /^\/lobby\/([^/]+)$/, ([code]) => this.lobbyResponse(this.lobbies()[normalizeCode(code)])],
    ['DELETE', /^\/lobby\/([^/]+)$/, ([code]) => this.deleteLobby(code)],
    ['POST', /^\/lobby\/([^/]+)\/join$/, ([code], body) => this.join(code, text(body, 'userId'))],
    ['POST', /^\/lobby\/([^/]+)\/start-bot-game$/, ([code], body) => this.startBotGame(code, text(body, 'userId'))],
    ['POST', /^\/lobby\/[^/]+\/start-game$/, () => fail(409, 'Playing with other people needs the online version of 7hand')],
    ['PUT', /^\/lobby\/([^/]+)\/gamestate$/, ([code], body) => this.putGameState(code, body)],
    ['POST', /^\/lobby\/([^/]+)\/leave$/, ([code], body) => this.leave(code, text(body, 'userId'))],
    // There are never other people to signal, so these only keep the connection code quiet
    ['POST', /^\/lobby\/[^/]+\/(notify-joined|notify-left|signal)$/, () => ok({ success: true })],
    ['GET', /^\/lobby\/[^/]+\/signal\/[^/]+$/, () => ok([])]
  ];

  handle(method: string, url: string, body: unknown): OfflineResponse {
    const path = url.split('?')[0].replace(/^\/api/, '');
    const payload: Body = typeof body === 'object' && body !== null ? (body as Body) : {};
    for (const [routeMethod, pattern, handler] of this.routes) {
      const match = routeMethod === method.toUpperCase() ? pattern.exec(path) : null;
      if (match) {
        return handler(match.slice(1).map(decodeURIComponent), payload);
      }
    }
    return fail(404, 'Not available offline');
  }

  /** Where a fresh launch should go: back into the game that was in progress, if there is one. */
  resumePath(): string {
    const active = this.activeLobby();
    return active ? `lobby/${active.lobbyId}` : 'lobby/main';
  }

  /** The game that was in progress, so the first screen can show it instead of flashing the landing page. */
  activeLobby(): Lobby | null {
    const active = Object.values(this.lobbies())
      .filter(lobby => lobby.started && lobby.gamestate?.phase !== 'gameOver')
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];
    return active ? this.serialize(active) : null;
  }

  /** Keeps the latest game state of a lobby so a reloaded page can pick the game back up. */
  saveGameState(code: string, gamestate: GameState): void {
    const lobbies = this.lobbies();
    const lobby = lobbies[normalizeCode(code)];
    if (lobby?.started) {
      lobby.gamestate = gamestate;
      this.saveLobby(lobbies, lobby);
    }
  }

  /** Signs in a local player on first launch, so the game opens straight to the table. */
  prepareDevice(): void {
    try {
      if (!localStorage.getItem('cookieConsent')) {
        const preferences = { essential: true, analytics: false, advertising: false, personalized: false };
        localStorage.setItem('cookieConsent', JSON.stringify({ timestamp: new Date().toISOString(), preferences }));
      }
      const signedIn = this.users()[this.savedUserId() ?? ''];
      if (!signedIn) {
        const user = this.findUser(DEFAULT_USERNAME) ?? this.createUser(DEFAULT_USERNAME, 'Player');
        localStorage.setItem('currentUser', JSON.stringify(user));
      }
    } catch {
      // Without storage the player can still register from the first screen
    }
  }

  private savedUserId(): string | null {
    try {
      return JSON.parse(localStorage.getItem('currentUser') ?? 'null')?.id ?? null;
    } catch {
      return null;
    }
  }

  private users(): Record<string, User> {
    return read<Record<string, User>>(USERS_KEY, {});
  }

  private lobbies(): Record<string, StoredLobby> {
    return read<Record<string, StoredLobby>>(LOBBIES_KEY, {});
  }

  private findUser(username: string): User | undefined {
    return Object.values(this.users()).find(user => user.username.toLowerCase() === username.toLowerCase());
  }

  private createUser(username: string, displayName: string): User {
    const now = new Date().toISOString();
    const user: User = {
      id: randomId(),
      username,
      displayName,
      coins: 0,
      stats: { gamesPlayed: 0, gamesWon: 0, gamesLost: 0 },
      createdAt: now,
      lastActive: now
    };
    write(USERS_KEY, { ...this.users(), [user.id]: user });
    return user;
  }

  private userResponse(user: User | undefined): OfflineResponse {
    return user ? ok(user) : fail(404, 'User not found');
  }

  // Accounts live only on this device, so there is no password to keep or check
  private register(body: Body): OfflineResponse {
    const username = text(body, 'username');
    if (!username || !text(body, 'password')) {
      return fail(400, 'Username and password are required');
    }
    if (!/^[a-zA-Z0-9_-]{3,20}$/.test(username)) {
      return fail(400, 'Username must be 3-20 letters, numbers, hyphens or underscores');
    }
    if (this.findUser(username)) {
      return fail(409, 'Username already exists');
    }
    return ok(this.createUser(username, text(body, 'displayName').slice(0, 30) || username), 201);
  }

  private updateUser(id: string, body: Body): OfflineResponse {
    const users = this.users();
    const user = users[id];
    if (!user) {
      return fail(404, 'User not found');
    }
    const updated: User = {
      ...user,
      displayName: text(body, 'displayName').slice(0, 30) || user.displayName,
      coins: typeof body['coins'] === 'number' ? body['coins'] : user.coins,
      stats: { ...user.stats, ...(body['stats'] as Partial<User['stats']> | undefined) }
    };
    write(USERS_KEY, { ...users, [id]: updated });
    return ok(updated);
  }

  private deleteUser(id: string): OfflineResponse {
    const { [id]: _removed, ...rest } = this.users();
    write(USERS_KEY, rest);
    return ok({ success: true });
  }

  private login(body: Body): OfflineResponse {
    const user = this.findUser(text(body, 'username'));
    if (!user) {
      return fail(401, 'Invalid username or password');
    }
    return ok({ success: true, user, lobby: this.serialize(this.newLobby(user)) });
  }

  private createLobby(userId: string): OfflineResponse {
    if (!userId) {
      return fail(400, 'User ID required');
    }
    const user = this.users()[userId];
    return user ? ok(this.serialize(this.newLobby(user))) : fail(404, 'User not found');
  }

  private newLobby(host: User): StoredLobby {
    const lobbies = this.lobbies();
    let code = randomCode();
    while (lobbies[code]) {
      code = randomCode();
    }
    const lobby: StoredLobby = {
      lobbyId: code,
      users: [{ id: host.id, username: host.username, displayName: host.displayName }],
      started: false,
      gamestate: null,
      updatedAt: Date.now()
    };
    this.saveLobby(lobbies, lobby);
    return lobby;
  }

  private lobbyResponse(lobby: StoredLobby | undefined): OfflineResponse {
    return lobby ? ok(this.serialize(lobby)) : fail(404, 'Lobby not found');
  }

  private join(code: string, userId: string): OfflineResponse {
    const lobbies = this.lobbies();
    const lobby = lobbies[normalizeCode(code)];
    const user = this.users()[userId];
    if (!userId) {
      return fail(400, 'User ID required');
    }
    if (!user) {
      return fail(404, 'User not found');
    }
    if (!lobby) {
      return fail(404, 'Lobby not found');
    }
    if (!lobby.users.some(u => u.id === userId)) {
      if (lobby.started) {
        return fail(409, 'Game already started');
      }
      if (lobby.users.length >= MAX_PLAYERS) {
        return fail(409, 'Lobby is full');
      }
      lobby.users.push({ id: user.id, username: user.username, displayName: user.displayName });
    }
    this.saveLobby(lobbies, lobby);
    return ok(this.serialize(lobby));
  }

  private startBotGame(code: string, userId: string): OfflineResponse {
    const lobbies = this.lobbies();
    const lobby = lobbies[normalizeCode(code)];
    if (!userId) {
      return fail(400, 'User ID required');
    }
    if (!lobby) {
      return fail(404, 'Lobby not found');
    }
    if (lobby.users[0]?.id !== userId) {
      return fail(403, 'Only the host can start a bot game');
    }
    if (lobby.started) {
      return fail(409, 'Game already started');
    }
    if (lobby.users.filter(u => !u.isBot).length > 1) {
      return fail(409, 'Bot games can only be started without other players');
    }

    for (let n = 1; lobby.users.length < MAX_PLAYERS; n++) {
      lobby.users.push({ id: `bot-${n}`, username: `bot${n}`, displayName: `Bot ${n}`, isBot: true });
    }
    lobby.users.forEach((user, index) => (user.position = index));
    lobby.gamestate = dealGame(lobby.users);
    lobby.started = true;
    this.saveLobby(lobbies, lobby);
    return ok(this.serialize(lobby));
  }

  private putGameState(code: string, body: Body): OfflineResponse {
    const lobbies = this.lobbies();
    const lobby = lobbies[normalizeCode(code)];
    const userId = text(body, 'userId');
    const gamestate = body['gamestate'];
    if (!userId) {
      return fail(400, 'User ID required');
    }
    if (typeof gamestate !== 'object' || gamestate === null || Array.isArray(gamestate)) {
      return fail(400, 'Invalid game state');
    }
    if (!lobby) {
      return fail(404, 'Lobby not found');
    }
    if (!lobby.users.some(u => u.id === userId)) {
      return fail(403, 'Not a member of this lobby');
    }
    if (!lobby.started) {
      return fail(409, 'Game not started');
    }
    lobby.gamestate = gamestate as GameState;
    this.saveLobby(lobbies, lobby);
    return ok({ success: true });
  }

  private leave(code: string, userId: string): OfflineResponse {
    const lobbies = this.lobbies();
    const lobby = lobbies[normalizeCode(code)];
    if (!userId) {
      return fail(400, 'User ID required');
    }
    if (!lobby) {
      return fail(404, 'Lobby not found');
    }
    lobby.users = lobby.users.filter(u => u.id !== userId);
    if (lobby.users.some(u => !u.isBot)) {
      this.saveLobby(lobbies, lobby);
    } else {
      this.deleteLobby(code);
    }
    return ok({ success: true });
  }

  private deleteLobby(code: string): OfflineResponse {
    const { [normalizeCode(code)]: _removed, ...rest } = this.lobbies();
    write(LOBBIES_KEY, rest);
    return ok({ success: true });
  }

  // Only the newest few lobbies are kept so storage never fills up
  private saveLobby(lobbies: Record<string, StoredLobby>, lobby: StoredLobby): void {
    lobby.updatedAt = Date.now();
    const newest = Object.values({ ...lobbies, [lobby.lobbyId]: lobby })
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_SAVED_LOBBIES);
    write(LOBBIES_KEY, Object.fromEntries(newest.map(saved => [saved.lobbyId, saved])));
  }

  private serialize({ updatedAt: _updatedAt, ...lobby }: StoredLobby): Lobby {
    return lobby;
  }
}
