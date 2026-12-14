import crypto from "node:crypto";
import type {
  BankSelection,
  HostRoomState,
  PlayerRoundResult,
  PlayerSelfState,
  PlayerSummary,
  PublicQuestion,
  Question,
  QuestionBankSummary,
  QuestionSource,
  RevealData,
  RoomPhase,
  ScoreboardEntry,
  ScoringConfig,
} from "../shared/types.js";
import { composeSpokenQuestionText, resolveQuestionCategory } from "../shared/categories.js";
import { scoreQuestion } from "../shared/scoring.js";
import type { LockInSubmission } from "../shared/scoring.js";
import type { QuestionBank } from "./questionsLoader.js";
import { estimateReadingCapMs } from "./ttsService.js";
import type { TtsService } from "./ttsService.js";

// Omit easily confused letters (I, O) for readability from across a room
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ";
const MAX_PLAYER_NAME_LENGTH = 28;
const MAX_PLAYERS_PER_ROOM = 60;

export interface PlayerRecord {
  id: string;
  name: string;
  score: number;
  lastDelta: number;
  connected: boolean;
  joinedAt: number;
}

export interface RoomRecord {
  code: string;
  hostToken: string;
  phase: RoomPhase;
  players: Map<string, PlayerRecord>;
  banks: QuestionBank[];
  bankSelection: BankSelection;
  /** Active question deck materialized when the game starts (or previewed in lobby) */
  questions: Question[];
  questionSource: QuestionSource;
  currentQuestionIndex: number;
  lockIns: Map<string, LockInSubmission>;
  lockInCounter: number;
  timerSeconds: number;
  voiceEnabled: boolean;
  activeTimerDurationMs: number | null;
  questionEndsAt: number | null;
  answeringStartedAt: number | null;
  timerHandle: ReturnType<typeof setTimeout> | null;
  readingCapEndsAt: number | null;
  readingTimerHandle: ReturnType<typeof setTimeout> | null;
  reveal: RevealData | null;
  createdAt: number;
  lastActivityAt: number;
}

export interface RoomManagerOptions {
  defaultBanks: QuestionBank[];
  defaultQuestionSource: QuestionSource;
  defaultTimerSeconds: number;
  scoring: ScoringConfig;
  joinPassword?: string;
  excludedQuestionId?: string | null;
  ttsService?: TtsService;
  /** Optional override for deterministic unit tests */
  readingCapMsOverride?: number;
  onRoomUpdated?: (roomCode: string) => void;
}

export class RoomError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

function cloneBanks(banks: readonly QuestionBank[], excludedQuestionId: string | null): QuestionBank[] {
  return banks.map((b) => ({
    ...b,
    questions: excludedQuestionId
      ? b.questions.filter((q) => q.id !== excludedQuestionId)
      : [...b.questions],
  }));
}

function shuffleInPlace<T>(items: T[]): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = items[i]!;
    items[i] = items[j]!;
    items[j] = tmp;
  }
  return items;
}

function collectSelectedQuestions(banks: readonly QuestionBank[], selectedBankIds: readonly string[]): Question[] {
  const selectedSet = new Set(selectedBankIds);
  const combined: Question[] = [];
  for (const bank of banks) {
    if (selectedSet.has(bank.id)) {
      combined.push(...bank.questions);
    }
  }
  return combined;
}

function computeEffectiveSource(banks: readonly QuestionBank[], selectedBankIds: readonly string[]): QuestionSource {
  const selected = banks.filter((b) => selectedBankIds.includes(b.id));
  if (selected.some((b) => b.source === "uploaded")) return "uploaded";
  if (selected.some((b) => b.source === "file")) return "file";
  return "sample";
}

