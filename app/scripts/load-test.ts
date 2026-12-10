import { WebSocket } from "ws";
import type { ClientMessage, HostRoomState, PlayerSelfState, ServerMessage } from "../src/shared/types.js";

interface LoadTestOptions {
  baseUrl: string;
  players: number;
  hostPassword: string;
  joinPassword: string;
  reconnectRatio: number;
}

function parseArgs(): LoadTestOptions {
  const args = process.argv.slice(2);
  let baseUrl = process.env["TARGET_URL"] ?? "http://localhost:3000";
  let players = Number.parseInt(process.env["LOAD_TEST_PLAYERS"] ?? "30", 10);
  let hostPassword = process.env["HOST_PASSWORD"] ?? "";
  let joinPassword = process.env["JOIN_PASSWORD"] ?? "";
  let reconnectRatio = 0.4;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const next = args[i + 1];
    if ((arg === "--url" || arg === "-u") && next) {
      baseUrl = next;
      i++;
    } else if ((arg === "--players" || arg === "-p") && next) {
      players = Number.parseInt(next, 10);
      i++;
    } else if ((arg === "--password" || arg === "-k") && next) {
      hostPassword = next;
      i++;
    } else if ((arg === "--join-password" || arg === "-j") && next) {
      joinPassword = next;
      i++;
    } else if (arg === "--reconnect-ratio" && next) {
      reconnectRatio = Number.parseFloat(next);
      i++;
    }
  }

  return {
    baseUrl: baseUrl.replace(/\/+$/, ""),
    players: Number.isFinite(players) && players > 0 ? players : 30,
    hostPassword,
    joinPassword,
    reconnectRatio,
  };
}

function toWsUrl(httpUrl: string): string {
  const parsed = new URL(httpUrl);
  parsed.protocol = parsed.protocol === "https:" ? "wss:" : "ws:";
  parsed.pathname = "/ws";
  parsed.search = "";
  return parsed.toString();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function openWs(wsUrl: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    ws.once("open", () => resolve(ws));
    ws.once("error", (err) => reject(err));
  });
}

function sendMsg(ws: WebSocket, msg: ClientMessage): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

interface SimPlayer {
  index: number;
  name: string;
  playerId: string | null;
  ws: WebSocket;
  state: PlayerSelfState | null;
  answeredQuestions: Set<string>;
  reconnected: boolean;
}

