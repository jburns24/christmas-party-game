export type QuestionType = "choice" | "vote";

export const QUESTION_CATEGORIES = [
  "who_said",
  "most_likely_to",
  "finish_the_quote",
  "who_did_it",
  "lore",
  "story",
  "trivia",
] as const;

export type QuestionCategory = (typeof QUESTION_CATEGORIES)[number];

export interface Question {
  id: string;
  type: QuestionType;
  prompt: string;
  choices: string[];
  answer: string | null;
  reveal_note?: string;
  category?: QuestionCategory;
  intro?: string;
}

export interface SampleQuestionPreview {
  id: string;
  type: QuestionType;
  prompt: string;
  choices: string[];
}

export type QuestionSource = "sample" | "file" | "uploaded";

export interface QuestionBankSummary {
  id: string;
  name: string;
  source: QuestionSource;
  questionCount: number;
}

export interface BankSelection {
  selectedBankIds: string[];
  /** Number of questions to play; 0 means Play All from the selected banks. */
  questionLimit: number;
}

export type RoomPhase =
  | "lobby"
  | "reading"
  | "question"
  | "reveal"
  | "scoreboard"
  | "podium";

export interface ScoringConfig {
  maxPoints: number;
  stepPoints: number;
  minPoints: number;
}

export interface PlayerSummary {
  id: string;
  name: string;
  score: number;
  connected: boolean;
  lockedIn: boolean;
}

export interface PublicQuestion {
  id: string;
  type: QuestionType;
  category: QuestionCategory;
  prompt: string;
  /** Spoken text (`<intro> <prompt>`) without audio tags, used for browser speech fallback and TTS parity. */
  spokenPrompt: string;
  choices: string[];
  index: number;
  total: number;
}

export interface ChoiceBreakdown {
  choice: string;
  isWinner: boolean;
  count: number;
  players: string[];
}

export interface PlayerRoundResult {
  playerId: string;
  playerName: string;
  choice: string | null;
  isCorrect: boolean;
  pointsEarned: number;
  totalScore: number;
  lockInOrder: number | null; // 1-based overall lock-in order, or null if not answered
  correctOrder: number | null; // 1-based order among correct answers, or null if wrong/unanswered
}

export interface FirstLockInCallout {
  playerId: string;
  playerName: string;
  pointsEarned: number;
  choice: string;
  isCorrect: boolean;
}

export interface RevealData {
  questionId: string;
  type: QuestionType;
  prompt: string;
  winningChoices: string[];
  revealNote?: string;
  breakdown: ChoiceBreakdown[];
  playerResults: PlayerRoundResult[];
  firstCorrectLockIn: FirstLockInCallout | null;
  firstOverallLockIn: FirstLockInCallout | null;
  isTieVote: boolean;
}

export interface ScoreboardEntry {
  rank: number;
  playerId: string;
  playerName: string;
  score: number;
  lastDelta: number;
  connected: boolean;
}

export interface HostRoomState {
  roomCode: string;
  phase: RoomPhase;
  players: PlayerSummary[];
  questionCount: number;
  availableQuestionCount: number;
  questionSource: QuestionSource;
  banks: QuestionBankSummary[];
  bankSelection: BankSelection;
  currentQuestionIndex: number;
  currentQuestion: PublicQuestion | null;
  lockedInCount: number;
  activePlayerCount: number;
  timerSeconds: number;
  timerDurationMs: number | null;
  timerRemainingMs: number | null;
  readingCapRemainingMs: number | null;
  voiceEnabled: boolean;
  ttsConfigured: boolean;
  reveal: RevealData | null;
  scoreboard: ScoreboardEntry[];
  scoring: ScoringConfig;
  podiumCoWinners: boolean;
}

export interface PlayerSelfState {
  roomCode: string;
  playerId: string;
  playerName: string;
  phase: RoomPhase;
  score: number;
  rank: number;
  totalPlayers: number;
  currentQuestion: PublicQuestion | null;
  lockedChoice: string | null;
  lockInOrder: number | null;
  timerRemainingMs: number | null;
  lastResult: PlayerRoundResult | null;
  reveal: {
    winningChoices: string[];
    revealNote?: string;
    firstCorrectLockIn: FirstLockInCallout | null;
    isTieVote: boolean;
  } | null;
  podium: ScoreboardEntry[];
  podiumCoWinners: boolean;
}

export type ClientMessage =
  | { type: "ping"; ts: number }
  | { type: "host:create_room"; authToken?: string }
  | { type: "host:reconnect"; roomCode: string; hostToken: string; authToken?: string }
  | { type: "host:start_game" }
  | { type: "host:reading_done"; questionId?: string }
  | { type: "host:reveal" }
  | { type: "host:next" }
  | { type: "host:skip" }
  | { type: "host:replay" }
  | { type: "host:set_timer"; timerSeconds: number }
  | { type: "host:set_voice"; enabled: boolean }
  | { type: "host:set_questions"; rawJson: string; bankName?: string }
  | { type: "host:set_bank_selection"; selectedBankIds: string[]; questionLimit: number }
  | { type: "host:reset_questions" }
  | { type: "player:join"; roomCode: string; name: string; playerId?: string; joinPassword?: string }
  | { type: "player:leave" }
  | { type: "player:lock_in"; choice: string };

export type ServerMessage =
  | { type: "pong"; ts: number }
  | { type: "error"; code: string; message: string }
  | { type: "host:room_created"; roomCode: string; hostToken: string; state: HostRoomState }
  | { type: "host:state"; state: HostRoomState }
  | { type: "host:questions_updated"; count: number; source: QuestionSource }
  | { type: "player:joined"; playerId: string; roomCode: string; state: PlayerSelfState }
  | { type: "player:state"; state: PlayerSelfState }
  | { type: "room:closed"; reason: string };

export function assertNever(value: never): never {
  throw new Error(`Unexpected value: ${JSON.stringify(value)}`);
}
