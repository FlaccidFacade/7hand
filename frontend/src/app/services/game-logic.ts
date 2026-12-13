import { Card, GameState, Meld } from './lobby.service';
import {
  ContractRequirement,
  CONTRACT_ROUNDS,
  buildRun,
  buildSet,
  contractDifficulty,
  contractForRound,
  describeContract,
  isJoker,
  layOffCardsOnMeld,
  rankValue
} from './melds';

export type DrawSource = 'deck' | 'discard';

export interface MeldGroup {
  type: 'set' | 'run';
  cardIds: string[];
}

const RANK_VALUE: Record<string, number> = {
  A: 1, '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7,
  '8': 8, '9': 9, '10': 10, J: 11, Q: 12, K: 13
};

const SUITS = ['hearts', 'diamonds', 'clubs', 'spades'];
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];

export const BIDS_PER_HAND = 3;
/** Declared bid cards a player may hold at once; only BIDS_PER_HAND of them can be spent per hand. */
export const MAX_DECLARED_BIDS = 20;

/** Spends one of the player's bids for the current hand. */
export function useBid(state: GameState, playerId: string): GameState {
  const used = state.bidsUsed?.[playerId] ?? 0;
  if (state.phase !== 'playing' || used >= BIDS_PER_HAND) {
    throw new Error('No bids available');
  }
  return { ...state, bidsUsed: { ...state.bidsUsed, [playerId]: used + 1 } };
}

export const WILD_SUIT = 'any';

// A declared bid matches a card of its rank; a wild bid ('any' suit) matches every suit
const bidMatches = (bid: Card, card: Card) =>
  !isJoker(card) && bid.rank === card.rank && (bid.suit === WILD_SUIT || bid.suit === card.suit);

// Prefers the exact-suit bid over a wild one so the wild bid stays available for other cards
function findMatchingBid(intents: Card[], card: Card): number {
  const exact = intents.findIndex(c => c.suit !== WILD_SUIT && bidMatches(c, card));
  return exact >= 0 ? exact : intents.findIndex(c => bidMatches(c, card));
}

// Jokers cannot be bid on; a bid names a real rank in a real suit or in any suit
function isBiddableFace(suit: string, rank: string): boolean {
  return (suit === WILD_SUIT || SUITS.includes(suit)) && RANKS.includes(rank);
}

// Uses the smallest serial not already taken, so ids stay unique after a bid is cancelled and redeclared
function nextBidId(playerId: string, suit: string, rank: string, intents: Card[]): string {
  const taken = new Set(intents.map(c => c.id));
  let serial = 1;
  while (taken.has(`bid-${playerId}-${suit}-${rank}-${serial}`)) {
    serial++;
  }
  return `bid-${playerId}-${suit}-${rank}-${serial}`;
}

/** Declares intent to bid on a card face; each player may hold 20 declared bids at once. */
export function declareBid(state: GameState, playerId: string, suit: string, rank: string): GameState {
  const intents = state.bidIntents?.[playerId] ?? [];
  if (hasMetContract(state, playerId)) {
    throw new Error('You cannot bid after melding your contract');
  }
  if (state.phase !== 'playing') {
    throw new Error('Bids can only be declared during a hand');
  }
  if (!isBiddableFace(suit, rank)) {
    throw new Error('Choose a valid card to bid on');
  }
  if (intents.length >= MAX_DECLARED_BIDS) {
    throw new Error('Bid limit reached');
  }
  const card: Card = { id: nextBidId(playerId, suit, rank, intents), suit, rank };
  return { ...state, bidIntents: { ...state.bidIntents, [playerId]: [...intents, card] } };
}

export function cancelBid(state: GameState, playerId: string, bidId: string): GameState {
  const intents = state.bidIntents?.[playerId] ?? [];
  return { ...state, bidIntents: { ...state.bidIntents, [playerId]: intents.filter(c => c.id !== bidId) } };
}

