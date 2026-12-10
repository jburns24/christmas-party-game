import { describe, expect, it } from "vitest";
import {
  computePointsForCorrectOrder,
  DEFAULT_SCORING_CONFIG,
  determineWinningChoices,
  scoreQuestion,
} from "../src/shared/scoring.js";
import type { LockInSubmission, ScoringPlayer } from "../src/shared/scoring.js";
import type { Question, ScoringConfig } from "../src/shared/types.js";

describe("computePointsForCorrectOrder", () => {
  it("decreases by step from maxPoints and clamps at minPoints floor", () => {
    expect(computePointsForCorrectOrder(0, DEFAULT_SCORING_CONFIG)).toBe(1000);
    expect(computePointsForCorrectOrder(1, DEFAULT_SCORING_CONFIG)).toBe(950);
    expect(computePointsForCorrectOrder(2, DEFAULT_SCORING_CONFIG)).toBe(900);
    expect(computePointsForCorrectOrder(16, DEFAULT_SCORING_CONFIG)).toBe(200);
    expect(computePointsForCorrectOrder(25, DEFAULT_SCORING_CONFIG)).toBe(200);
  });

  it("supports custom scoring configuration", () => {
    const custom: ScoringConfig = { maxPoints: 500, stepPoints: 100, minPoints: 150 };
    expect(computePointsForCorrectOrder(0, custom)).toBe(500);
    expect(computePointsForCorrectOrder(1, custom)).toBe(400);
    expect(computePointsForCorrectOrder(2, custom)).toBe(300);
    expect(computePointsForCorrectOrder(3, custom)).toBe(200);
    expect(computePointsForCorrectOrder(4, custom)).toBe(150);
  });
});

describe("scoreQuestion — choice questions", () => {
  const question: Question = {
    id: "q1",
    type: "choice",
    prompt: "Who deployed tinsel to production?",
    choices: ["Elf A", "Reindeer B", "Snowman C", "Gingerbread D", "Mrs. Claus", "Frosty"],
    answer: "Elf A",
    reveal_note: "Zero regrets.",
  };

  const players: ScoringPlayer[] = [
    { id: "p1", name: "Alice", previousScore: 500 },
    { id: "p2", name: "Bob", previousScore: 200 },
    { id: "p3", name: "Carol", previousScore: 0 },
    { id: "p4", name: "Dave", previousScore: 100 },
  ];

  it("awards points by lock-in order among correct answers; wrong answers get 0 and do not consume slots", () => {
    const submissions: LockInSubmission[] = [
      // Bob locks in first overall, but WRONG
      { playerId: "p2", playerName: "Bob", choice: "Reindeer B", lockInOrder: 1 },
      // Carol locks in 2nd overall, 1st CORRECT -> 1000 pts
      { playerId: "p3", playerName: "Carol", choice: "Elf A", lockInOrder: 2 },
      // Alice locks in 3rd overall, 2nd CORRECT -> 950 pts
      { playerId: "p1", playerName: "Alice", choice: "Elf A", lockInOrder: 3 },
      // Dave did not answer -> 0 pts
    ];

    const reveal = scoreQuestion(question, players, submissions);

    expect(reveal.winningChoices).toEqual(["Elf A"]);
    expect(reveal.isTieVote).toBe(false);
    expect(reveal.revealNote).toBe("Zero regrets.");

    expect(reveal.firstOverallLockIn).toEqual({
      playerId: "p2",
      playerName: "Bob",
      pointsEarned: 0,
      choice: "Reindeer B",
      isCorrect: false,
    });
    expect(reveal.firstCorrectLockIn).toEqual({
      playerId: "p3",
      playerName: "Carol",
      pointsEarned: 1000,
      choice: "Elf A",
      isCorrect: true,
    });

    const byId = new Map(reveal.playerResults.map((r) => [r.playerId, r]));
    expect(byId.get("p3")).toMatchObject({
      isCorrect: true,
      pointsEarned: 1000,
      totalScore: 1000,
      correctOrder: 1,
    });
    expect(byId.get("p1")).toMatchObject({
      isCorrect: true,
      pointsEarned: 950,
      totalScore: 1450,
      correctOrder: 2,
    });
    expect(byId.get("p2")).toMatchObject({
      isCorrect: false,
      pointsEarned: 0,
      totalScore: 200,
      correctOrder: null,
    });
    expect(byId.get("p4")).toMatchObject({
      choice: null,
      isCorrect: false,
      pointsEarned: 0,
      totalScore: 100,
      lockInOrder: null,
    });
  });

  it("handles when nobody answers correctly", () => {
    const submissions: LockInSubmission[] = [
      { playerId: "p1", playerName: "Alice", choice: "Frosty", lockInOrder: 1 },
    ];
    const reveal = scoreQuestion(question, players, submissions);
    expect(reveal.firstCorrectLockIn).toBeNull();
    expect(reveal.firstOverallLockIn?.playerName).toBe("Alice");
    expect(reveal.playerResults.every((r) => r.pointsEarned === 0)).toBe(true);
  });
});

