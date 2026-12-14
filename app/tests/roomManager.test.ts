import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadInitialQuestionBanks } from "../src/server/questionsLoader.js";
import { RoomError, RoomManager } from "../src/server/roomManager.js";
import { resolveSampleQuestion } from "../src/server/sampleQuestion.js";
import { DEFAULT_SCORING_CONFIG } from "../src/shared/scoring.js";
import type { QuestionBank } from "../src/server/questionsLoader.js";

const BANK_A: QuestionBank = {
  id: "bank-a",
  name: "Bank A",
  source: "file",
  questions: [
    {
      id: "k01",
      type: "choice",
      prompt: "Question A1",
      choices: ["Elf A", "Reindeer B", "Snowman C", "Gingerbread D", "Mrs. Claus", "Frosty"],
      answer: "Elf A",
      reveal_note: "Note A1",
    },
    {
      id: "n01",
      type: "vote",
      prompt: "Question A2",
      choices: ["Elf A", "Reindeer B", "Snowman C", "Gingerbread D", "Mrs. Claus", "Frosty"],
      answer: null,
      reveal_note: "Note A2",
    },
  ],
};

const BANK_B: QuestionBank = {
  id: "bank-b",
  name: "Bank B",
  source: "file",
  questions: [
    {
      id: "e01",
      type: "choice",
      prompt: "Question B1",
      choices: ["Red", "Green", "Gold", "Blue", "Purple", "Teal"],
      answer: "Gold",
      reveal_note: "Note B1",
    },
  ],
};

afterEach(() => {
  vi.useRealTimers();
});