function timingSafeMatch(expected: string, actual: string): boolean {
  const a = Buffer.from(expected);
  const b = Buffer.from(actual);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export class RoomManager {
  private readonly rooms = new Map<string, RoomRecord>();
  private readonly defaultBanks: QuestionBank[];
  private readonly defaultQuestionSource: QuestionSource;
  private readonly defaultTimerSeconds: number;
  private readonly scoring: ScoringConfig;
  private readonly joinPassword: string;
  private readonly excludedQuestionId: string | null;
  private readonly ttsService?: TtsService;
  private readonly readingCapMsOverride?: number;
  private readonly onRoomUpdated?: (roomCode: string) => void;

  constructor(options: RoomManagerOptions) {
    this.excludedQuestionId = options.excludedQuestionId ?? null;
    this.defaultBanks = cloneBanks(options.defaultBanks, this.excludedQuestionId);
    this.defaultQuestionSource = options.defaultQuestionSource;
    this.defaultTimerSeconds = options.defaultTimerSeconds;
    this.scoring = options.scoring;
    this.joinPassword = (options.joinPassword ?? "").trim();
    this.ttsService = options.ttsService;
    this.readingCapMsOverride = options.readingCapMsOverride;
    this.onRoomUpdated = options.onRoomUpdated;
  }

  private generateRoomCode(): string {
    for (let attempt = 0; attempt < 100; attempt++) {
      let code = "";
      const bytes = crypto.randomBytes(4);
      for (let i = 0; i < 4; i++) {
        code += CODE_ALPHABET[bytes[i]! % CODE_ALPHABET.length];
      }
      if (!this.rooms.has(code)) {
        return code;
      }
    }
    throw new RoomError("ROOM_ALLOCATION_FAILED", "Could not allocate a unique room code.");
  }

  createRoom(): RoomRecord {
    const code = this.generateRoomCode();
    const hostToken = crypto.randomBytes(24).toString("hex");
    const now = Date.now();
    const banks = cloneBanks(this.defaultBanks, null);
    const selectedBankIds = banks.map((b) => b.id);
    const initialQuestions = collectSelectedQuestions(banks, selectedBankIds);

    const room: RoomRecord = {
      code,
      hostToken,
      phase: "lobby",
      players: new Map(),
      banks,
      bankSelection: {
        selectedBankIds,
        questionLimit: 0, // 0 = Play All
      },
      questions: initialQuestions,
      questionSource: this.defaultQuestionSource,
      currentQuestionIndex: 0,
      lockIns: new Map(),
      lockInCounter: 0,
      timerSeconds: this.defaultTimerSeconds,
      voiceEnabled: true,
      activeTimerDurationMs: null,
      questionEndsAt: null,
      answeringStartedAt: null,
      timerHandle: null,
      readingCapEndsAt: null,
      readingTimerHandle: null,
      reveal: null,
      createdAt: now,
      lastActivityAt: now,
    };
    this.rooms.set(code, room);
    return room;
  }

  getRoom(roomCode: string): RoomRecord | undefined {
    return this.rooms.get(roomCode.trim().toUpperCase());
  }

  verifyHost(roomCode: string, hostToken: string): RoomRecord {
    const room = this.getRoom(roomCode);
    if (!room) {
      throw new RoomError("ROOM_NOT_FOUND", `Room "${roomCode}" does not exist.`);
    }
    if (!timingSafeMatch(room.hostToken, hostToken)) {
      throw new RoomError("HOST_UNAUTHORIZED", "Invalid host token for this room.");
    }
    room.lastActivityAt = Date.now();
    return room;
  }

  getQuestionByIdInRoom(roomCode: string, questionId: string): Question | undefined {
    const room = this.getRoom(roomCode);
    if (!room) return undefined;
    const fromDeck = room.questions.find((q) => q.id === questionId);
    if (fromDeck) return fromDeck;
    for (const bank of room.banks) {
      const found = bank.questions.find((q) => q.id === questionId);
      if (found) return found;
    }
    return undefined;
  }

  joinPlayer(
    roomCode: string,
    rawName: string,
    existingPlayerId?: string,
    providedJoinPassword?: string,
  ): { room: RoomRecord; player: PlayerRecord; rejoined: boolean } {
    const room = this.getRoom(roomCode);
    if (!room) {
      throw new RoomError("ROOM_NOT_FOUND", `Room "${roomCode.toUpperCase()}" was not found.`);
    }

    room.lastActivityAt = Date.now();

    // Rejoin by persisted playerId (works in any phase; player already authenticated on initial join)
    if (existingPlayerId) {
      const existing = room.players.get(existingPlayerId);
      if (existing) {
        existing.connected = true;
        return { room, player: existing, rejoined: true };
      }
    }

    // Enforce JOIN_PASSWORD when configured
    if (this.joinPassword.length > 0) {
      const candidate = (providedJoinPassword ?? "").trim();
      if (!timingSafeMatch(this.joinPassword, candidate)) {
        throw new RoomError("JOIN_PASSWORD_INVALID", "Incorrect party password.");
      }
    }

    const trimmedName = rawName.trim().slice(0, MAX_PLAYER_NAME_LENGTH);
    if (trimmedName.length === 0) {
      throw new RoomError("INVALID_NAME", "Please enter your name to join.");
    }

    // If a disconnected player with the exact same name (case-insensitive) exists, allow reclaiming
    const lower = trimmedName.toLowerCase();
    for (const candidate of room.players.values()) {
      if (candidate.name.toLowerCase() === lower) {
        if (!candidate.connected) {
          candidate.connected = true;
          return { room, player: candidate, rejoined: true };
        }
        throw new RoomError(
          "NAME_TAKEN",
          `Someone named "${candidate.name}" is already in this room. Try adding an initial!`,
        );
      }
    }

    if (room.players.size >= MAX_PLAYERS_PER_ROOM) {
      throw new RoomError("ROOM_FULL", "This room has reached the maximum number of players.");
    }

    const player: PlayerRecord = {
      id: crypto.randomUUID(),
      name: trimmedName,
      score: 0,
      lastDelta: 0,
      connected: true,
      joinedAt: Date.now(),
    };
    room.players.set(player.id, player);
    return { room, player, rejoined: false };
  }

  setPlayerConnected(roomCode: string, playerId: string, connected: boolean): boolean {
    const room = this.getRoom(roomCode);
    if (!room) return false;
    const player = room.players.get(playerId);
    if (!player) return false;
    if (player.connected === connected) return false;
    player.connected = connected;
    room.lastActivityAt = Date.now();
    return true;
  }

  leavePlayer(roomCode: string, playerId: string): boolean {
    const room = this.getRoom(roomCode);
    if (!room) return false;
    const player = room.players.get(playerId);
    if (!player) return false;
    room.lastActivityAt = Date.now();
    if (room.phase === "lobby") {
      room.players.delete(playerId);
      return true;
    }
    player.connected = false;
    return true;
  }

  setUploadedQuestions(roomCode: string, questions: Question[], bankName?: string): RoomRecord {
    const room = this.requireRoom(roomCode);
    if (room.phase !== "lobby") {
      throw new RoomError("INVALID_PHASE", "Questions can only be changed while in the lobby.");
    }
    const cleanName = (bankName ?? "").trim() || "Uploaded Questions";
    const filteredQuestions = this.excludedQuestionId
      ? questions.filter((q) => q.id !== this.excludedQuestionId)
      : [...questions];
    const uploadedBank: QuestionBank = {
      id: "uploaded",
      name: cleanName,
      source: "uploaded",
      questions: filteredQuestions,
    };

    const existingIdx = room.banks.findIndex((b) => b.id === "uploaded");
    if (existingIdx >= 0) {
      room.banks[existingIdx] = uploadedBank;
    } else {
      room.banks.push(uploadedBank);
    }

    room.bankSelection = {
      selectedBankIds: ["uploaded"],
      questionLimit: 0,
    };
    this.syncLobbyDeck(room);
    room.lastActivityAt = Date.now();
    return room;
  }

  setBankSelection(roomCode: string, selection: BankSelection): RoomRecord {
    const room = this.requireRoom(roomCode);
    if (room.phase !== "lobby") {
      throw new RoomError("INVALID_PHASE", "Question bank settings can only be changed in the lobby.");
    }

    const validBankIds = new Set(room.banks.map((b) => b.id));
    const filteredIds = [...new Set(selection.selectedBankIds)].filter((id) => validBankIds.has(id));
    if (filteredIds.length === 0) {
      throw new RoomError("NO_BANKS_SELECTED", "Select at least one question bank.");
    }

    const poolSize = collectSelectedQuestions(room.banks, filteredIds).length;
    if (!Number.isInteger(selection.questionLimit) || selection.questionLimit < 0) {
      throw new RoomError("INVALID_QUESTION_COUNT", "Question count must be 0 (Play All) or a positive integer.");
    }
    if (selection.questionLimit > poolSize) {
      throw new RoomError(
        "INVALID_QUESTION_COUNT",
        `Requested ${selection.questionLimit} questions, but only ${poolSize} are available in the selected bank(s).`,
      );
    }

    room.bankSelection = {
      selectedBankIds: filteredIds,
      questionLimit: selection.questionLimit,
    };
    this.syncLobbyDeck(room);
    room.lastActivityAt = Date.now();
    return room;
  }

  resetQuestions(roomCode: string): RoomRecord {
    const room = this.requireRoom(roomCode);
    if (room.phase !== "lobby") {
      throw new RoomError("INVALID_PHASE", "Questions can only be reset while in the lobby.");
    }
    room.banks = cloneBanks(this.defaultBanks, null);
    room.bankSelection = {
      selectedBankIds: room.banks.map((b) => b.id),
      questionLimit: 0,
    };
    this.syncLobbyDeck(room);
    room.lastActivityAt = Date.now();
    return room;
  }

  setTimerSeconds(roomCode: string, timerSeconds: number): RoomRecord {
    const room = this.requireRoom(roomCode);
    if (!Number.isInteger(timerSeconds) || timerSeconds < 0 || timerSeconds > 300) {
      throw new RoomError("INVALID_TIMER", "Timer must be an integer between 0 and 300 seconds.");
    }
    room.timerSeconds = timerSeconds;
    room.lastActivityAt = Date.now();
    return room;
  }

  setVoiceEnabled(roomCode: string, enabled: boolean): RoomRecord {
    const room = this.requireRoom(roomCode);
    room.voiceEnabled = Boolean(enabled);
    room.lastActivityAt = Date.now();
    // If host mutes voice mid-reading, immediately unlock answering
    if (!room.voiceEnabled && room.phase === "reading") {
      this.beginAnswering(room);
    }
    return room;
  }

  startGame(roomCode: string): RoomRecord {
    const room = this.requireRoom(roomCode);
    if (room.phase !== "lobby") {
      throw new RoomError("INVALID_PHASE", "Game has already started.");
    }

    const pool = collectSelectedQuestions(room.banks, room.bankSelection.selectedBankIds);
    if (pool.length === 0) {
      throw new RoomError("NO_QUESTIONS", "Select at least one question bank before starting.");
    }

    // Draw randomly without repeats
    const deck = shuffleInPlace([...pool]);
    const limit = room.bankSelection.questionLimit;
    room.questions = limit > 0 ? deck.slice(0, Math.min(limit, deck.length)) : deck;
    room.questionSource = computeEffectiveSource(room.banks, room.bankSelection.selectedBankIds);

    for (const player of room.players.values()) {
      player.score = 0;
      player.lastDelta = 0;
    }
    room.currentQuestionIndex = 0;

    // Prefetch first question's TTS audio right away
    const firstQ = room.questions[0];
    if (firstQ && room.voiceEnabled) {
      this.ttsService?.prefetch(firstQ.id, composeSpokenQuestionText(firstQ));
    }

    this.beginQuestion(room);
    return room;
  }

  finishReading(roomCode: string, questionId?: string): RoomRecord {
    const room = this.requireRoom(roomCode);
    if (room.phase !== "reading") {
      return room;
    }
    const activeQ = room.questions[room.currentQuestionIndex];
    if (questionId && activeQ && activeQ.id !== questionId) {
      return room;
    }
    this.beginAnswering(room);
    return room;
  }

  lockInAnswer(roomCode: string, playerId: string, choice: string): { room: RoomRecord; order: number } {
    const room = this.requireRoom(roomCode);
    if (room.phase === "reading") {
      throw new RoomError("READING_IN_PROGRESS", "Wait for the question to finish reading before answering.");
    }
    if (room.phase !== "question") {
      throw new RoomError("NOT_ACCEPTING_ANSWERS", "Answers are not being accepted right now.");
    }
    const player = room.players.get(playerId);
    if (!player) {
      throw new RoomError("PLAYER_NOT_FOUND", "Player not found in this room.");
    }
    if (room.lockIns.has(playerId)) {
      throw new RoomError("ALREADY_LOCKED_IN", "Your answer is already locked in and cannot be changed.");
    }
    const question = room.questions[room.currentQuestionIndex];
    if (!question) {
      throw new RoomError("NO_ACTIVE_QUESTION", "No active question.");
    }
    if (!question.choices.includes(choice)) {
      throw new RoomError("INVALID_CHOICE", `"${choice}" is not a valid choice for this question.`);
    }

    room.lockInCounter += 1;
    const order = room.lockInCounter;
    room.lockIns.set(playerId, {
      playerId: player.id,
      playerName: player.name,
      choice,
      lockInOrder: order,
    });
    room.lastActivityAt = Date.now();
    return { room, order };
  }

  revealQuestion(roomCode: string): RoomRecord {
    const room = this.requireRoom(roomCode);
    if (room.phase !== "question" && room.phase !== "reading") {
      return room;
    }
    this.clearTimers(room);

    const question = room.questions[room.currentQuestionIndex];
    if (!question) {
      room.phase = "podium";
      return room;
    }

    const scoringPlayers = [...room.players.values()].map((p) => ({
      id: p.id,
      name: p.name,
      previousScore: p.score,
    }));
    const submissions = [...room.lockIns.values()];
    const reveal = scoreQuestion(question, scoringPlayers, submissions, this.scoring);

    // Apply earned points to players
    for (const result of reveal.playerResults) {
      const player = room.players.get(result.playerId);
      if (player) {
        player.score = result.totalScore;
        player.lastDelta = result.pointsEarned;
      }
    }

    room.reveal = reveal;
    room.phase = "reveal";
    room.lastActivityAt = Date.now();

    // Prefetch the next question's TTS audio while the current reveal is shown
    const nextQ = room.questions[room.currentQuestionIndex + 1];
    if (nextQ && room.voiceEnabled) {
      this.ttsService?.prefetch(nextQ.id, composeSpokenQuestionText(nextQ));
    }

    return room;
  }

  nextStep(roomCode: string): RoomRecord {
    const room = this.requireRoom(roomCode);
    room.lastActivityAt = Date.now();

    switch (room.phase) {
      case "lobby":
        return this.startGame(roomCode);
      case "reading":
        return this.finishReading(roomCode);
      case "question":
        return this.revealQuestion(roomCode);
      case "reveal": {
        const isLastQuestion = room.currentQuestionIndex >= room.questions.length - 1;
        if (isLastQuestion) {
          room.phase = "podium";
        } else {
          room.phase = "scoreboard";
        }
        return room;
      }
      case "scoreboard": {
        const nextIdx = room.currentQuestionIndex + 1;
        if (nextIdx >= room.questions.length) {
          room.phase = "podium";
          return room;
        }
        room.currentQuestionIndex = nextIdx;
        this.beginQuestion(room);
        return room;
      }
      case "podium":
        return room;
    }
  }

  skipQuestion(roomCode: string): RoomRecord {
    const room = this.requireRoom(roomCode);
    this.clearTimers(room);
    room.reveal = null;
    room.lockIns.clear();
    room.lockInCounter = 0;
    room.lastActivityAt = Date.now();

    if (room.phase === "lobby" || room.phase === "podium") {
      return room;
    }

    // From "reading" or "question", skip the active question (+1).
    // From "scoreboard" or "reveal", skip the upcoming question (+2).
    const step = room.phase === "question" || room.phase === "reading" ? 1 : 2;
    const nextIdx = room.currentQuestionIndex + step;
    if (nextIdx >= room.questions.length) {
      room.phase = "podium";
      return room;
    }

    room.currentQuestionIndex = nextIdx;
    this.beginQuestion(room);
    return room;
  }

  replaySamePlayers(roomCode: string): RoomRecord {
    const room = this.requireRoom(roomCode);
    this.clearTimers(room);
    for (const player of room.players.values()) {
      player.score = 0;
      player.lastDelta = 0;
    }
    room.currentQuestionIndex = 0;
    room.lockIns.clear();
    room.lockInCounter = 0;
    room.reveal = null;
    room.phase = "lobby";
    this.syncLobbyDeck(room);
    room.lastActivityAt = Date.now();
    return room;
  }

  getHostState(roomCode: string): HostRoomState {
    const room = this.requireRoom(roomCode);
    const currentQuestion = this.buildPublicQuestion(room);
    const scoreboard = this.buildScoreboard(room);
    const players: PlayerSummary[] = [...room.players.values()]
      .sort((a, b) => a.joinedAt - b.joinedAt)
      .map((p) => ({
        id: p.id,
        name: p.name,
        score: p.score,
        connected: p.connected,
        lockedIn: room.lockIns.has(p.id),
      }));

    const connectedCount = players.filter((p) => p.connected).length;
    const activePlayerCount = Math.max(connectedCount, room.lockIns.size);

    const banks: QuestionBankSummary[] = room.banks.map((b) => ({
      id: b.id,
      name: b.name,
      source: b.source,
      questionCount: b.questions.length,
    }));

    const availableQuestionCount = collectSelectedQuestions(
      room.banks,
      room.bankSelection.selectedBankIds,
    ).length;

    const effectiveCount =
      room.phase === "lobby"
        ? room.bankSelection.questionLimit > 0
          ? Math.min(availableQuestionCount, room.bankSelection.questionLimit)
          : availableQuestionCount
        : room.questions.length;

    const podiumCoWinners =
      scoreboard.length >= 2 && scoreboard[0]!.score === scoreboard[1]!.score;

    return {
      roomCode: room.code,
      phase: room.phase,
      players,
      questionCount: effectiveCount,
      availableQuestionCount,
      questionSource: room.questionSource,
      banks,
      bankSelection: { ...room.bankSelection, selectedBankIds: [...room.bankSelection.selectedBankIds] },
      currentQuestionIndex: room.currentQuestionIndex,
      currentQuestion,
      lockedInCount: room.lockIns.size,
      activePlayerCount,
      timerSeconds: room.timerSeconds,
      timerDurationMs:
        room.phase === "question" && room.activeTimerDurationMs !== null
          ? room.activeTimerDurationMs
          : null,
      timerRemainingMs:
        room.phase === "question" && room.questionEndsAt !== null
          ? Math.max(0, room.questionEndsAt - Date.now())
          : null,
      readingCapRemainingMs:
        room.phase === "reading" && room.readingCapEndsAt !== null
          ? Math.max(0, room.readingCapEndsAt - Date.now())
          : null,
      voiceEnabled: room.voiceEnabled,
      ttsConfigured: this.ttsService?.isConfigured() ?? false,
      reveal: room.phase === "reveal" ? room.reveal : null,
      scoreboard,
      scoring: this.scoring,
      podiumCoWinners,
    };
  }

  getPlayerState(roomCode: string, playerId: string): PlayerSelfState {
    const room = this.requireRoom(roomCode);
    const player = room.players.get(playerId);
    if (!player) {
      throw new RoomError("PLAYER_NOT_FOUND", "Player not found in this room.");
    }

    const scoreboard = this.buildScoreboard(room);
    const entry = scoreboard.find((e) => e.playerId === playerId);
    const lockIn = room.lockIns.get(playerId) ?? null;
    const lastResult: PlayerRoundResult | null =
      room.phase === "reveal" && room.reveal
        ? (room.reveal.playerResults.find((r) => r.playerId === playerId) ?? null)
        : null;

    const podiumCoWinners =
      scoreboard.length >= 2 && scoreboard[0]!.score === scoreboard[1]!.score;

    return {
      roomCode: room.code,
      playerId: player.id,
      playerName: player.name,
      phase: room.phase,
      score: player.score,
      rank: entry?.rank ?? 1,
      totalPlayers: room.players.size,
      currentQuestion:
        room.phase === "reading" || room.phase === "question"
          ? this.buildPublicQuestion(room)
          : null,
      lockedChoice: lockIn?.choice ?? null,
      lockInOrder: lockIn?.lockInOrder ?? null,
      timerRemainingMs:
        room.phase === "question" && room.questionEndsAt !== null
          ? Math.max(0, room.questionEndsAt - Date.now())
          : null,
      lastResult,
      reveal:
        room.phase === "reveal" && room.reveal
          ? {
              winningChoices: room.reveal.winningChoices,
              ...(room.reveal.revealNote !== undefined ? { revealNote: room.reveal.revealNote } : {}),
              firstCorrectLockIn: room.reveal.firstCorrectLockIn,
              isTieVote: room.reveal.isTieVote,
            }
          : null,
      podium:
        room.phase === "podium"
          ? scoreboard.filter((entry, idx) => idx < 3 || entry.rank === 1)
          : [],
      podiumCoWinners,
    };
  }

  /** Clean up rooms idle for more than maxIdleMs (prevents unbounded memory growth). */
  pruneIdleRooms(maxIdleMs = 6 * 60 * 60 * 1000): number {
    const cutoff = Date.now() - maxIdleMs;
    let removed = 0;
    for (const [code, room] of this.rooms.entries()) {
      if (room.lastActivityAt < cutoff) {
        this.clearTimers(room);
        this.rooms.delete(code);
        removed += 1;
      }
    }
    return removed;
  }

  getRoomCount(): number {
    return this.rooms.size;
  }

  dispose(): void {
    for (const room of this.rooms.values()) {
      this.clearTimers(room);
    }
    this.rooms.clear();
  }

  private syncLobbyDeck(room: RoomRecord): void {
    const pool = collectSelectedQuestions(room.banks, room.bankSelection.selectedBankIds);
    const limit = room.bankSelection.questionLimit;
    if (limit > pool.length) {
      room.bankSelection.questionLimit = 0;
    }
    room.questions =
      room.bankSelection.questionLimit > 0
        ? pool.slice(0, room.bankSelection.questionLimit)
        : pool;
    room.questionSource = computeEffectiveSource(room.banks, room.bankSelection.selectedBankIds);
    room.currentQuestionIndex = 0;
  }

  private requireRoom(roomCode: string): RoomRecord {
    const room = this.getRoom(roomCode);
    if (!room) {
      throw new RoomError("ROOM_NOT_FOUND", `Room "${roomCode}" was not found.`);
    }
    return room;
  }

  private beginQuestion(room: RoomRecord): void {
    this.clearTimers(room);
    room.lockIns.clear();
    room.lockInCounter = 0;
    room.reveal = null;
    room.lastActivityAt = Date.now();

    const q = room.questions[room.currentQuestionIndex];
    if (!q) {
      room.phase = "podium";
      return;
    }

    if (room.voiceEnabled) {
      room.phase = "reading";
      const capMs = this.readingCapMsOverride ?? estimateReadingCapMs(composeSpokenQuestionText(q));
      room.readingCapEndsAt = Date.now() + capMs;
      room.readingTimerHandle = setTimeout(() => {
        if (room.phase === "reading") {
          this.beginAnswering(room);
          this.onRoomUpdated?.(room.code);
        }
      }, capMs);
      return;
    }

    this.beginAnswering(room);
  }

  private beginAnswering(room: RoomRecord): void {
    this.clearTimers(room);
    room.phase = "question";
    room.answeringStartedAt = Date.now();
    room.lastActivityAt = Date.now();

    if (room.timerSeconds > 0) {
      const durationMs = room.timerSeconds * 1000;
      room.activeTimerDurationMs = durationMs;
      room.questionEndsAt = Date.now() + durationMs;
      room.timerHandle = setTimeout(() => {
        if (room.phase === "question") {
          this.revealQuestion(room.code);
          this.onRoomUpdated?.(room.code);
        }
      }, durationMs);
    } else {
      room.activeTimerDurationMs = null;
      room.questionEndsAt = null;
    }
  }

  private clearTimers(room: RoomRecord): void {
    if (room.timerHandle !== null) {
      clearTimeout(room.timerHandle);
      room.timerHandle = null;
    }
    room.activeTimerDurationMs = null;
    room.questionEndsAt = null;
    if (room.readingTimerHandle !== null) {
      clearTimeout(room.readingTimerHandle);
      room.readingTimerHandle = null;
    }
    room.readingCapEndsAt = null;
  }

  private buildPublicQuestion(room: RoomRecord): PublicQuestion | null {
    if (room.phase !== "reading" && room.phase !== "question" && room.phase !== "reveal") {
      return null;
    }
    const q = room.questions[room.currentQuestionIndex];
    if (!q) return null;
    return {
      id: q.id,
      type: q.type,
      category: resolveQuestionCategory(q),
      prompt: q.prompt,
      spokenPrompt: composeSpokenQuestionText(q),
      choices: q.choices,
      index: room.currentQuestionIndex,
      total: room.questions.length,
    };
  }

  private buildScoreboard(room: RoomRecord): ScoreboardEntry[] {
    const sorted = [...room.players.values()].sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.name.localeCompare(b.name);
    });

    const entries: ScoreboardEntry[] = [];
    let currentRank = 0;
    let lastScore = -1;
    for (let i = 0; i < sorted.length; i++) {
      const p = sorted[i]!;
      if (p.score !== lastScore) {
        currentRank = i + 1;
        lastScore = p.score;
      }
      entries.push({
        rank: currentRank,
        playerId: p.id,
        playerName: p.name,
        score: p.score,
        lastDelta: p.lastDelta,
        connected: p.connected,
      });
    }
    return entries;
  }
}