describe("scoreQuestion — vote questions", () => {
  const voteQuestion: Question = {
    id: "v1",
    type: "vote",
    prompt: "Most likely to reply-all?",
    choices: ["Elf A", "Reindeer B", "Snowman C", "Gingerbread D", "Sugarplum E", "Frosty"],
    answer: null,
  };

  const players: ScoringPlayer[] = [
    { id: "p1", name: "P1", previousScore: 0 },
    { id: "p2", name: "P2", previousScore: 0 },
    { id: "p3", name: "P3", previousScore: 0 },
    { id: "p4", name: "P4", previousScore: 0 },
  ];

  it("picks the majority vote as winner and scores pickers by lock-in order", () => {
    const submissions: LockInSubmission[] = [
      { playerId: "p1", playerName: "P1", choice: "Snowman C", lockInOrder: 1 },
      { playerId: "p2", playerName: "P2", choice: "Elf A", lockInOrder: 2 },
      { playerId: "p3", playerName: "P3", choice: "Snowman C", lockInOrder: 3 },
      { playerId: "p4", playerName: "P4", choice: "Snowman C", lockInOrder: 4 },
    ];

    const reveal = scoreQuestion(voteQuestion, players, submissions);
    expect(reveal.winningChoices).toEqual(["Snowman C"]);
    expect(reveal.isTieVote).toBe(false);
    expect(reveal.firstCorrectLockIn?.playerId).toBe("p1");

    const byId = new Map(reveal.playerResults.map((r) => [r.playerId, r]));
    expect(byId.get("p1")?.pointsEarned).toBe(1000);
    expect(byId.get("p3")?.pointsEarned).toBe(950);
    expect(byId.get("p4")?.pointsEarned).toBe(900);
    expect(byId.get("p2")?.pointsEarned).toBe(0);
  });

  it("treats tied top vote counts as shared winners and scores all winning pickers by lock-in order", () => {
    const submissions: LockInSubmission[] = [
      { playerId: "p1", playerName: "P1", choice: "Elf A", lockInOrder: 1 },
      { playerId: "p2", playerName: "P2", choice: "Frosty", lockInOrder: 2 },
      { playerId: "p3", playerName: "P3", choice: "Frosty", lockInOrder: 3 },
      { playerId: "p4", playerName: "P4", choice: "Elf A", lockInOrder: 4 },
    ];

    const reveal = scoreQuestion(voteQuestion, players, submissions);
    expect(reveal.winningChoices).toEqual(["Elf A", "Frosty"]);
    expect(reveal.isTieVote).toBe(true);

    const byId = new Map(reveal.playerResults.map((r) => [r.playerId, r]));
    expect(byId.get("p1")?.pointsEarned).toBe(1000);
    expect(byId.get("p2")?.pointsEarned).toBe(950);
    expect(byId.get("p3")?.pointsEarned).toBe(900);
    expect(byId.get("p4")?.pointsEarned).toBe(850);
  });

  it("returns empty winningChoices when no votes are cast", () => {
    const { winningChoices, isTieVote } = determineWinningChoices(voteQuestion, []);
    expect(winningChoices).toEqual([]);
    expect(isTieVote).toBe(false);
  });
});