/** The next player (in turn order after the current one) whose declared bid matches the top discard. */
export function pendingBidder(state: GameState | null): string | null {
  if (!state || state.phase !== 'playing' || state.turnPhase !== 'draw') {
    return null;
  }
  const top = state.discardPile?.[state.discardPile.length - 1];
  const order = state.turnOrder ?? [];
  if (!top || !state.currentTurn) {
    return null;
  }
  const start = order.indexOf(state.currentTurn);
  for (let i = 1; i < order.length; i++) {
    const id = order[(start + i) % order.length];
    const intents = state.bidIntents?.[id] ?? [];
    if (!hasMetContract(state, id) && (state.bidsUsed?.[id] ?? 0) < BIDS_PER_HAND && intents.some(c => bidMatches(c, top))) {
      return id;
    }
  }
  return null;
}

/** The current player allows the pending bid; the bidder must still confirm or withdraw it. */
export function offerBid(state: GameState): GameState {
  const bidder = pendingBidder(state);
  if (!bidder || state.bidOffer) {
    throw new Error('No bid to offer');
  }
  return { ...state, bidOffer: { bidderId: bidder } };
}

/** The bidder changes their mind: the matching declared bid is dropped and the current player carries on. */
export function withdrawBid(state: GameState, playerId: string): GameState {
  if (state.bidOffer?.bidderId !== playerId) {
    throw new Error('No bid offer for this player');
  }
  const top = state.discardPile?.[state.discardPile.length - 1];
  const intents = [...(state.bidIntents?.[playerId] ?? [])];
  const matched = top ? findMatchingBid(intents, top) : -1;
  if (matched >= 0) {
    intents.splice(matched, 1);
  }
  return { ...state, bidOffer: undefined, bidIntents: { ...state.bidIntents, [playerId]: intents } };
}

/**
 * The bidder confirms the offered bid: the bidder takes the top discard and the top deck card,
 * spends one bid, and the newly revealed discard may trigger another bid.
 */
export function acceptBid(state: GameState): GameState {
  const bidder = pendingBidder(state);
  if (!bidder || state.bidOffer?.bidderId !== bidder) {
    throw new Error('No bid to accept');
  }
  let drawPile = [...(state.drawPile ?? [])];
  const discardPile = [...(state.discardPile ?? [])];
  const faceUp = discardPile.pop() as Card;
  if (drawPile.length === 0 && discardPile.length > 1) {
    const top = discardPile.pop() as Card;
    drawPile = shuffle(discardPile.splice(0));
    discardPile.push(top);
  }
  const mystery = drawPile.shift();
  const intents = [...(state.bidIntents?.[bidder] ?? [])];
  const matched = findMatchingBid(intents, faceUp);
  if (matched >= 0) {
    intents.splice(matched, 1);
  }
  const gained = mystery ? [faceUp, mystery] : [faceUp];
  return {
    ...state,
    drawPile,
    discardPile,
    hands: { ...state.hands, [bidder]: [...(state.hands?.[bidder] ?? []), ...gained] },
    bidsUsed: { ...state.bidsUsed, [bidder]: (state.bidsUsed?.[bidder] ?? 0) + 1 },
    bidIntents: { ...state.bidIntents, [bidder]: intents },
    bidOffer: undefined
  };
}

/** Penalty points a card costs when left in hand: Joker 15, Ace 11, J-K 10, others face value. */
export function cardPoints(card: Card): number {
  if (isJoker(card)) {
    return 15;
  }
  if (card.rank === 'A') {
    return 11;
  }
  if (['J', 'Q', 'K'].includes(card.rank)) {
    return 10;
  }
  return Number(card.rank) || 0;
}

export function handPoints(cards: Card[] | undefined): number {
  return (cards ?? []).reduce((sum, card) => sum + cardPoints(card), 0);
}

function randomIndex(maxExclusive: number): number {
  return crypto.getRandomValues(new Uint32Array(1))[0] % maxExclusive;
}

