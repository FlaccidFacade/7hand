import { ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, HostListener, OnInit, OnDestroy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Modal } from '../modal/modal';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { User } from '../../services/user.service';
import { HeaderComponent } from '../header/header.component';
import { LobbyService, GameState, Card } from '../../services/lobby.service';
import { PlayingCardComponent, Suit, Rank } from '../playing-card/playing-card.component';
import {
  DrawSource,
  GameMove,
  applyMove,
  MeldGroup,
  hasMetContract,
  canDiscard,
  canDraw,
  BIDS_PER_HAND,
  MAX_DECLARED_BIDS,
  WILD_SUIT,
  pendingBidder,
  isHandOver,
  playBotStep,
  startNextHand
} from '../../services/game-logic';
import { buildRun, buildSet, contractDifficulty, contractForRound, CONTRACT_ROUNDS, describeContract, isJoker, rankValue } from '../../services/melds';
import { BoardComponent, BoardSpace, MeldTarget } from '../board/board.component';
import { WebRTCService } from '../../services/webrtc.service';
import { SignalingService } from '../../services/signaling.service';
import { GameSyncService } from '../../services/game-sync.service';
import { Subscription, firstValueFrom, of } from 'rxjs';
import { catchError, map, switchMap } from 'rxjs/operators';

interface Player {
  id: string;
  username: string;
  displayName: string;
  position: number;
  isBot?: boolean;
}

interface ContractOption {
  roundNumber: number;
  label: string;
  status: string;
  available: boolean;
  selected: boolean;
}

const AUTOSAVE_INTERVAL_MS = 30000;
const BOT_MOVE_DELAY_MS = 900;
const DRAG_THRESHOLD_PX = 6;
const DRAW_ANIMATION_MS = 650;

@Component({
  selector: 'app-lobby',
  standalone: true,
  // State is held in plain fields and changed from subscriptions and timers, so the view must be checked eagerly
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [CommonModule, FormsModule, Modal, HeaderComponent, PlayingCardComponent, BoardComponent],
  templateUrl: './lobby.html',
  styleUrls: ['./lobby.css']
})
export class Lobby implements OnInit, OnDestroy {
  userCoins = 0;
  lobbyId: string | null = null;
  players: Player[] = [];
  maxPlayers = 6;
  isHost = false;
  currentUserId: string | null = null;
  currentUser: User | null = null;
  
  showProfileModal = false;
  showRulesModal = false;
  showSettingsModal = false;

  isStarted = false;
  gameState: GameState | null = null;
  botGameError: string | null = null;

  // What the user has picked but not yet confirmed
  selectedSource: DrawSource | null = null;
  selectedCardIds: string[] = [];
  // Sets and runs picked out of the hand that will be laid on the table together
  stagedMelds: MeldGroup[] = [];
  actionError: string | null = null;
  boardSpaces: BoardSpace[] = [];

  private subscriptions: Subscription[] = [];
  private autoSaveTimer: ReturnType<typeof setInterval> | null = null;
  static readonly GAME_OVER_DELAY_MS = 30000;
  showGameOver = false;
  contractsOpen = false;
  showDiscardHistory = false;
  showBidsModal = false;
  readonly maxDeclaredBids = MAX_DECLARED_BIDS;
  contractToast: string | null = null;
  private contractToastTimer?: ReturnType<typeof setTimeout>;
  tableOpen = false;
  tableAlert = false;
  botMeldNotice: string | null = null;
  private botMeldTimer?: ReturnType<typeof setTimeout>;
  private gameOverShown = false;
  private gameOverTimer: ReturnType<typeof setTimeout> | null = null;
  private botTimer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;

  // The user's own arrangement of the hand (card ids), kept locally so peers' updates can't undo it
  private handOrder: string[] = [];
  private hand: Card[] = [];

  // Hand drag state
  dragCardId: string | null = null;
  dragDx = 0;
  private drag: { id: string; startX: number; startY: number; grabOffset: number; moved: boolean } | null = null;
  private justDragged = false;

  // The card that was just taken from the deck and is still flipping over
  flipCardId: string | null = null;

  constructor(
    private route: ActivatedRoute,
    private router: Router,
    private lobbyService: LobbyService,
    private webrtcService: WebRTCService,
    private signalingService: SignalingService,
    private gameSync: GameSyncService,
    private host: ElementRef<HTMLElement>,
    private cdr: ChangeDetectorRef
  ) {}

  ngOnInit(): void {
    this.lobbyId = this.route.snapshot.paramMap.get('id');
    this.loadCurrentUser();
    this.setupEventListeners();
    this.loadLobby();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    clearTimeout(this.contractToastTimer);
    clearTimeout(this.botMeldTimer);
    // Cleanup P2P connections
    this.cleanup();
  }

  get humanCount(): number {
    return this.players.filter(p => !p.isBot).length;
  }

  get isBotGame(): boolean {
    return this.isStarted && !!this.gameState?.botGame;
  }

  // The hand dealt to the user playing on this device
  get myHand(): Card[] {
    return this.hand;
  }

  // Rebuilds the displayed hand: the user's own ordering first, newly received cards at the end
  private refreshHand(): void {
    const raw = this.currentUserId ? this.gameState?.hands?.[this.currentUserId] ?? [] : [];
    const position = new Map(this.handOrder.map((id, index) => [id, index]));
    this.hand = raw
      .map((card, index) => ({ card, key: position.get(card.id) ?? this.handOrder.length + index }))
      .sort((a, b) => a.key - b.key)
      .map(entry => entry.card);
    this.handOrder = this.hand.map(c => c.id);
  }

