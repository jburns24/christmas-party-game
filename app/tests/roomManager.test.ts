import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadInitialQuestionBanks } from "../src/server/questionsLoader.js";
import { RoomError, RoomManager } from "../src/server/roomManager.js";
import { DEFAULT_SCORING_CONFIG } from "../src/shared/scoring.js";
import type { QuestionBank } from "../src/server/questionsLoader.js";

const BANK_A: QuestionBank = {
  id: "bank-a",
  name: "Bank A",
  source: "file",
  questions: [
    {
      id: "a1",
      type: "choice",
      prompt: "Question A1",
      choices: ["Elf A", "Reindeer B", "Snowman C", "Gingerbread D", "Mrs. Claus", "Frosty"],
      answer: "Elf A",
    },
    {
      id: "a2",
      type: "vote",
      prompt: "Question A2",
      choices: ["Elf A", "Reindeer B", "Snowman C", "Gingerbread D", "Mrs. Claus", "Frosty"],
      answer: null,
    },
  ],
};

const BANK_B: QuestionBank = {
  id: "bank-b",
  name: "Bank B",
  source: "file",
  questions: [
    {
      id: "b1",
      type: "choice",
      prompt: "Question B1",
      choices: ["Red", "Green", "Gold", "Blue", "Purple", "Teal"],
      answer: "Gold",
    },
  ],
};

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
      expect(fromCsv.banks[0]?.questions[0]?.id).toBe("b1");
      expect(fromCsv.banks[1]?.questions[0]?.id).toBe("a1");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("RoomManager game flow", () => {
  it("supports bank selection, question limit, lock-in immutability, reconnect, and replay", () => {
    const rm = new RoomManager({
      defaultBanks: [BANK_A, BANK_B],
      defaultQuestionSource: "file",
      defaultTimerSeconds: 0,
      scoring: DEFAULT_SCORING_CONFIG,
    });

    const room = rm.createRoom();
    expect(room.code).toMatch(/^[A-Z]{4}$/);

    // Select both banks, limit to 2 questions
    rm.setBankSelection(room.code, {
      selectedBankIds: ["bank-a", "bank-b"],
      shuffle: false,
      questionLimit: 2,
    });

    const { player: p1 } = rm.joinPlayer(room.code, "Elf One");
    const { player: p2 } = rm.joinPlayer(room.code, "Elf Two");

    rm.startGame(room.code);
    const hostQ1 = rm.getHostState(room.code);
    expect(hostQ1.phase).toBe("question");
    expect(hostQ1.questionCount).toBe(2);
    expect(hostQ1.currentQuestion?.choices).toHaveLength(6);

    // Lock in answers
    rm.lockInAnswer(room.code, p1.id, "Elf A");
    rm.lockInAnswer(room.code, p2.id, "Reindeer B");

    // Cannot change answer after lock-in
    expect(() => rm.lockInAnswer(room.code, p1.id, "Frosty")).toThrow(RoomError);

    // Simulate p1 disconnecting and reconnecting by playerId
    rm.setPlayerConnected(room.code, p1.id, false);
    const rejoin = rm.joinPlayer(room.code, "Elf One", p1.id);
    expect(rejoin.rejoined).toBe(true);
    expect(rm.getPlayerState(room.code, p1.id).lockedChoice).toBe("Elf A");

    // Reveal -> Scoreboard -> Question 2 -> Reveal -> Podium
    rm.revealQuestion(room.code);
    expect(rm.getPlayerState(room.code, p1.id).score).toBe(1000);
    expect(rm.getPlayerState(room.code, p2.id).score).toBe(0);

    rm.nextStep(room.code);
    expect(rm.getHostState(room.code).phase).toBe("scoreboard");

    rm.nextStep(room.code);
    expect(rm.getHostState(room.code).phase).toBe("question");

    // Skip final question -> podium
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

  it("skips the upcoming question when Skip Next is pressed on the scoreboard", () => {
    const rm = new RoomManager({
      defaultBanks: [BANK_A, BANK_B],
      defaultQuestionSource: "file",
      defaultTimerSeconds: 0,
      scoring: DEFAULT_SCORING_CONFIG,
    });
    const room = rm.createRoom();
    rm.startGame(room.code);
    // Q0 -> reveal -> scoreboard
    rm.revealQuestion(room.code);
    rm.nextStep(room.code);
    expect(rm.getHostState(room.code).phase).toBe("scoreboard");
    expect(rm.getHostState(room.code).currentQuestionIndex).toBe(0);

    // Skip Next from scoreboard skips Q1 (a2) and lands directly on Q2 (b1)
    rm.skipQuestion(room.code);
    const afterSkip = rm.getHostState(room.code);
    expect(afterSkip.phase).toBe("question");
    expect(afterSkip.currentQuestionIndex).toBe(2);
    expect(afterSkip.currentQuestion?.id).toBe("b1");

    rm.dispose();
  });
});