export function shuffle<T>(items: T[]): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = randomIndex(i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

export function isPlayersTurn(state: GameState | null, playerId: string | null): boolean {
  return !!state && !!playerId && state.currentTurn === playerId;
}

export function canDraw(state: GameState | null, playerId: string | null): boolean {
  return isPlayersTurn(state, playerId) && state?.turnPhase === 'draw' && !state?.bidOffer;
}

export function canDiscard(state: GameState | null, playerId: string | null): boolean {
  return isPlayersTurn(state, playerId) && state?.turnPhase === 'discard';
}

export function isHandOver(state: GameState | null): boolean {
  return state?.phase === 'handOver' || state?.phase === 'gameOver';
}

function availableContracts(state: GameState, playerId: string): number[] {
  const completed = state.completedContracts?.[playerId] ?? [];
  const removed = state.removedContracts?.[playerId] ?? [];
  return CONTRACT_ROUNDS.filter(round => !completed.includes(round) && !removed.includes(round));
}

export function hasMetContract(state: GameState, playerId: string): boolean {
  return !!state.contractMelded?.[playerId];
}

// An early finish removes the easiest remaining contract from each player who has not melded it.
function finishHand(state: GameState, winnerId: string): GameState {
  const removedContracts = { ...state.removedContracts };
  for (const playerId of state.turnOrder ?? []) {
    if (hasMetContract(state, playerId)) {
      continue;
    }
    const easiest = availableContracts(state, playerId).sort((a, b) => contractDifficulty(a) - contractDifficulty(b))[0];
    if (easiest !== undefined) {
      removedContracts[playerId] = [...(removedContracts[playerId] ?? []), easiest];
    }
  }
  const phase = (state.handNumber ?? 1) >= (state.totalHands ?? 7) ? 'gameOver' : 'handOver';
  // Lowest total wins: the winner adds nothing, everyone else adds the cards still in hand
  const scores = { ...state.scores };
  for (const playerId of state.turnOrder ?? []) {
    scores[playerId] = (scores[playerId] ?? 0) + (playerId === winnerId ? 0 : handPoints(state.hands?.[playerId]));
  }
  return { ...state, phase, winnerId, removedContracts, scores, turnPhase: 'over' };
}

/** Selects the contract the player will meld this round. */
export function selectContract(state: GameState, playerId: string, roundNumber: number): GameState {
  if (state.phase !== 'playing' || hasMetContract(state, playerId)) {
    throw new Error('You cannot change your contract choice now');
  }
  if (!availableContracts(state, playerId).includes(roundNumber)) {
    throw new Error('That contract is no longer available');
  }
  return { ...state, selectedContracts: { ...state.selectedContracts, [playerId]: roundNumber } };
}

/** Deals the next hand while preserving each player's completed and removed contracts. */
export function startNextHand(state: GameState): GameState {
  if (state.phase !== 'handOver') {
    throw new Error('The current hand is not over');
  }
  const handNumber = (state.handNumber ?? 1) + 1;
  if (handNumber > (state.totalHands ?? 7)) {
    return { ...state, phase: 'gameOver', turnPhase: 'over' };
  }

  const turnOrder = state.turnOrder ?? [];
  if (turnOrder.length === 0) {
    throw new Error('At least one player is required');
  }
  const deck = shuffle(createGameDeck(handNumber));
  const hands: Record<string, Card[]> = {};
  turnOrder.forEach(playerId => {
    hands[playerId] = deck.splice(0, 11);
  });
  const discardPile = deck.splice(0, 1);
  const firstPlayer = turnOrder[(handNumber - 1) % turnOrder.length];

  return {
    ...state,
    phase: 'playing',
    handNumber,
    currentTurn: firstPlayer,
    turnPhase: 'draw',
    hands,
    drawPile: deck,
    discardPile,
    board: Object.fromEntries(turnOrder.map(playerId => [playerId, []])),
    contractMelded: Object.fromEntries(turnOrder.map(playerId => [playerId, false])),
    selectedContracts: Object.fromEntries(turnOrder.map(playerId => [playerId, null])),
    bidsUsed: Object.fromEntries(turnOrder.map(playerId => [playerId, 0])),
    bidIntents: Object.fromEntries(turnOrder.map(playerId => [playerId, []])),
    winnerId: undefined
  };
}

export function createGameDeck(handNumber: number): Card[] {
  const deck: Card[] = [];
  for (let copy = 0; copy < 2; copy++) {
    for (const suit of SUITS) {
      for (const rank of RANKS) {
        deck.push({ id: `hand-${handNumber}-${copy}-${suit}-${rank}`, suit, rank });
      }
    }
  }
  for (let joker = 0; joker < 4; joker++) {
    deck.push({ id: `hand-${handNumber}-joker-${joker}`, suit: 'joker', rank: 'JOKER' });
  }
  return deck;
}

/**
 * Adds either the face-down deck card or the top face-up discard to the player's hand.
 * When the deck is empty, the discard pile (minus its top card) is reshuffled into a new deck.
 */
export function drawCard(state: GameState, playerId: string, source: DrawSource): GameState {
  if (!canDraw(state, playerId)) {
    throw new Error('It is not time to draw');
  }

  let drawPile = [...(state.drawPile ?? [])];
  let discardPile = [...(state.discardPile ?? [])];
  let card: Card | undefined;

  if (source === 'discard') {
    card = discardPile.pop();
  } else {
    if (drawPile.length === 0) {
      const top = discardPile.pop();
      drawPile = shuffle(discardPile);
      discardPile = top ? [top] : [];
    }
    card = drawPile.shift();
  }
  if (!card) {
    throw new Error('No card available to draw');
  }

  const hand = state.hands?.[playerId] ?? [];
  return {
    ...state,
    drawPile,
    discardPile,
    hands: { ...state.hands, [playerId]: [...hand, card] },
    turnPhase: 'discard'
  };
}

/** Throws a card face up onto the discard pile and passes the turn to the next player. */
export function discardCard(state: GameState, playerId: string, cardId: string): GameState {
  if (!canDiscard(state, playerId)) {
    throw new Error('It is not time to discard');
  }
  const hand = state.hands?.[playerId] ?? [];
  const card = hand.find(c => c.id === cardId);
  if (!card) {
    throw new Error('Card is not in the hand');
  }

  const remaining = hand.filter(c => c.id !== cardId);
  const thrown: GameState = {
    ...state,
    discardPile: [...(state.discardPile ?? []), card],
    hands: { ...state.hands, [playerId]: remaining }
  };
  if (remaining.length === 0) {
    return finishHand(thrown, playerId);
  }

  const order = state.turnOrder ?? [];
  const next = order.length > 0 ? order[(order.indexOf(playerId) + 1) % order.length] : playerId;
  return { ...thrown, currentTurn: next, turnPhase: 'draw' };
}

function takeCards(hand: Card[], cardIds: string[], taken: Set<string>): Card[] {
  return cardIds.map(id => {
    const card = hand.find(c => c.id === id);
    if (!card || taken.has(id)) {
      throw new Error('Card is not in your hand');
    }
    taken.add(id);
    return card;
  });
}

function assertCanPlayCards(state: GameState, playerId: string): void {
  if (!canDiscard(state, playerId)) {
    throw new Error('Draw a card before melding or laying off');
  }
}

/** Melds new sets and runs from the hand onto the player's space on the table. */
export function playMelds(state: GameState, playerId: string, groups: MeldGroup[]): GameState {
  assertCanPlayCards(state, playerId);
  if (groups.length === 0) {
    throw new Error('Choose cards to meld');
  }

  const hand = state.hands?.[playerId] ?? [];
  const taken = new Set<string>();
  const melds: Meld[] = groups.map(group => {
    const cards = takeCards(hand, group.cardIds, taken);
    const result = group.type === 'set' ? buildSet(cards) : buildRun(cards);
    if ('error' in result) {
      throw new Error(result.error);
    }
    return result.meld;
  });

  if (!hasMetContract(state, playerId)) {
    const roundNumber = state.selectedContracts
      ? state.selectedContracts[playerId]
      : state.handNumber ?? 1;
    if (roundNumber === null || roundNumber === undefined) {
      throw new Error('Choose an available contract before melding');
    }
    if (!availableContracts(state, playerId).includes(roundNumber)) {
      throw new Error('That contract is no longer available');
    }
    const requirement = contractForRound(roundNumber);
    const sets = melds.filter(m => m.type === 'set').length;
    const runs = melds.filter(m => m.type === 'run').length;
    if (sets !== requirement.sets || runs !== requirement.runs) {
      throw new Error(`Contract ${roundNumber} requires exactly ${describeContract(requirement)} to meld the contract`);
    }
  }

  const remaining = hand.filter(c => !taken.has(c.id));
  const selectedContract = state.selectedContracts?.[playerId] ?? state.handNumber ?? 1;
  const completedContracts = !hasMetContract(state, playerId) && state.completedContracts
    ? { ...state.completedContracts, [playerId]: [...(state.completedContracts[playerId] ?? []), selectedContract] }
    : state.completedContracts;
  const next: GameState = {
    ...state,
    hands: { ...state.hands, [playerId]: remaining },
    board: { ...state.board, [playerId]: [...(state.board?.[playerId] ?? []), ...melds] },
    contractMelded: { ...state.contractMelded, [playerId]: true },
    completedContracts
  };
  return remaining.length === 0 ? finishHand(next, playerId) : next;
}

/** Lays off cards from the hand onto any set or run already on the table. */
export function layOffCards(
  state: GameState,
  playerId: string,
  ownerId: string,
  meldId: string,
  cardIds: string[]
): GameState {
  assertCanPlayCards(state, playerId);
  if (!hasMetContract(state, playerId)) {
    throw new Error('Meld the contract before laying off cards onto other melds');
  }
  const melds = state.board?.[ownerId] ?? [];
  const index = melds.findIndex(m => m.id === meldId);
  if (index < 0) {
    throw new Error('That meld is not on the table');
  }

  const hand = state.hands?.[playerId] ?? [];
  const taken = new Set<string>();
  const cards = takeCards(hand, cardIds, taken);
  const result = layOffCardsOnMeld(melds[index], cards);
  if ('error' in result) {
    throw new Error(result.error);
  }

  const remaining = hand.filter(c => !taken.has(c.id));
  const next: GameState = {
    ...state,
    hands: { ...state.hands, [playerId]: remaining },
    board: { ...state.board, [ownerId]: melds.map((m, i) => (i === index ? result.meld : m)) }
  };
  return remaining.length === 0 ? finishHand(next, playerId) : next;
}

function chooseBotSource(state: GameState, botId: string): DrawSource {
  const pile = state.discardPile ?? [];
  const top = pile[pile.length - 1];
  const hand = state.hands?.[botId] ?? [];
  return top && hand.some(c => c.rank === top.rank) ? 'discard' : 'deck';
}

function chooseBotDiscard(state: GameState, botId: string): Card {
  const hand = state.hands?.[botId] ?? [];
  const counts = new Map<string, number>();
  hand.forEach(c => counts.set(c.rank, (counts.get(c.rank) ?? 0) + 1));

  const candidates = hand.filter(c => c.rank !== 'JOKER');
  const unmatched = candidates.filter(c => counts.get(c.rank) === 1);
  const pool = unmatched.length > 0 ? unmatched : candidates.length > 0 ? candidates : hand;
  return pool.reduce((worst, c) =>
    (RANK_VALUE[c.rank] ?? 0) > (RANK_VALUE[worst.rank] ?? 0) ? c : worst
  );
}

interface Candidate {
  type: 'set' | 'run';
  cardIds: string[];
  jokersNeeded: number;
}

function setCandidates(naturals: Card[], jokerCount: number): Candidate[] {
  const byRank = new Map<string, Card[]>();
  naturals.forEach(c => byRank.set(c.rank, [...(byRank.get(c.rank) ?? []), c]));

  const found: Candidate[] = [];
  byRank.forEach(cards => {
    if (cards.length >= 3) {
      found.push({ type: 'set', cardIds: cards.slice(0, 3).map(c => c.id), jokersNeeded: 0 });
      if (cards.length > 3) {
        found.push({ type: 'set', cardIds: cards.map(c => c.id), jokersNeeded: 0 });
      }
    }
    if (cards.length >= 2 && jokerCount >= 1) {
      found.push({ type: 'set', cardIds: cards.slice(0, 2).map(c => c.id), jokersNeeded: 1 });
    }
  });
  return found;
}

function runCandidates(naturals: Card[], jokerCount: number): Candidate[] {
  const found: Candidate[] = [];
  for (const suit of new Set(naturals.map(c => c.suit))) {
    const ofSuit = naturals.filter(c => c.suit === suit);
    for (const aceHigh of [false, true]) {
      const byValue = new Map(ofSuit.map(c => [rankValue(c.rank, aceHigh), c]));
      for (let low = 1; low <= 11; low++) {
        for (let high = low + 3; high <= 14; high++) {
          if (!byValue.has(low) || !byValue.has(high)) {
            continue;
          }
          const present: Card[] = [];
          for (let v = low; v <= high; v++) {
            const card = byValue.get(v);
            if (card) present.push(card);
          }
          const missing = high - low + 1 - present.length;
          if (missing <= jokerCount && missing <= present.length) {
            found.push({ type: 'run', cardIds: present.map(c => c.id), jokersNeeded: missing });
          }
        }
      }
    }
  }
  return found;
}

// Finds non-overlapping meld groups that satisfy a contract.
function findContractMelds(hand: Card[], requirement: ContractRequirement): MeldGroup[] | null {
  const jokers = hand.filter(isJoker);
  const naturals = hand.filter(c => !isJoker(c));
  const sets = setCandidates(naturals, jokers.length);
  const runs = runCandidates(naturals, jokers.length);
  const wanted: Array<'set' | 'run'> = [
    ...Array<'set'>(requirement.sets).fill('set'),
    ...Array<'run'>(requirement.runs).fill('run')
  ];

  const search = (i: number, used: Set<string>, chosen: MeldGroup[]): MeldGroup[] | null => {
    if (i === wanted.length) {
      return chosen;
    }
    for (const candidate of wanted[i] === 'run' ? runs : sets) {
      if (candidate.cardIds.some(id => used.has(id))) {
        continue;
      }
      const jokerIds = jokers.filter(j => !used.has(j.id)).slice(0, candidate.jokersNeeded).map(j => j.id);
      if (jokerIds.length < candidate.jokersNeeded) {
        continue;
      }
      const ids = [...candidate.cardIds, ...jokerIds];
      ids.forEach(id => used.add(id));
      const result = search(i + 1, used, [...chosen, { type: candidate.type, cardIds: ids }]);
      if (result) {
        return result;
      }
      ids.forEach(id => used.delete(id));
    }
    return null;
  };
  return search(0, new Set(), []);
}

// A bot melds its contract when possible, or lays off cards onto melds already on the table.
function botPlayCards(state: GameState, botId: string): GameState | null {
  const hand = state.hands?.[botId] ?? [];

  if (!hasMetContract(state, botId)) {
    let choice = state.selectedContracts?.[botId] ?? null;
    if (!choice) {
      const options = availableContracts(state, botId);
      choice = options.find(option => findContractMelds(hand, contractForRound(option))) ?? options[0] ?? null;
      if (choice !== null) {
        state = selectContract(state, botId, choice);
      }
    }
    if (choice === null) {
      return null;
    }
    const groups = findContractMelds(hand, contractForRound(choice));
    if (!groups) {
      return null;
    }
    try {
      return playMelds(state, botId, groups);
    } catch {
      return null;
    }
  }

  for (const card of hand.filter(c => !isJoker(c))) {
    for (const [ownerId, melds] of Object.entries(state.board ?? {})) {
      for (const meld of melds) {
        if (!('meld' in layOffCardsOnMeld(meld, [card]))) {
          continue;
        }
        return layOffCards(state, botId, ownerId, meld.id, [card.id]);
      }
    }
  }
  return null;
}

/** Plays the next step (draw, meld/lay off, or discard) for a computer player. */
export function playBotStep(state: GameState, botId: string): GameState {
  if (canDraw(state, botId)) {
    if (pendingBidder(state) && !state.bidOffer && chooseBotSource(state, botId) !== 'discard') {
      return offerBid(state);
    }
    return drawCard(state, botId, chooseBotSource(state, botId));
  }
  return botPlayCards(state, botId) ?? discardCard(state, botId, chooseBotDiscard(state, botId).id);
}

/**
 * A move a player asks the host to make. Only the player's intent travels over the network;
 * the host validates it against the authoritative state and broadcasts the result.
 * Dealing the next hand is deliberately absent: only the host ever does that.
 */
export type GameMove =
  | { type: 'draw'; source: DrawSource }
  | { type: 'discard'; cardId: string }
  | { type: 'meld'; groups: MeldGroup[] }
  | { type: 'layOff'; ownerId: string; meldId: string; cardIds: string[] }
  | { type: 'selectContract'; round: number }
  | { type: 'declareBid'; suit: string; rank: string }
  | { type: 'cancelBid'; bidId: string }
  | { type: 'offerBid' }
  | { type: 'acceptBid' }
  | { type: 'withdrawBid' };

const MAX_ID_LENGTH = 128;
const MAX_MELD_GROUPS = 12;
const MAX_CARDS_PER_GROUP = 30;

const isId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_LENGTH;

const isIdList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.length > 0 && value.length <= MAX_CARDS_PER_GROUP && value.every(isId);

function parseMeldGroups(value: unknown): MeldGroup[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_MELD_GROUPS) {
    return null;
  }
  const groups: MeldGroup[] = [];
  for (const entry of value) {
    const group = (typeof entry === 'object' && entry !== null ? entry : {}) as Record<string, unknown>;
    const type = group['type'];
    const cardIds = group['cardIds'];
    if ((type !== 'set' && type !== 'run') || !isIdList(cardIds)) {
      return null;
    }
    groups.push({ type, cardIds: [...cardIds] });
  }
  return groups;
}