async function runLoadTest(): Promise<void> {
  const opts = parseArgs();
  const wsUrl = toWsUrl(opts.baseUrl);
  const startedAt = Date.now();

  console.log(`[load-test] Target: ${opts.baseUrl} (${wsUrl})`);
  console.log(`[load-test] Simulating ${opts.players} phones + 1 host...`);

  // 1. Check /healthz and /api/config
  const healthRes = await fetch(`${opts.baseUrl}/healthz`);
  if (!healthRes.ok) {
    throw new Error(`/healthz returned HTTP ${healthRes.status}`);
  }
  const healthJson = (await healthRes.json()) as { status: string; version: string };
  console.log(`[load-test] /healthz OK (version=${healthJson.version})`);

  const configRes = await fetch(`${opts.baseUrl}/api/config`);
  const configJson = (await configRes.json()) as {
    hostAuthRequired: boolean;
    joinPasswordRequired: boolean;
  };

  let authToken: string | undefined;
  if (configJson.hostAuthRequired) {
    if (!opts.hostPassword) {
      throw new Error("Server requires HOST_PASSWORD. Pass --password <pw> or set HOST_PASSWORD.");
    }
    const loginRes = await fetch(`${opts.baseUrl}/api/host/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: opts.hostPassword }),
    });
    if (!loginRes.ok) {
      throw new Error(`Host login failed with HTTP ${loginRes.status}`);
    }
    const loginJson = (await loginRes.json()) as { token: string };
    authToken = loginJson.token;
  }

  if (configJson.joinPasswordRequired && !opts.joinPassword) {
    throw new Error("Server requires JOIN_PASSWORD. Pass --join-password <pw> or set JOIN_PASSWORD.");
  }

  // 2. Connect Host and create room
  const hostWs = await openWs(wsUrl);
  let hostState: HostRoomState | null = null;
  let roomCode = "";
  let hostErrors = 0;

  const waitForHostRoom = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Timed out creating room")), 10_000);
    hostWs.on("message", (raw) => {
      const msg = JSON.parse(raw.toString("utf-8")) as ServerMessage;
      if (msg.type === "host:room_created") {
        roomCode = msg.roomCode;
        hostState = msg.state;
        clearTimeout(timer);
        resolve();
      } else if (msg.type === "host:state") {
        hostState = msg.state;
      } else if (msg.type === "error") {
        hostErrors += 1;
        console.error(`[load-test] Host error: ${msg.code} — ${msg.message}`);
      }
    });
  });

  sendMsg(hostWs, { type: "host:create_room", authToken });
  await waitForHostRoom;
  console.log(`[load-test] Room created: ${roomCode} (${hostState!.questionCount} questions)`);

  // Set 5s answer window so all 30 simulated phones have plenty of time while still exercising the timer
  sendMsg(hostWs, { type: "host:set_timer", timerSeconds: 5 });
  await sleep(100);

  // 3. Connect N simulated phones
  const players: SimPlayer[] = [];
  let playerErrors = 0;
  let totalLockIns = 0;
  let totalReconnects = 0;

  const wirePlayerSocket = (p: SimPlayer, ws: WebSocket, onJoined?: () => void) => {
    p.ws = ws;
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString("utf-8")) as ServerMessage;
      if (msg.type === "player:joined") {
        p.playerId = msg.playerId;
        p.state = msg.state;
        onJoined?.();
      } else if (msg.type === "player:state") {
        p.state = msg.state;
      } else if (msg.type === "error") {
        playerErrors += 1;
        console.error(`[load-test] Player ${p.name} error: ${msg.code} — ${msg.message}`);
      }
    });
  };

  await Promise.all(
    Array.from({ length: opts.players }, async (_, idx) => {
      const ws = await openWs(wsUrl);
      const p: SimPlayer = {
        index: idx,
        name: `SimPhone_${String(idx + 1).padStart(2, "0")}`,
        playerId: null,
        ws,
        state: null,
        answeredQuestions: new Set(),
        reconnected: false,
      };
      players.push(p);

      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Join timeout for ${p.name}`)), 10_000);
        wirePlayerSocket(p, ws, () => {
          clearTimeout(timer);
          resolve();
        });
        sendMsg(ws, {
          type: "player:join",
          roomCode,
          name: p.name,
          joinPassword: opts.joinPassword || undefined,
        });
      });
    }),
  );

  console.log(`[load-test] All ${players.length} phones joined room ${roomCode}`);

  // 4. Start game and play through every question (reading -> host:reading_done -> question -> reveal -> scoreboard)
  const totalQuestions = hostState!.questionCount;
  const midpointQuestion = Math.floor(totalQuestions / 2);

  sendMsg(hostWs, { type: "host:start_game" });

  const waitUntil = async (predicate: () => boolean, label: string, timeoutMs = 15_000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (predicate()) return;
      await sleep(25);
    }
    throw new Error(`Timed out waiting for: ${label}`);
  };

  for (let qIdx = 0; qIdx < totalQuestions; qIdx++) {
    // Wait for reading phase, then signal reading_done (simulating finished TTS playback)
    await waitUntil(
      () =>
        (hostState?.phase === "reading" || hostState?.phase === "question") &&
        hostState.currentQuestionIndex === qIdx,
      `question ${qIdx + 1} reading`,
    );

    if (hostState!.phase === "reading") {
      await sleep(80);
      sendMsg(hostWs, { type: "host:reading_done", questionId: hostState!.currentQuestion?.id });
    }

    await waitUntil(
      () => hostState?.phase === "question" && hostState.currentQuestionIndex === qIdx,
      `question ${qIdx + 1} answering`,
    );

    const activeQ = hostState!.currentQuestion!;
    console.log(
      `[load-test] Q${qIdx + 1}/${totalQuestions} (${activeQ.type}, ${activeQ.choices.length} choices): ${activeQ.prompt.slice(0, 56)}...`,
    );

    // Mid-game reconnect storm: drop & rejoin ~40% of phones
    if (qIdx === midpointQuestion) {
      const toReconnect = players.slice(0, Math.max(1, Math.floor(players.length * opts.reconnectRatio)));
      console.log(`[load-test] Simulating mid-game sleep/reconnect for ${toReconnect.length} phones...`);
      await Promise.all(
        toReconnect.map(async (p) => {
          const prevScore = p.state?.score ?? 0;
          p.ws.close();
          await sleep(60 + Math.floor(Math.random() * 140));
          const freshWs = await openWs(wsUrl);
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error(`Reconnect timeout for ${p.name}`)), 10_000);
            wirePlayerSocket(p, freshWs, () => {
              clearTimeout(timer);
              if (p.state?.score !== prevScore) {
                reject(
                  new Error(
                    `Score mismatch on reconnect for ${p.name}: expected ${prevScore}, got ${p.state?.score}`,
                  ),
                );
                return;
              }
              p.reconnected = true;
              totalReconnects += 1;
              resolve();
            });
            sendMsg(freshWs, {
              type: "player:join",
              roomCode,
              name: p.name,
              playerId: p.playerId ?? undefined,
            });
          });
        }),
      );
      console.log(`[load-test] All ${totalReconnects} phones reconnected with scores restored!`);
    }

    // Every phone answers with a random delay (30ms..500ms)
    await Promise.all(
      players.map(async (p) => {
        const delayMs = 30 + Math.floor(Math.random() * 470);
        await sleep(delayMs);
        const pick = activeQ.choices[Math.floor(Math.random() * activeQ.choices.length)]!;
        sendMsg(p.ws, { type: "player:lock_in", choice: pick });
        p.answeredQuestions.add(activeQ.id);
        totalLockIns += 1;
      }),
    );

    await waitUntil(
      () => hostState?.lockedInCount === players.length,
      `all ${players.length} locked in on Q${qIdx + 1}`,
    );

    // Reveal
    sendMsg(hostWs, { type: "host:reveal" });
    await waitUntil(() => hostState?.phase === "reveal", `reveal Q${qIdx + 1}`);
    const fastest = hostState!.reveal?.firstCorrectLockIn;
    console.log(
      `[load-test]   Revealed: winner=[${hostState!.reveal?.winningChoices.join(", ")}] | fastest correct=${fastest ? `${fastest.playerName} (+${fastest.pointsEarned})` : "none"}`,
    );

    // Advance to scoreboard (or podium on last question)
    sendMsg(hostWs, { type: "host:next" });
    if (qIdx < totalQuestions - 1) {
      await waitUntil(() => hostState?.phase === "scoreboard", `scoreboard after Q${qIdx + 1}`);
      sendMsg(hostWs, { type: "host:next" });
    } else {
      await waitUntil(() => hostState?.phase === "podium", "final podium");
    }
  }

  const elapsedMs = Date.now() - startedAt;
  const top3 = hostState!.scoreboard.slice(0, 3);
  console.log("\n=== LOAD TEST SUMMARY ===");
  console.log(`Players simulated:  ${players.length}`);
  console.log(`Questions played:   ${totalQuestions}`);
  console.log(`Total lock-ins:     ${totalLockIns}`);
  console.log(`Mid-game reconnects:${totalReconnects}`);
  console.log(`Host errors:        ${hostErrors}`);
  console.log(`Player errors:      ${playerErrors}`);
  console.log(`Total duration:     ${(elapsedMs / 1000).toFixed(2)}s`);
  console.log(
    `Top 3 podium:       ${top3.map((e) => `#${e.rank} ${e.playerName} (${e.score} pts)`).join(" | ")}`,
  );

  hostWs.close();
  for (const p of players) {
    p.ws.close();
  }

  if (hostErrors > 0 || playerErrors > 0) {
    process.exit(1);
  }
}

runLoadTest().catch((err) => {
  console.error("[load-test] FAILED:", err);
  process.exit(1);
});
