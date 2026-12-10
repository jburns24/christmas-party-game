import type {
  ChoiceBreakdown,
  FirstLockInCallout,
  PlayerRoundResult,
  Question,
  RevealData,
  ScoringConfig,
} from "./types.js";
import { assertNever } from "./types.js";

export const DEFAULT_SCORING_CONFIG: ScoringConfig = {
  maxPoints: 1000,
  stepPoints: 50,
  minPoints: 200,
};

export interface LockInSubmission {
  playerId: string;
  playerName: string;
  choice: string;
  /** Monotonic 1-based lock-in sequence number assigned by the server on lock-in */
  lockInOrder: number;
}

export interface ScoringPlayer {
  id: string;
  name: string;
  previousScore: number;
}

/**
 * Compute points for a correct answer given its 0-based rank among correct lock-ins.
 */
export function computePointsForCorrectOrder(
  zeroBasedCorrectIndex: number,
  config: ScoringConfig = DEFAULT_SCORING_CONFIG,
): number {
  const raw = config.maxPoints - zeroBasedCorrectIndex * config.stepPoints;
  return Math.max(config.minPoints, raw);
}

/**
 * Determine winning choices for a question.
 * - For 'choice': the fixed `question.answer`.
 * - For 'vote': the choice(s) with the highest number of votes (ties share the win).
 */
export function determineWinningChoices(
  question: Question,
  submissions: readonly LockInSubmission[],
): { winningChoices: string[]; isTieVote: boolean } {
  switch (question.type) {
    case "choice":
      return {
        winningChoices: question.answer !== null ? [question.answer] : [],
        isTieVote: false,
      };
    case "vote": {
      if (submissions.length === 0) {
        return { winningChoices: [], isTieVote: false };
      }
      const counts = new Map<string, number>();
      for (const choice of question.choices) {
        counts.set(choice, 0);
      }
      for (const sub of submissions) {
        counts.set(sub.choice, (counts.get(sub.choice) ?? 0) + 1);
      }
      let maxCount = 0;
      for (const count of counts.values()) {
        if (count > maxCount) {
          maxCount = count;
        }
      }
      if (maxCount === 0) {
        return { winningChoices: [], isTieVote: false };
      }
      const winners = question.choices.filter((choice) => (counts.get(choice) ?? 0) === maxCount);
      return {
        winningChoices: winners,
        isTieVote: winners.length > 1,
      };
    }
    default:
      return assertNever(question.type);
  }
}

/**
 * Score a completed question across all players in the room.
 * Correct answers score by lock-in order among correct players; wrong or missing = 0.
 */
export function scoreQuestion(
  question: Question,
  players: readonly ScoringPlayer[],
  submissions: readonly LockInSubmission[],
  config: ScoringConfig = DEFAULT_SCORING_CONFIG,
): RevealData {
  const sortedSubs = [...submissions].sort((a, b) => a.lockInOrder - b.lockInOrder);
  const subByPlayer = new Map<string, LockInSubmission>();
  for (const sub of sortedSubs) {
    subByPlayer.set(sub.playerId, sub);
  }

  const { winningChoices, isTieVote } = determineWinningChoices(question, sortedSubs);
  const winningSet = new Set(winningChoices);

  // Assign 1-based correctOrder and points to winning submissions in lock-in order
  const pointsByPlayer = new Map<string, { points: number; correctOrder: number }>();
  let correctRank = 0;
  for (const sub of sortedSubs) {
    if (winningSet.has(sub.choice)) {
      const points = computePointsForCorrectOrder(correctRank, config);
      correctRank += 1;
      pointsByPlayer.set(sub.playerId, { points, correctOrder: correctRank });
    }
  }

  // Build choice breakdown
  const breakdown: ChoiceBreakdown[] = question.choices.map((choice) => {
    const pickers = sortedSubs.filter((s) => s.choice === choice).map((s) => s.playerName);
    return {
      choice,
      isWinner: winningSet.has(choice),
      count: pickers.length,
      players: pickers,
    };
  });

  // Build per-player round results
  const playerResults: PlayerRoundResult[] = players.map((player) => {
    const sub = subByPlayer.get(player.id);
    if (!sub) {
      return {
        playerId: player.id,
        playerName: player.name,
        choice: null,
        isCorrect: false,
        pointsEarned: 0,
        totalScore: player.previousScore,
        lockInOrder: null,
        correctOrder: null,
      };
    }
    const winInfo = pointsByPlayer.get(player.id);
    const pointsEarned = winInfo?.points ?? 0;
    return {
      playerId: player.id,
      playerName: player.name,
      choice: sub.choice,
      isCorrect: winInfo !== undefined,
      pointsEarned,
      totalScore: player.previousScore + pointsEarned,
      lockInOrder: sub.lockInOrder,
      correctOrder: winInfo?.correctOrder ?? null,
    };
  });

  // Sort playerResults: highest points earned first, then fastest lock-in, then name
  playerResults.sort((a, b) => {
    if (b.pointsEarned !== a.pointsEarned) return b.pointsEarned - a.pointsEarned;
    if (a.lockInOrder !== null && b.lockInOrder !== null && a.lockInOrder !== b.lockInOrder) {
      return a.lockInOrder - b.lockInOrder;
    }
    if (a.lockInOrder !== null && b.lockInOrder === null) return -1;
    if (a.lockInOrder === null && b.lockInOrder !== null) return 1;
    return a.playerName.localeCompare(b.playerName);
  });

  const firstCorrectSub = sortedSubs.find((s) => winningSet.has(s.choice)) ?? null;
  const firstCorrectLockIn: FirstLockInCallout | null = firstCorrectSub
    ? {
        playerId: firstCorrectSub.playerId,
        playerName: firstCorrectSub.playerName,
        pointsEarned: pointsByPlayer.get(firstCorrectSub.playerId)?.points ?? 0,
        choice: firstCorrectSub.choice,
        isCorrect: true,
      }
    : null;

  const firstOverallSub = sortedSubs[0] ?? null;
  const firstOverallLockIn: FirstLockInCallout | null = firstOverallSub
    ? {
        playerId: firstOverallSub.playerId,
        playerName: firstOverallSub.playerName,
        pointsEarned: pointsByPlayer.get(firstOverallSub.playerId)?.points ?? 0,
        choice: firstOverallSub.choice,
        isCorrect: winningSet.has(firstOverallSub.choice),
      }
    : null;

  return {
    questionId: question.id,
    type: question.type,
    prompt: question.prompt,
    winningChoices,
    ...(question.reveal_note !== undefined ? { revealNote: question.reveal_note } : {}),
    breakdown,
    playerResults,
    firstCorrectLockIn,
    firstOverallLockIn,
    isTieVote,
  };
}