  // Sets-only contracts group by rank (biggest groups first); run contracts sort by suit then rank; jokers go last
  private sortHandForContract(roundNumber: number): void {
    const { sets, runs } = contractForRound(roundNumber);
    const natural = this.hand.filter(c => !isJoker(c));
    const jokers = this.hand.filter(isJoker);
    const counts = new Map<string, number>();
    natural.forEach(c => counts.set(c.rank, (counts.get(c.rank) ?? 0) + 1));
    const suitOrder = ['spades', 'hearts', 'clubs', 'diamonds'];
    const bySuitRank = (a: Card, b: Card) =>
      suitOrder.indexOf(a.suit) - suitOrder.indexOf(b.suit) || rankValue(a.rank) - rankValue(b.rank);
    const byRankGroup = (a: Card, b: Card) =>
      counts.get(b.rank)! - counts.get(a.rank)! || rankValue(a.rank) - rankValue(b.rank) || bySuitRank(a, b);

    let sorted: Card[];
    if (runs === 0) {
      sorted = [...natural].sort(byRankGroup);
    } else if (sets === 0) {
      sorted = [...natural].sort(bySuitRank);
    } else {
      const pairs = natural.filter(c => (counts.get(c.rank) ?? 0) >= 2).sort(byRankGroup);
      const rest = natural.filter(c => (counts.get(c.rank) ?? 0) < 2).sort(bySuitRank);
      sorted = [...pairs, ...rest];
    }
    this.hand = [...sorted, ...jokers];
    this.handOrder = this.hand.map(c => c.id);
  }

  moveHandCard(cardId: string, toIndex: number): void {
    const from = this.hand.findIndex(c => c.id === cardId);
    if (from < 0 || toIndex < 0 || toIndex >= this.hand.length || from === toIndex) {
      return;
    }
    const next = [...this.hand];
    const [card] = next.splice(from, 1);
    next.splice(toIndex, 0, card);
    this.hand = next;
    this.handOrder = next.map(c => c.id);
  }

  onHandPointerDown(event: PointerEvent, card: Card): void {
    if (event.pointerType === 'mouse' && event.button !== 0) {
      return;
    }
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    this.drag = {
      id: card.id,
      startX: event.clientX,
      startY: event.clientY,
      grabOffset: event.clientX - (rect.left + rect.width / 2),
      moved: false
    };
  }

  @HostListener('document:pointermove', ['$event'])
  onPointerMove(event: PointerEvent): void {
    const drag = this.drag;
    if (!drag) {
      return;
    }
    if (!drag.moved) {
      if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < DRAG_THRESHOLD_PX) {
        return;
      }
      drag.moved = true;
      this.dragCardId = drag.id;
    }

    const pointerCenter = event.clientX - drag.grabOffset;
    const slots = this.handSlots();
    const index = this.hand.findIndex(c => c.id === drag.id);
    const target = slots.filter((el, i) => {
      if (i === index) {
        return false;
      }
      const rect = el.getBoundingClientRect();
      return rect.left + rect.width / 2 < pointerCenter;
    }).length;