/**
 * Validates untrusted network input and returns a clean copy of the move, or null when it is
 * malformed. Unknown move types and extra properties are dropped.
 */
export function parseMove(value: unknown): GameMove | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const raw = value as Record<string, unknown>;
  switch (raw['type']) {
    case 'draw': {
      const source = raw['source'];
      return source === 'deck' || source === 'discard' ? { type: 'draw', source } : null;
    }
    case 'discard': {
      const cardId = raw['cardId'];
      return isId(cardId) ? { type: 'discard', cardId } : null;
    }
    case 'meld': {
      const groups = parseMeldGroups(raw['groups']);
      return groups ? { type: 'meld', groups } : null;
    }
    case 'layOff': {
      const { ownerId, meldId, cardIds } = raw;
      return isId(ownerId) && isId(meldId) && isIdList(cardIds)
        ? { type: 'layOff', ownerId, meldId, cardIds: [...cardIds] }
        : null;
    }
    case 'selectContract': {
      const round = raw['round'];
      return typeof round === 'number' && CONTRACT_ROUNDS.includes(round) ? { type: 'selectContract', round } : null;
    }
    case 'declareBid': {
      const { suit, rank } = raw;
      return typeof suit === 'string' && typeof rank === 'string' && isBiddableFace(suit, rank)
        ? { type: 'declareBid', suit, rank }
        : null;
    }
    case 'cancelBid': {
      const bidId = raw['bidId'];
      return isId(bidId) ? { type: 'cancelBid', bidId } : null;
    }
    case 'offerBid':
    case 'acceptBid':
    case 'withdrawBid':
      return { type: raw['type'] };
    default:
      return null;
  }
}

