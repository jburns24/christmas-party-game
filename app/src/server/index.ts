import { serve } from "@hono/node-server";
import type { Server } from "node:http";
import { WebSocketServer } from "ws";
import { loadConfig } from "./config.js";
import { loadInitialQuestionBanks } from "./questionsLoader.js";
import { RoomManager } from "./roomManager.js";
import { resolveSampleQuestion } from "./sampleQuestion.js";
import { TtsService } from "./ttsService.js";
import { HostAuthService, WsHub } from "./wsHandler.js";
import { createHttpApp } from "./app.js";

export function startServer() {
  const config = loadConfig();
  const loaded = loadInitialQuestionBanks(config.questionsPath);
  const resolvedSample = resolveSampleQuestion(loaded.banks, config.sampleQuestionId);

  const ttsService = new TtsService({
    apiKey: config.elevenLabsApiKey,
    voiceId: config.elevenLabsVoiceId,
    modelId: config.elevenLabsModelId,
    stability: config.elevenLabsStability,
    similarityBoost: config.elevenLabsSimilarityBoost,
    style: config.elevenLabsStyle,
    deliveryTags: config.elevenLabsDeliveryTags,
    backstoryTags: config.elevenLabsBackstoryTags,
  });

  const totalQuestions = loaded.banks.reduce((sum, b) => sum + b.questions.length, 0);
  console.log(
    `[startup] Loaded ${loaded.banks.length} question bank(s) (${totalQuestions} total questions, source=${loaded.source})`,
  );
  if (resolvedSample.excludedQuestionId) {
    console.log(
      `[startup] Home sample question set to "${resolvedSample.excludedQuestionId}" (excluded from play)`,
    );
  }
  console.log(
    `[startup] Voice TTS: ${ttsService.isConfigured() ? `ElevenLabs (voice=${config.elevenLabsVoiceId}, model=${config.elevenLabsModelId})` : "browser speechSynthesis fallback (ELEVENLABS_API_KEY unset)"}`,
  );

  let wsHub: WsHub | null = null;
  const roomManager = new RoomManager({
    defaultBanks: loaded.banks,
    defaultQuestionSource: loaded.source,
    defaultTimerSeconds: config.defaultTimerSeconds,
    scoring: config.scoring,
    joinPassword: config.joinPassword,
    excludedQuestionId: resolvedSample.excludedQuestionId,
    ttsService,
    onRoomUpdated: (roomCode) => {
      wsHub?.broadcastRoomState(roomCode);
    },
  });

  const hostAuth = new HostAuthService(config.hostPassword);
  wsHub = new WsHub(roomManager, hostAuth);

  const app = createHttpApp(config, roomManager, hostAuth, resolvedSample.preview, ttsService);

  const server = serve(
    {
      fetch: app.fetch,
      port: config.port,
      hostname: "0.0.0.0",
    },
    (info) => {
      console.log(
        `[startup] Christmas Party Trivia v${config.appVersion} listening on http://0.0.0.0:${info.port}`,
      );
      console.log(
        `[startup] Host auth: ${hostAuth.isAuthRequired() ? "ENABLED" : "OPEN"} | Join password: ${config.joinPassword.length > 0 ? "ENABLED" : "OPEN"} | Default timer: ${config.defaultTimerSeconds}s`,
      );
    },
  ) as Server;

  const wss = new WebSocketServer({ noServer: true });
  wsHub.attach(wss);

  server.on("upgrade", (request, socket, head) => {
    const reqUrl = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
    if (reqUrl.pathname !== "/ws") {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit("connection", ws, request);
    });
  });

  const shutdown = (signal: string) => {
    console.log(`[shutdown] Received ${signal}, closing server...`);
    wsHub?.dispose();
    roomManager.dispose();
    wss.close();
    server.close(() => {
      process.exit(0);
    });
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));

  return { server, wss, roomManager, wsHub, config };
}

// Run when executed directly
const isMain =
  process.argv[1] &&
  (process.argv[1].endsWith("index.ts") || process.argv[1].endsWith("index.js"));
if (isMain) {
  startServer();
}