    if (target !== index) {
      this.moveHandCard(drag.id, target);
      // Re-render so the dragged card is measured at its new slot before it follows the pointer again
      this.cdr.detectChanges();
    }
    this.dragDx = this.dragOffsetFor(pointerCenter);
  }

  @HostListener('document:pointerup')
  @HostListener('document:pointercancel')
  onPointerUp(): void {
    if (this.drag?.moved) {
      // The click that follows a drag must not select the card
      this.justDragged = true;
      setTimeout(() => (this.justDragged = false));
    }
    this.drag = null;
    this.dragCardId = null;
    this.dragDx = 0;
  }

  private handSlots(): HTMLElement[] {
    return Array.from(this.host.nativeElement.querySelectorAll<HTMLElement>('.player-hand .hand-card'));
  }

  // Distance between where the dragged card sits in the layout and where the pointer wants it
  private dragOffsetFor(pointerCenter: number): number {
    const index = this.hand.findIndex(c => c.id === this.dragCardId);
    const el = this.handSlots()[index];
    if (!el) {
      return 0;
    }
    const rect = el.getBoundingClientRect();
    const layoutCenter = rect.left + rect.width / 2 - this.dragDx;
    return pointerCenter - layoutCenter;
  }

  get drawPileCount(): number {
    return this.gameState?.drawPile?.length ?? 0;
  }
  get discardPileCount(): number {
    return this.gameState?.discardPile?.length ?? 0;
  }

  get topDiscard(): Card | null {
    const pile = this.gameState?.discardPile;
    return pile && pile.length > 0 ? pile[pile.length - 1] : null;
  }

  // The two discards beneath the top card, oldest first; view-only
  get previousDiscards(): Card[] {
    return this.gameState?.discardPile?.slice(-3, -1) ?? [];
  }

  toggleContracts(): void {
    this.contractsOpen = !this.contractsOpen;
    this.tableOpen = false;
  }

  toggleTable(): void {
    this.tableOpen = !this.tableOpen;
    this.tableAlert = false;
    this.contractsOpen = false;
  }

  // Newest first, so the card on top of the pile leads the list
  get discardHistory(): Card[] {
    return [...(this.gameState?.discardPile ?? [])].reverse();
  }

  faceText(card: Card): string {
    const symbols: Record<string, string> = { hearts: '♥', diamonds: '♦', clubs: '♣', spades: '♠' };
    if (card.suit === WILD_SUIT) {
      return `${card.rank} (any suit)`;
    }
    return card.rank === 'JOKER' ? 'Joker' : `${card.rank}${symbols[card.suit] ?? ''}`;
  }

  suitLabel(suit: string): string {
    return suit === WILD_SUIT ? 'any suit' : suit;
  }

  isRedFace(card: Card): boolean {
    return card.suit === 'hearts' || card.suit === 'diamonds';
  }

  get showTableCards(): boolean {
    return this.isStarted && !!this.gameState;
  }

  suitOf(card: Card): Suit {
    return card.suit as Suit;
  }

  rankOf(card: Card): Rank {
    return card.rank as Rank;
  }

  trackCard(_index: number, card: Card): string {
    return card.id;
  }

  get isMyTurn(): boolean {
    return !!this.gameState && this.gameState.currentTurn === this.currentUserId;
  }

  bidSuits = [WILD_SUIT, 'hearts', 'diamonds', 'clubs', 'spades'];
  bidRanks = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
  bidSuit: string = WILD_SUIT;
  bidRank = 'A';
  bidError: string | null = null;

  get myBidIntents(): Card[] {
    return (this.currentUserId && this.gameState?.bidIntents?.[this.currentUserId]) || [];
  }

  // Shown to the current player when the face-up card matches another player's declared bid
  get pendingBidderName(): string | null {
    const id = this.isMyTurn ? pendingBidder(this.gameState) : null;
    return id ? this.players.find(p => p.id === id)?.displayName ?? 'Another player' : null;
  }

  // Asked once per discard: after someone else discards, a bot's turn waits while the human decides to buy it
  private askedDiscardId: string | null = null;

  get showBuyDiscardPrompt(): boolean {
    const state = this.gameState;
    const me = this.currentUserId;
    const top = this.topDiscard;
    if (!state?.botGame || !me || !top || top.suit === 'joker' || this.askedDiscardId === top.id) {
      return false;
    }
    const current = state.currentTurn;
    const order = state.turnOrder ?? [];
    const previous = order[(order.indexOf(current ?? '') - 1 + order.length) % order.length];
    const botsTurn = this.players.some(p => p.isBot && p.id === current);
    return botsTurn && canDraw(state, current!) && !state.bidOffer && previous !== me &&
      !this.hasMetContract && (state.bidsUsed?.[me] ?? 0) < BIDS_PER_HAND &&
      (state.bidIntents?.[me]?.length ?? 0) < MAX_DECLARED_BIDS && !pendingBidder(state);
  }

  buyDiscard(): void {
    const top = this.topDiscard;
    if (!top || !this.showBuyDiscardPrompt) {
      return;
    }
    this.askedDiscardId = top.id;
    try {
      this.play({ type: 'declareBid', suit: top.suit, rank: top.rank });
    } catch (error) {
      this.actionError = error instanceof Error ? error.message : 'Unable to bid on that card';
      this.scheduleBotMove();
    }
  }

  passDiscard(): void {
    const top = this.topDiscard;
    if (top) {
      this.askedDiscardId = top.id;
    }
    this.scheduleBotMove();
  }

  declareMyBid(): void {
    if (!this.gameState || !this.currentUserId) {
      return;
    }
    try {
      this.play({ type: 'declareBid', suit: this.bidSuit, rank: this.bidRank });
      this.bidError = null;
    } catch (error) {
      this.bidError = error instanceof Error ? error.message : 'Unable to declare bid';
    }
  }

  cancelMyBid(bid: Card): void {
    if (this.gameState && this.currentUserId) {
      this.play({ type: 'cancelBid', bidId: bid.id });
    }
  }

  allowBid(): void {
    if (this.gameState && this.pendingBidderName) {
      this.play({ type: 'offerBid' });
    }
  }

  get gameEnded(): boolean {
    const state = this.gameState;
    return !!state && (state.phase === 'gameOver' ||
      (state.phase === 'handOver' && (state.handNumber ?? 1) >= (state.totalHands ?? 7)));
  }

  // Lowest total penalty points ranks first; tied players share a rank
  get rankings(): { rank: number; name: string; score: number }[] {
    const state = this.gameState;
    const order = state?.turnOrder ?? [];
    const rows = order.map(id => ({
      name: this.players.find(p => p.id === id)?.displayName ?? 'Player',
      score: state?.scores?.[id] ?? 0
    })).sort((a, b) => a.score - b.score);
    return rows.map((row, i) => ({
      ...row,
      rank: i > 0 && rows[i - 1].score === row.score ? 0 : i + 1
    })).map((row, i, all) => ({ ...row, rank: row.rank || all[i - 1].rank }));
  }

  private scheduleGameOver(): void {
    if (!this.gameEnded) {
      this.clearGameOverTimer();
      this.showGameOver = false;
      this.gameOverShown = false;
      return;
    }
    if (this.gameOverTimer || this.gameOverShown) {
      return;
    }
    this.gameOverTimer = setTimeout(() => {
      this.gameOverTimer = null;
      this.showGameOver = true;
      this.gameOverShown = true;
      this.cdr.markForCheck();
    }, Lobby.GAME_OVER_DELAY_MS);
  }

  private clearGameOverTimer(): void {
    if (this.gameOverTimer) {
      clearTimeout(this.gameOverTimer);
      this.gameOverTimer = null;
    }
  }

  get topDiscardName(): string {
    const card = this.topDiscard;
    if (!card) {
      return 'card';
    }
    return card.suit === 'joker' ? 'Joker' : `${card.rank} of ${card.suit}`;
  }

  get amOfferedBid(): boolean {
    return !!this.currentUserId && this.gameState?.bidOffer?.bidderId === this.currentUserId;
  }

  confirmMyBid(): void {
    if (this.gameState && this.amOfferedBid) {
      this.play({ type: 'acceptBid' });
    }
  }

  withdrawMyBid(): void {
    if (this.gameState && this.currentUserId && this.amOfferedBid) {
      this.play({ type: 'withdrawBid' });
    }
  }

  takeDiscardInstead(): void {
    this.selectedSource = 'discard';
    this.confirmAction();
  }

  get canDrawNow(): boolean {
    return canDraw(this.gameState, this.currentUserId);
  }

  get canDiscardNow(): boolean {
    return canDiscard(this.gameState, this.currentUserId);
  }

  get isHandOver(): boolean {
    return isHandOver(this.gameState);
  }

  get hasMetContract(): boolean {
    return !!this.currentUserId && !!this.gameState && hasMetContract(this.gameState, this.currentUserId);
  }

  get canThrow(): boolean {
    return this.canDiscardNow && this.selectedCardIds.length === 1;
  }

  get canStageSet(): boolean {
    return this.canDiscardNow && this.selectedCardIds.length >= 3;
  }

  get canStageRun(): boolean {
    return this.canDiscardNow && this.selectedCardIds.length >= 4;
  }

  get canMeld(): boolean {
    return this.canDiscardNow && this.stagedMelds.length > 0 &&
      (this.hasMetContract || !!this.currentUserId && this.gameState?.selectedContracts?.[this.currentUserId] != null);
  }

  get canChooseContract(): boolean {
    return this.showTableCards && !this.isHandOver && !!this.currentUserId && !this.hasMetContract;
  }

  get contractOptions(): ContractOption[] {
    const playerId = this.currentUserId;
    const state = this.gameState;
    const completed = playerId ? state?.completedContracts?.[playerId] ?? [] : [];
    const removed = playerId ? state?.removedContracts?.[playerId] ?? [] : [];
    const selectedContract = playerId ? state?.selectedContracts?.[playerId] : null;
    return CONTRACT_ROUNDS.map(roundNumber => {
      const selected = selectedContract === roundNumber;
      const wasCompleted = completed.includes(roundNumber);
      const wasRemoved = removed.includes(roundNumber);
      const available = !wasCompleted && !wasRemoved;
      const status = selected && state?.contractMelded?.[playerId ?? '']
        ? 'Contract melded this round'
        : selected
          ? 'Selected this round'
          : wasCompleted
            ? 'Contract melded in an earlier round'
            : wasRemoved
              ? 'Removed after an early finish'
              : 'Available';
      return {
        roundNumber,
        label: `Contract ${roundNumber}: ${describeContract(contractForRound(roundNumber))} (${contractDifficulty(roundNumber)} cards)`,
        status,
        available,
        selected
      };
    });
  }

  get canDealNextHand(): boolean {
    return this.gameState?.phase === 'handOver' &&
      (this.gameState.handNumber ?? 1) < (this.gameState.totalHands ?? 7) &&
      (!!this.gameState.botGame || this.isHost);
  }

  // Selected cards can be laid off onto any meld on the table after melding the contract.
  get canLayOff(): boolean {
    return this.canDiscardNow && this.hasMetContract && this.selectedCardIds.length > 0;
  }

  get contractPrompt(): string {
    if (!this.showTableCards || this.isHandOver) {
      return '';
    }
    if (this.hasMetContract) {
      const roundNumber = this.currentUserId ? this.gameState?.selectedContracts?.[this.currentUserId] : null;
      return `Contract melded: ${roundNumber ? describeContract(contractForRound(roundNumber)) : 'your chosen contract'}`;
    }
    const roundNumber = this.currentUserId ? this.gameState?.selectedContracts?.[this.currentUserId] : null;
    return roundNumber
      ? `Contract ${roundNumber}: meld exactly ${describeContract(contractForRound(roundNumber))} to meet the contract`
      : 'Choose one available contract to meld this hand';
  }

  get canConfirm(): boolean {
    return this.canDrawNow ? this.selectedSource !== null : this.canThrow;
  }

  get confirmLabel(): string {
    if (this.canDiscardNow) {
      return 'Throw away card';
    }
    if (this.selectedSource === 'deck') {
      return 'Take mystery card';
    }
    return this.selectedSource === 'discard' ? 'Take face-up card' : 'Take card';
  }

  get turnHint(): string {
    if (!this.showTableCards) {
      return '';
    }
    if (this.isHandOver) {
      if (this.gameState?.phase === 'gameOver') {
        return 'All seven hands are complete. Game over.';
      }
      const winner = this.players.find(p => p.id === this.gameState?.winnerId)?.displayName;
      return winner ? `${winner} played all their cards. The hand is over.` : 'The hand is over.';
    }
    if (this.canDrawNow) {
      return 'Your turn: pick the mystery card from the deck or the face-up card';
    }
    if (this.canDiscardNow) {
      return 'Meld your contract or lay off cards, then select a card to discard';
    }
    const name = this.currentTurnName;
    return name ? `Waiting for ${name}...` : '';
  }

  selectSource(source: DrawSource): void {
    if (!this.canDrawNow) {
      return;
    }
    this.selectedSource = this.selectedSource === source ? null : source;
  }

  chooseContract(roundNumber: number): void {
    if (!this.gameState || !this.currentUserId || !this.canChooseContract) {
      return;
    }
    try {
      this.play({ type: 'selectContract', round: roundNumber });
      this.actionError = null;
    } catch (error) {
      this.actionError = error instanceof Error ? error.message : 'Unable to choose that contract';
    }
  }

  get selectedContractNumber(): number | null {
    return this.contractOptions.find(option => option.selected)?.roundNumber ?? null;
  }

  pickContract(roundNumber: number): void {
    this.chooseContract(roundNumber);
    if (this.selectedContractNumber !== roundNumber) {
      return;
    }
    this.contractsOpen = false;
    this.contractToast = `Contract ${roundNumber} selected: ${describeContract(contractForRound(roundNumber))}`;
    this.sortHandForContract(roundNumber);
    clearTimeout(this.contractToastTimer);
    this.contractToastTimer = setTimeout(() => {
      this.contractToast = null;
      this.cdr.markForCheck();
    }, 2000);
  }

  dealNextHand(): void {
    if (!this.gameState || !this.canDealNextHand) {
      return;
    }
    try {
      if (this.gameState.botGame) {
        this.lobbyService.updateGameState(startNextHand(this.gameState));
      } else {
        this.gameSync.dealNextHand();
      }
      this.actionError = null;
    } catch (error) {
      this.actionError = error instanceof Error ? error.message : 'Unable to deal the next hand';
    }
  }

  isSelected(card: Card): boolean {
    return this.selectedCardIds.includes(card.id);
  }

  isStaged(card: Card): boolean {
    return this.stagedMelds.some(group => group.cardIds.includes(card.id));
  }

  selectHandCard(card: Card): void {
    if (this.justDragged || !this.canDiscardNow || this.isStaged(card)) {
      return;
    }
    this.actionError = null;
    this.selectedCardIds = this.isSelected(card)
      ? this.selectedCardIds.filter(id => id !== card.id)
      : [...this.selectedCardIds, card.id];
  }

  cardText(cardId: string): string {
    const card = this.myHand.find(c => c.id === cardId);
    if (!card) {
      return '';
    }
    const symbols: Record<string, string> = { hearts: '♥', diamonds: '♦', clubs: '♣', spades: '♠' };
    return card.rank === 'JOKER' ? 'Joker' : `${card.rank}${symbols[card.suit] ?? ''}`;
  }

  stageMeld(type: 'set' | 'run'): void {
    const cards = this.myHand.filter(c => this.isSelected(c));
    const result = type === 'set' ? buildSet(cards) : buildRun(cards);
    if ('error' in result) {
      this.actionError = result.error;
      return;
    }
    this.stagedMelds = [...this.stagedMelds, { type, cardIds: cards.map(c => c.id) }];
    this.selectedCardIds = [];
    this.actionError = null;
  }

  unstageMeld(index: number): void {
    this.stagedMelds = this.stagedMelds.filter((_, i) => i !== index);
    this.actionError = null;
  }

  meldStagedCards(): void {
    if (!this.gameState || !this.currentUserId || !this.canMeld) {
      return;
    }
    try {
      this.play({ type: 'meld', groups: this.stagedMelds });
      this.stagedMelds = [];
      this.selectedCardIds = [];
      this.actionError = null;
    } catch (error) {
      this.actionError = error instanceof Error ? error.message : 'Unable to meld those cards';
    }
  }

  layOffSelectedCards(target: MeldTarget): void {
    if (!this.gameState || !this.currentUserId || !this.canLayOff) {
      return;
    }
    try {
      this.play({ type: 'layOff', ownerId: target.ownerId, meldId: target.meldId, cardIds: this.selectedCardIds });
      this.selectedCardIds = [];
      this.actionError = null;
    } catch (error) {
      this.actionError = error instanceof Error ? error.message : 'Unable to lay off those cards';
    }
  }

  // While discarding, tapping the face-up pile throws the selected card onto it
  onDiscardPileClick(): void {
    if (this.canDrawNow) {
      this.selectSource('discard');
    } else {
      this.confirmAction();
    }
  }

  confirmAction(): void {
    if (!this.gameState || !this.currentUserId || !this.canConfirm) {
      return;
    }
    try {
      if (this.canDrawNow && this.selectedSource) {
        const source = this.selectedSource;
        const from = this.pileElement(source)?.getBoundingClientRect() ?? null;
        const previous = this.myHand.length;
        this.play({ type: 'draw', source });
        const added = this.myHand[this.myHand.length - 1];
        if (added && this.myHand.length > previous) {
          this.animateNewCard(added.id, source, from);
        }
      } else if (this.canThrow) {
        this.play({ type: 'discard', cardId: this.selectedCardIds[0] });
        this.saveGameState();
      }
    } catch (error) {
      console.error('Invalid move:', error);
    }
  }

  private pileElement(source: DrawSource): HTMLElement | null {
    return this.host.nativeElement.querySelector(`.${source === 'deck' ? 'draw' : 'discard'}-pile .card-slot`);
  }

  // The new card flies from the pile it came from into the hand; mystery cards flip over on the way
  private animateNewCard(cardId: string, source: DrawSource, from: DOMRect | null): void {
    if (!from || globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      return;
    }
    if (source === 'deck') {
      this.flipCardId = cardId;
    }
    this.cdr.detectChanges();

    const el = this.handSlots().find(slot => slot.dataset['cardId'] === cardId);
    if (!el || typeof el.animate !== 'function') {
      this.flipCardId = null;
      return;
    }
    const to = el.getBoundingClientRect();
    const dx = from.left + from.width / 2 - (to.left + to.width / 2);
    const dy = from.top + from.height / 2 - (to.top + to.height / 2);
    const timing = { duration: DRAW_ANIMATION_MS, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' };

    el.animate(
      [
        { transform: `translate(${dx}px, ${dy}px)`, zIndex: 20 },
        { transform: 'translate(0, 0)', zIndex: 20 }
      ],
      timing
    );

    const flip = el.querySelector<HTMLElement>('.flip-card');
    if (flip && source === 'deck') {
      flip
        .animate(
          [
            { transform: 'perspective(800px) rotateY(180deg)' },
            { transform: 'perspective(800px) rotateY(180deg)', offset: 0.3 },
            { transform: 'perspective(800px) rotateY(0deg)' }
          ],
          { ...timing, easing: 'ease-in-out' }
        )
        .finished.then(() => this.endFlip(cardId))
        .catch(() => this.endFlip(cardId));
    }
  }

  private endFlip(cardId: string): void {
    if (this.flipCardId === cardId) {
      this.flipCardId = null;
      if (!this.destroyed) {
        this.cdr.detectChanges();
      }
    }
  }

  // Bot games stay on this device; with other humans the host validates and shares every move
  private play(move: GameMove): void {
    if (!this.gameState || !this.currentUserId) {
      return;
    }
    if (this.gameState.botGame) {
      this.lobbyService.updateGameState(applyMove(this.gameState, this.currentUserId, move));
    } else {
      this.gameSync.submit(move);
    }
  }

  private syncSelection(): void {
    if (!this.canDrawNow) {
      this.selectedSource = null;
    }
    if (!this.canDiscardNow) {
      this.selectedCardIds = [];
      this.stagedMelds = [];
      this.actionError = null;
      return;
    }
    const inHand = (id: string) => this.myHand.some(c => c.id === id);
    this.selectedCardIds = this.selectedCardIds.filter(inHand);
    this.stagedMelds = this.stagedMelds.filter(group => group.cardIds.every(inHand));
  }

  private refreshBoard(): void {
    const state = this.gameState;
    const order = state?.turnOrder ?? this.players.map(p => p.id);
    this.boardSpaces = !state
      ? []
      : order.map(id => {
          const player = this.players.find(p => p.id === id);
          return {
            playerId: id,
            name: player?.displayName ?? 'Player',
            isMe: id === this.currentUserId,
            isBot: !!player?.isBot,
            contractMelded: hasMetContract(state, id),
            handCardCount: state.hands?.[id]?.length ?? 0,
            bidsUsed: state.bidsUsed?.[id] ?? 0,
            score: state.scores?.[id] ?? 0,
            wonHand: !!state.winnerId && state.winnerId === id,
            contractLabel: state.selectedContracts?.[id]
              ? describeContract(contractForRound(state.selectedContracts[id]!))
              : undefined,
            availableContractRounds: Object.fromEntries(
              CONTRACT_ROUNDS.map(roundNumber => [
                roundNumber,
                !(state.completedContracts?.[id] ?? []).includes(roundNumber) &&
                !(state.removedContracts?.[id] ?? []).includes(roundNumber)
              ])
            ),
            melds: state.board?.[id] ?? []
          };
        });
  }

  // Flags table changes made by others; a bot melding its contract also gets a brief modal, lay-offs only the badge
  private noticeTableChanges(prev: GameState | null | undefined, next: GameState | null): void {
    if (!prev || !next || prev.handNumber !== next.handNumber) {
      return;
    }
    const count = (s: GameState, id: string) => (s.board?.[id] ?? []).reduce((n, m) => n + m.cards.length, 0);
    for (const id of next.turnOrder ?? []) {
      if (id === this.currentUserId || count(next, id) === count(prev, id)) {
        continue;
      }
      this.tableAlert = !this.tableOpen;
      const bot = this.players.find(p => p.isBot && p.id === id);
      if (bot && !hasMetContract(prev, id) && hasMetContract(next, id)) {
        this.botMeldNotice = `${bot.displayName} melded their contract`;
        clearTimeout(this.botMeldTimer);
        this.botMeldTimer = setTimeout(() => {
          this.botMeldNotice = null;
          this.cdr.detectChanges();
        }, 2000);
      }
    }
  }

  private scheduleBotMove(): void {
    this.clearBotTimer();
    const state = this.gameState;
    const bot = state?.botGame ? this.players.find(p => p.isBot && p.id === state.currentTurn) : null;
    if (!state || !bot || !(canDraw(state, bot.id) || canDiscard(state, bot.id)) || this.showBuyDiscardPrompt) {
      return;
    }
    this.botTimer = setTimeout(() => {
      this.botTimer = null;
      if (this.gameState !== state) {
        return;
      }
      try {
        this.lobbyService.updateGameState(playBotStep(state, bot.id));
      } catch (error) {
        console.error('Bot move failed:', error);
      }
    }, BOT_MOVE_DELAY_MS);
  }

  private clearBotTimer(): void {
    if (this.botTimer) {
      clearTimeout(this.botTimer);
      this.botTimer = null;
    }
  }

  get canStartBotGame(): boolean {
    return !this.isStarted && this.humanCount <= 1;
  }

  get currentTurnName(): string {
    const turnId = this.gameState?.currentTurn;
    return this.players.find(p => p.id === turnId)?.displayName ?? '';
  }

  get handLabel(): string {
    return `Hand ${this.gameState?.handNumber ?? 1} of ${this.gameState?.totalHands ?? 7}`;
  }

  get statusLabel(): string {
    if (this.botGameError) {
      return this.botGameError;
    }
    if (this.isStarted && this.isHandOver) {
      if (this.gameState?.phase === 'gameOver') {
        return 'Game over';
      }
      return `Hand ${this.gameState?.handNumber ?? 1} of ${this.gameState?.totalHands ?? 7} is over`;
    }
    if (this.isStarted) {
      const turn = this.currentTurnName;
      return turn ? `${this.handLabel} - ${turn}'s turn` : this.handLabel;
    }
    if (this.players.length < 2) {
      return 'Waiting for players...';
    }
    return this.isHost ? '' : 'Waiting for host to start';
  }

  private setupEventListeners(): void {
    // Listen for peer joined events
    const peerJoinedSub = this.signalingService.peerJoined$.subscribe((peerId) => {
      this.refreshLobby();
    });

    // Listen for peer left events
    const peerLeftSub = this.signalingService.peerLeft$.subscribe((peerId) => {
      this.lobbyService.removePlayerFromLobby(peerId);
    });

    // Listen for data channel messages
    const dataChannelSub = this.webrtcService.dataChannelMessage$.subscribe((message) => {
      this.handleP2PMessage(message);
    });

    // Listen for lobby updates
    const lobbySub = this.lobbyService.getCurrentLobby().subscribe((lobby) => {
      if (lobby) {
        this.players = lobby.users.map((user, index) => ({
          id: user.id,
          username: user.username,
          displayName: user.displayName,
          position: user.position ?? index,
          isBot: user.isBot
        }));
        this.isHost = this.currentUserId === this.players[0]?.id;
        this.isStarted = !!lobby.started;
        this.refreshBoard();
        if (this.isStarted) {
          this.botGameError = null;
          this.startAutoSave();
        } else {
          this.stopAutoSave();
        }
      }
    });

    // Listen for game state updates
    const gameStateSub = this.lobbyService.getGameState().subscribe((state) => {
      this.noticeTableChanges(this.gameState, state);
      this.gameState = state;
      this.refreshHand();
      this.refreshBoard();
      this.syncSelection();
      this.scheduleBotMove();
      this.scheduleGameOver();
      // Bot moves can land outside Angular's zone, so render the new state immediately
      this.cdr.detectChanges();
    });

    this.subscriptions.push(peerJoinedSub, peerLeftSub, dataChannelSub, lobbySub, gameStateSub);
  }

  private async setupP2PConnections(): Promise<void> {
    if (!this.lobbyId || !this.currentUserId) {
      return;
    }

    try {
      // Initialize signaling for this lobby
      await this.signalingService.initializeForLobby(this.lobbyId, this.currentUserId);
      
      // Notify other users that we joined
      await firstValueFrom(this.signalingService.notifyJoined(this.lobbyId, this.currentUserId));
    } catch (error) {
      console.error('Error setting up P2P connections:', error);
    }
  }

  private get hostId(): string | undefined {
    return this.players[0]?.id;
  }

  // Only the host's connection is trusted for lobby-level messages
  private handleP2PMessage(message: { type: string; data: any; from: string }): void {
    if (message.from !== this.hostId) {
      return;
    }
    switch (message.type) {
      case 'gameStart':
        this.refreshLobby();
        break;
      case 'moveRejected':
        this.actionError = typeof message.data?.message === 'string' ? message.data.message : 'Move rejected';
        this.cdr.markForCheck();
        break;
      case 'gameClosed':
        // The host closed the game; this lobby no longer exists
        this.cleanup();
        this.router.navigate(['/']);
        break;
    }
  }

  private refreshLobby(): void {
    if (this.lobbyId && !this.destroyed) {
      this.lobbyService.getLobby(this.lobbyId).subscribe({
        error: (error) => console.error('Error refreshing lobby:', error)
      });
    }
  }

  private startAutoSave(): void {
    if (this.autoSaveTimer) {
      return;
    }
    this.autoSaveTimer = setInterval(() => this.saveGameState(), AUTOSAVE_INTERVAL_MS);
  }

  private stopAutoSave(): void {
    if (this.autoSaveTimer) {
      clearInterval(this.autoSaveTimer);
      this.autoSaveTimer = null;
    }
  }

  private saveGameState(): void {
    if (!this.lobbyId || !this.currentUserId || !this.isStarted || !this.gameState) {
      return;
    }
    this.lobbyService.saveGameState(this.lobbyId, this.currentUserId, this.gameState).subscribe({
      error: (error) => console.error('Error saving game state:', error)
    });
  }

  private closeP2PConnections(): void {
    this.gameSync.stop();
    this.signalingService.cleanup();
    this.webrtcService.closeAllConnections();
  }

  private cleanup(): void {
    // Persist the latest game state before tearing everything down
    this.saveGameState();
    this.stopAutoSave();
    this.clearBotTimer();
    this.clearGameOverTimer();

    // Unsubscribe from all subscriptions
    this.subscriptions.forEach(sub => sub.unsubscribe());
    
    // Notify others we're leaving
    if (this.lobbyId && this.currentUserId) {
      this.signalingService.notifyLeft(this.lobbyId, this.currentUserId).subscribe({
        error: (error) => console.error('Error notifying peers of leaving:', error)
      });
    }
    
    // Clean up signaling and close all WebRTC connections
    this.closeP2PConnections();
  }

  loadCurrentUser(): void {
    const userJson = localStorage.getItem('currentUser');
    if (userJson) {
      this.currentUser = JSON.parse(userJson);
      this.currentUserId = this.currentUser!.id;
      this.userCoins = this.currentUser?.coins ?? 0;
    }
  }

  loadLobby(): void {
    if (!this.lobbyId) {
      return;
    }

    // Load lobby data from API
    this.lobbyService.getLobby(this.lobbyId).subscribe({
      next: (lobby) => {
        // Bot games are local to the client, so they don't need peer connections
        if (!lobby.gamestate?.botGame) {
          this.setupP2PConnections();
          if (this.currentUserId && lobby.users[0]) {
            this.gameSync.start(this.currentUserId, lobby.users[0].id);
          }
        }
      },
      error: (error) => {
        console.error('Error loading lobby:', error);
      }
    });
  }

  getPlayerAtPosition(position: number): Player | null {
    return this.players.find(p => p.position === position) || null;
  }

  isPositionOccupied(position: number): boolean {
    return this.players.some(p => p.position === position);
  }

  getEmptySeats(): number[] {
    const occupied = new Set(this.players.map(p => p.position));
    return Array.from({ length: this.maxPlayers }, (_, i) => i)
      .filter(i => !occupied.has(i));
  }

  leaveLobby(): void {
    if (this.lobbyId && this.currentUserId) {
      this.lobbyService.leaveLobby(this.lobbyId, this.currentUserId).subscribe({
        next: () => {
          this.cleanup();
          this.router.navigate(['/']);
        },
        error: (error) => {
          console.error('Error leaving lobby:', error);
        }
      });
    }
  }

  startGame(): void {
    if (!this.isHost || !this.lobbyId || !this.currentUserId || this.isStarted) {
      return;
    }
    // Only players whose peer connection is up are seated
    const connected = new Set(this.webrtcService.getConnectedPeers());
    const playerIds = this.players.filter(p => p.id === this.currentUserId || connected.has(p.id)).map(p => p.id);
    if (playerIds.length < 2) {
      this.botGameError = 'Waiting for players to connect';
      return;
    }
    this.botGameError = null;
    this.lobbyService.startGame(this.lobbyId, this.currentUserId, playerIds).subscribe({
      next: () => this.webrtcService.broadcast('gameStart', { timestamp: Date.now() }),
      error: (error) => {
        console.error('Error starting game:', error);
        this.botGameError = 'Unable to start game';
        this.cdr.markForCheck();
      }
    });
  }

  copyLobbyLink(): void {
    const link = `${globalThis.location.origin}/lobby/${this.lobbyId}`;
    navigator.clipboard.writeText(link).then(() => {
      console.log('Lobby link copied!');
    }).catch((error) => {
      console.error('Failed to copy lobby link:', error);
    });

  }

  // Host closes the game: the old lobby is removed and a fresh lobby with a new code is opened
  closeGame(): void {
    if (!this.currentUserId || !this.isHost || !this.lobbyId) {
      return;
    }
    const userId = this.currentUserId;
    const oldLobbyId = this.lobbyId;
    if (!this.gameState?.botGame) {
      this.webrtcService.broadcast('gameClosed', { timestamp: Date.now() });
    }
    this.showGameOver = false;
    this.gameOverShown = false;
    this.clearGameOverTimer();
    this.clearBotTimer();
    this.stopAutoSave();
    this.closeP2PConnections();
    this.botGameError = null;
    this.lobbyService.clearLobby();
    this.selectedSource = null;
    this.selectedCardIds = [];
    this.stagedMelds = [];

    this.lobbyService.deleteLobby(oldLobbyId).pipe(
      catchError(() => of(null)),
      switchMap(() => this.lobbyService.createLobby(userId))
    ).subscribe({
      next: (lobby) => {
        this.lobbyId = lobby.lobbyId;
        this.router.navigate(['/lobby', lobby.lobbyId], { replaceUrl: true });
        this.setupP2PConnections();
        this.gameSync.start(userId, userId);
        this.cdr.markForCheck();
      },
      error: (error) => {
        console.error('Error closing game:', error);
        this.botGameError = 'Unable to start a new lobby';
      }
    });
  }

  startBotGame(): void {
    if (!this.canStartBotGame || !this.currentUserId) {
      return;
    }
    const userId = this.currentUserId;
    this.botGameError = null;

    // Without a lobby that this user hosts (e.g. the placeholder "main" route), create one first
    const lobby$ = this.isHost && this.lobbyId
      ? of(this.lobbyId)
      : this.lobbyService.createLobby(userId).pipe(map(lobby => lobby.lobbyId));

    lobby$.pipe(
      switchMap(lobbyId => this.lobbyService.startBotGame(lobbyId, userId))
    ).subscribe({
      next: (lobby) => {
        if (lobby.lobbyId !== this.lobbyId) {
          this.lobbyId = lobby.lobbyId;
          this.router.navigate(['/lobby', lobby.lobbyId], { replaceUrl: true });
        }
        this.closeP2PConnections();
      },
      error: (error) => {
        console.error('Error starting bot game:', error);
        this.botGameError = 'Unable to start bot game';
      }
    });
  }
}