/**
 * Applies a move on behalf of `playerId` and returns the next state, or throws when the move is
 * not allowed. The caller must take `playerId` from the verified connection, never from the payload.
 */
export function applyMove(state: GameState, playerId: string, move: GameMove): GameState {
  const turnOrder = state.turnOrder ?? [];
  if (!turnOrder.includes(playerId)) {
    throw new Error('You are not part of this game');
  }
  switch (move.type) {
    case 'draw':
      return drawCard(state, playerId, move.source);
    case 'discard':
      return discardCard(state, playerId, move.cardId);
    case 'meld':
      return playMelds(state, playerId, move.groups);
    case 'layOff':
      if (!turnOrder.includes(move.ownerId)) {
        throw new Error('That meld is not on the table');
      }
      return layOffCards(state, playerId, move.ownerId, move.meldId, move.cardIds);
    case 'selectContract':
      return selectContract(state, playerId, move.round);
    case 'declareBid':
      return declareBid(state, playerId, move.suit, move.rank);
    case 'cancelBid':
      return cancelBid(state, playerId, move.bidId);
    case 'offerBid':
      if (state.currentTurn !== playerId) {
        throw new Error('Only the current player can allow a bid');
      }
      return offerBid(state);
    case 'acceptBid':
      if (state.bidOffer?.bidderId !== playerId) {
        throw new Error('No bid offer for this player');
      }
      return acceptBid(state);
    case 'withdrawBid':
      return withdrawBid(state, playerId);
  }
}