describe("loadInitialQuestionBanks", () => {
  it("loads all .json files from a directory and comma-separated paths", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cpg-banks-"));
    try {
      const file1 = path.join(tmpDir, "01-slack-quotes.json");
      const file2 = path.join(tmpDir, "02-holiday-trivia.json");
      fs.writeFileSync(file1, JSON.stringify(BANK_A.questions));
      fs.writeFileSync(file2, JSON.stringify(BANK_B.questions));

      const fromDir = loadInitialQuestionBanks(tmpDir);
      expect(fromDir.source).toBe("file");
      expect(fromDir.banks).toHaveLength(2);
      expect(fromDir.banks[0]?.questions).toHaveLength(2);
      expect(fromDir.banks[1]?.questions).toHaveLength(1);

      const fromCsv = loadInitialQuestionBanks(`${file2},${file1}`);
      expect(fromCsv.banks).toHaveLength(2);
      expect(fromCsv.banks[0]?.questions[0]?.id).toBe("e01");
      expect(fromCsv.banks[1]?.questions[0]?.id).toBe("k01");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("loads a 119-question ConfigMap-style questions.json with k01/n01/e01 string IDs", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cpg-119-"));
    try {
      const prefixes = ["k", "n", "e"];
      const questions = Array.from({ length: 119 }, (_, idx) => {
        const prefix = prefixes[idx % 3]!;
        const num = String(Math.floor(idx / 3) + 1).padStart(2, "0");
        const isVote = idx % 4 === 0;
        const choices = ["Opt 1", "Opt 2", "Opt 3", "Opt 4", "Opt 5", "Opt 6"];
        return {
          id: `${prefix}${num}`,
          type: isVote ? "vote" : "choice",
          prompt: `Sample prompt ${idx + 1}`,
          choices,
          answer: isVote ? null : "Opt 1",
          reveal_note: `Backstory ${idx + 1}`,
        };
      });
      fs.writeFileSync(path.join(tmpDir, "questions.json"), JSON.stringify(questions));

      const loaded = loadInitialQuestionBanks(tmpDir);
      expect(loaded.banks).toHaveLength(1);
      expect(loaded.banks[0]?.questions).toHaveLength(119);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("resolveSampleQuestion", () => {
  it("excludes SAMPLE_QUESTION_ID from play and omits answer", () => {
    const resolved = resolveSampleQuestion([BANK_A, BANK_B], "k01");
    expect(resolved.excludedQuestionId).toBe("k01");
    expect(resolved.preview.id).toBe("k01");
    expect(resolved.preview.choices).toHaveLength(6);
    expect("answer" in resolved.preview).toBe(false);

    const rm = new RoomManager({
      defaultBanks: [BANK_A, BANK_B],
      defaultQuestionSource: "file",
      defaultTimerSeconds: 0,
      scoring: DEFAULT_SCORING_CONFIG,
      excludedQuestionId: resolved.excludedQuestionId,
    });
    const room = rm.createRoom();
    expect(rm.getHostState(room.code).availableQuestionCount).toBe(2);
    rm.startGame(room.code);
    expect(room.questions.some((q) => q.id === "k01")).toBe(false);
    rm.dispose();
  });
});

describe("RoomManager game flow, reading phase, timer expiry, reveal pause, ties & join password", () => {
  it("supports question-count limits up to full pool, Play All, lock-in immutability, reconnect, leave, and replay", () => {
    const rm = new RoomManager({
      defaultBanks: [BANK_A, BANK_B],
      defaultQuestionSource: "file",
      defaultTimerSeconds: 0,
      scoring: DEFAULT_SCORING_CONFIG,
    });

    const room = rm.createRoom();
    expect(room.code).toMatch(/^[A-Z]{4}$/);

    // Rejects count > pool size
    expect(() =>
      rm.setBankSelection(room.code, {
        selectedBankIds: ["bank-a", "bank-b"],
        questionLimit: 4,
      }),
    ).toThrow(RoomError);

    // Accepts Play All (0) and explicit count (2)
    rm.setBankSelection(room.code, {
      selectedBankIds: ["bank-a", "bank-b"],
      questionLimit: 0,
    });
    expect(rm.getHostState(room.code).questionCount).toBe(3);

    rm.setBankSelection(room.code, {
      selectedBankIds: ["bank-a", "bank-b"],
      questionLimit: 2,
    });
    expect(rm.getHostState(room.code).questionCount).toBe(2);

    // Mute voice so startGame goes straight to answering
    rm.setVoiceEnabled(room.code, false);

    const { player: p1 } = rm.joinPlayer(room.code, "Elf One");
    const { player: p2 } = rm.joinPlayer(room.code, "Elf Two");

    rm.startGame(room.code);
    const hostQ1 = rm.getHostState(room.code);
    expect(hostQ1.phase).toBe("question");
    expect(hostQ1.questionCount).toBe(2);
    expect(hostQ1.currentQuestion?.choices).toHaveLength(6);

    const firstChoice = hostQ1.currentQuestion!.choices[0]!;
    const secondChoice = hostQ1.currentQuestion!.choices[1]!;

    // Lock in answers
    rm.lockInAnswer(room.code, p1.id, firstChoice);
    rm.lockInAnswer(room.code, p2.id, secondChoice);

    // Cannot change answer after lock-in
    expect(() => rm.lockInAnswer(room.code, p1.id, secondChoice)).toThrow(RoomError);

    // Simulate p1 disconnecting and reconnecting by playerId
    rm.setPlayerConnected(room.code, p1.id, false);
    const rejoin = rm.joinPlayer(room.code, "Elf One", p1.id);
    expect(rejoin.rejoined).toBe(true);
    expect(rm.getPlayerState(room.code, p1.id).lockedChoice).toBe(firstChoice);

    // Reveal -> Scoreboard -> Question 2 -> Skip -> Podium
    rm.revealQuestion(room.code);
    rm.nextStep(room.code);
    expect(rm.getHostState(room.code).phase).toBe("scoreboard");

    rm.nextStep(room.code);
    expect(rm.getHostState(room.code).phase).toBe("question");

    rm.skipQuestion(room.code);
    expect(rm.getHostState(room.code).phase).toBe("podium");

    // Replay same players -> back to lobby with 0 scores and same players
    rm.replaySamePlayers(room.code);
    const afterReplay = rm.getHostState(room.code);
    expect(afterReplay.phase).toBe("lobby");
    expect(afterReplay.players).toHaveLength(2);
    expect(afterReplay.players.every((p) => p.score === 0)).toBe(true);

    // Leaving in lobby removes player and frees their name
    expect(rm.leavePlayer(room.code, p2.id)).toBe(true);
    expect(rm.getHostState(room.code).players).toHaveLength(1);
    expect(() => rm.joinPlayer(room.code, "Elf Two")).not.toThrow();

    rm.dispose();
  });

  it("holds in reading phase until reading_done or safety cap, then expires 3s timer to reveal and pauses", () => {
    vi.useFakeTimers();
    const updates: string[] = [];
    const rm = new RoomManager({
      defaultBanks: [BANK_A],
      defaultQuestionSource: "file",
      defaultTimerSeconds: 3,
      scoring: DEFAULT_SCORING_CONFIG,
      readingCapMsOverride: 5000,
      onRoomUpdated: (code) => updates.push(code),
    });

    const room = rm.createRoom();
    const { player: p1 } = rm.joinPlayer(room.code, "Buddy");
    rm.startGame(room.code);

    // Starts in reading phase; players cannot lock in yet
    expect(rm.getHostState(room.code).phase).toBe("reading");
    const activeQ = rm.getHostState(room.code).currentQuestion!;
    expect(() => rm.lockInAnswer(room.code, p1.id, activeQ.choices[0]!)).toThrow(
      /finish reading/i,
    );

    // Host signals reading_done -> transitions to question & starts 3s timer
    rm.finishReading(room.code, activeQ.id);
    expect(rm.getHostState(room.code).phase).toBe("question");

    // Player locks in during the 3s window
    rm.lockInAnswer(room.code, p1.id, activeQ.choices[0]!);

    // After 3 seconds, auto-reveals
    vi.advanceTimersByTime(3000);
    expect(rm.getHostState(room.code).phase).toBe("reveal");

    // Reveal pauses indefinitely until host presses Next (no auto-advance)
    vi.advanceTimersByTime(60_000);
    expect(rm.getHostState(room.code).phase).toBe("reveal");

    // Advance to scoreboard -> also pauses indefinitely
    rm.nextStep(room.code);
    expect(rm.getHostState(room.code).phase).toBe("scoreboard");
    vi.advanceTimersByTime(60_000);
    expect(rm.getHostState(room.code).phase).toBe("scoreboard");

    // Advance to Q2 -> enters reading phase; test safety cap auto-advances if host never sends reading_done
    rm.nextStep(room.code);
    expect(rm.getHostState(room.code).phase).toBe("reading");
    vi.advanceTimersByTime(5000);
    expect(rm.getHostState(room.code).phase).toBe("question");
    expect(updates.length).toBeGreaterThanOrEqual(2);

    rm.dispose();
  });

  it("detects co-winners on podium when top players tie", () => {
    const rm = new RoomManager({
      defaultBanks: [BANK_B],
      defaultQuestionSource: "file",
      defaultTimerSeconds: 0,
      scoring: DEFAULT_SCORING_CONFIG,
    });
    const room = rm.createRoom();
    rm.setVoiceEnabled(room.code, false);
    rm.joinPlayer(room.code, "Alpha");
    rm.joinPlayer(room.code, "Beta");
    rm.startGame(room.code);

    // Neither answers -> both finish tied at 0 -> co-winners
    rm.revealQuestion(room.code);
    rm.nextStep(room.code);
    const podiumState = rm.getHostState(room.code);
    expect(podiumState.phase).toBe("podium");
    expect(podiumState.podiumCoWinners).toBe(true);
    expect(podiumState.scoreboard[0]?.rank).toBe(1);
    expect(podiumState.scoreboard[1]?.rank).toBe(1);
    rm.dispose();
  });

  it("enforces JOIN_PASSWORD for new joins while allowing playerId rejoins", () => {
    const rm = new RoomManager({
      defaultBanks: [BANK_A],
      defaultQuestionSource: "file",
      defaultTimerSeconds: 0,
      scoring: DEFAULT_SCORING_CONFIG,
      joinPassword: "test-party-secret",
    });
    const room = rm.createRoom();

    // Missing or wrong password rejected
    expect(() => rm.joinPlayer(room.code, "Buddy")).toThrow(RoomError);
    expect(() => rm.joinPlayer(room.code, "Buddy", undefined, "wrong")).toThrow(
      /Incorrect party password/i,
    );

    // Correct password succeeds
    const { player } = rm.joinPlayer(room.code, "Buddy", undefined, "test-party-secret");
    expect(player.name).toBe("Buddy");

    // Rejoining by existing playerId succeeds without re-entering password
    rm.setPlayerConnected(room.code, player.id, false);
    const rejoin = rm.joinPlayer(room.code, "Buddy", player.id);
    expect(rejoin.rejoined).toBe(true);
    rm.dispose();
  });

  it("skips the upcoming question when Skip Next is pressed on the scoreboard", () => {
    const rm = new RoomManager({
      defaultBanks: [BANK_A, BANK_B],
      defaultQuestionSource: "file",
      defaultTimerSeconds: 0,
      scoring: DEFAULT_SCORING_CONFIG,
    });
    const room = rm.createRoom();
    rm.setVoiceEnabled(room.code, false);
    rm.startGame(room.code);
    rm.revealQuestion(room.code);
    rm.nextStep(room.code);
    expect(rm.getHostState(room.code).phase).toBe("scoreboard");
    expect(rm.getHostState(room.code).currentQuestionIndex).toBe(0);

    rm.skipQuestion(room.code);
    const afterSkip = rm.getHostState(room.code);
    expect(afterSkip.phase).toBe("question");
    expect(afterSkip.currentQuestionIndex).toBe(2);

    rm.dispose();
  });

  it("keeps timerDurationMs locked to the active question deadline even if timerSeconds changes mid-question", () => {
    vi.useFakeTimers();
    const rm = new RoomManager({
      defaultBanks: [BANK_A],
      defaultQuestionSource: "file",
      defaultTimerSeconds: 10,
      scoring: DEFAULT_SCORING_CONFIG,
    });
    const room = rm.createRoom();
    rm.setVoiceEnabled(room.code, false);

    // Before question starts, timerDurationMs is null
    expect(rm.getHostState(room.code).timerDurationMs).toBeNull();

    rm.startGame(room.code);
    const live = rm.getHostState(room.code);
    expect(live.phase).toBe("question");
    expect(live.timerSeconds).toBe(10);
    expect(live.timerDurationMs).toBe(10_000);

    // Changing timerSeconds mid-question updates the setting for future questions,
    // but leaves the active question's timerDurationMs intact
    rm.setTimerSeconds(room.code, 3);
    const afterChange = rm.getHostState(room.code);
    expect(afterChange.timerSeconds).toBe(3);
    expect(afterChange.timerDurationMs).toBe(10_000);

    // Once revealed, timerDurationMs clears back to null
    rm.revealQuestion(room.code);
    expect(rm.getHostState(room.code).timerDurationMs).toBeNull();

    rm.dispose();
  });

  it("exposes resolved category and spokenPrompt on PublicQuestion during reading and question phases", () => {
    const bankWithQuotes: QuestionBank = {
      id: "quotes",
      name: "Quotes",
      source: "file",
      questions: [
        {
          id: "q-bare",
          type: "choice",
          prompt: '"Pass the tinsel!"',
          choices: ["Elf A", "Reindeer B"],
          answer: "Elf A",
        },
      ],
    };
    const rm = new RoomManager({
      defaultBanks: [bankWithQuotes],
      defaultQuestionSource: "file",
      defaultTimerSeconds: 3,
      scoring: DEFAULT_SCORING_CONFIG,
    });
    const room = rm.createRoom();
    rm.startGame(room.code);

    const readingState = rm.getHostState(room.code);
    expect(readingState.phase).toBe("reading");
    expect(readingState.currentQuestion?.category).toBe("who_said");
    expect(readingState.currentQuestion?.spokenPrompt).toContain('"Pass the tinsel!"');
    expect(readingState.currentQuestion?.spokenPrompt).toMatch(/who\s+.*said/i);
    expect(readingState.currentQuestion?.spokenPrompt).not.toMatch(/^\[[^\]]+\]/);

    rm.finishReading(room.code, "q-bare");
    const questionState = rm.getHostState(room.code);
    expect(questionState.phase).toBe("question");
    expect(questionState.currentQuestion?.category).toBe("who_said");

    rm.dispose();
  });
});
