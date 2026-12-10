import crypto from "node:crypto";
import type { WebSocket, WebSocketServer } from "ws";
import { assertNever } from "../shared/types.js";
import type { ClientMessage, ServerMessage } from "../shared/types.js";
import { parseAndValidateQuestions } from "../shared/validation.js";
import { RoomError, RoomManager } from "./roomManager.js";

export class HostAuthService {
  private readonly password: string;
  private readonly validTokens = new Set<string>();

  constructor(password: string) {
    this.password = password;
  }

  isAuthRequired(): boolean {
    return this.password.length > 0;
  }

  login(candidatePassword: string): string | null {
    if (!this.isAuthRequired()) {
      const token = crypto.randomBytes(24).toString("hex");
      this.validTokens.add(token);
      return token;
    }
    const expected = Buffer.from(this.password);
    const actual = Buffer.from(candidatePassword);
    if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
      return null;
    }
    const token = crypto.randomBytes(24).toString("hex");
    this.validTokens.add(token);
    return token;
  }

  isAuthorized(token?: string): boolean {
    if (!this.isAuthRequired()) return true;
    if (!token) return false;
    return this.validTokens.has(token);
  }
}

interface SocketSession {
  ws: WebSocket;
  role: "unassigned" | "host" | "player";
  roomCode: string | null;
  playerId: string | null;
  hostToken: string | null;
  isAlive: boolean;
}

export class WsHub {
  private readonly sessions = new Map<WebSocket, SocketSession>();
  private readonly roomManager: RoomManager;
  private readonly hostAuth: HostAuthService;
  private heartbeatInterval: ReturnType<typeof setInterval> | null = null;
  private pruneInterval: ReturnType<typeof setInterval> | null = null;

  constructor(roomManager: RoomManager, hostAuth: HostAuthService) {
    this.roomManager = roomManager;
    this.hostAuth = hostAuth;
  }

  attach(wss: WebSocketServer): void {
    wss.on("connection", (ws: WebSocket) => {
      const session: SocketSession = {
        ws,
        role: "unassigned",
        roomCode: null,
        playerId: null,
        hostToken: null,
        isAlive: true,
      };
      this.sessions.set(ws, session);

      ws.on("pong", () => {
        session.isAlive = true;
      });

      ws.on("message", (raw) => {
        session.isAlive = true;
        this.handleRawMessage(session, raw.toString("utf-8"));
      });

      ws.on("close", () => {
        this.handleDisconnect(session);
      });

      ws.on("error", () => {
        this.handleDisconnect(session);
      });
    });

    // Server-side WS ping every 25s keeps connections alive behind Cloudflare Tunnel (~100s idle drop)
    // and detects dead sockets cleanly.
    this.heartbeatInterval = setInterval(() => {
      for (const [ws, session] of this.sessions.entries()) {
        if (!session.isAlive) {
          ws.terminate();
          this.handleDisconnect(session);
          continue;
        }
        session.isAlive = false;
        if (ws.readyState === ws.OPEN) {
          ws.ping();
        }
      }
    }, 25_000);
    this.heartbeatInterval.unref();

    // Periodically prune rooms idle > 6 hours
    this.pruneInterval = setInterval(() => {
      this.roomManager.pruneIdleRooms();
    }, 15 * 60_000);
    this.pruneInterval.unref();
  }

  broadcastRoomState(roomCode: string): void {
    const room = this.roomManager.getRoom(roomCode);
    if (!room) return;

    const hostState = this.roomManager.getHostState(roomCode);
    const hostMsg: ServerMessage = { type: "host:state", state: hostState };

    for (const session of this.sessions.values()) {
      if (session.roomCode !== roomCode) continue;
      if (session.ws.readyState !== session.ws.OPEN) continue;

      if (session.role === "host") {
        this.send(session.ws, hostMsg);
      } else if (session.role === "player" && session.playerId) {
        try {
          const playerState = this.roomManager.getPlayerState(roomCode, session.playerId);
          this.send(session.ws, { type: "player:state", state: playerState });
        } catch {
          // Player no longer in room
        }
      }
    }
  }

  dispose(): void {
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = null;
    }
    if (this.pruneInterval) {
      clearInterval(this.pruneInterval);
      this.pruneInterval = null;
    }
    this.sessions.clear();
  }

  private handleDisconnect(session: SocketSession): void {
    if (!this.sessions.has(session.ws)) return;
    this.sessions.delete(session.ws);

    if (session.role === "player" && session.roomCode && session.playerId) {
      // Only mark disconnected if no other active socket holds this playerId in this room
      const stillConnected = [...this.sessions.values()].some(
        (s) =>
          s.role === "player" &&
          s.roomCode === session.roomCode &&
          s.playerId === session.playerId &&
          s.ws.readyState === s.ws.OPEN,
      );
      if (!stillConnected) {
        const changed = this.roomManager.setPlayerConnected(
          session.roomCode,
          session.playerId,
          false,
        );
        if (changed) {
          this.broadcastRoomState(session.roomCode);
        }
      }
    }
  }

  private handleRawMessage(session: SocketSession, raw: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.sendError(session.ws, "INVALID_JSON", "Malformed JSON message.");
      return;
    }

    if (
      parsed === null ||
      typeof parsed !== "object" ||
      typeof (parsed as Record<string, unknown>)["type"] !== "string"
    ) {
      this.sendError(session.ws, "INVALID_MESSAGE", "Message must be a JSON object with a type field.");
      return;
    }

    const msg = parsed as ClientMessage;

    try {
      switch (msg.type) {
        case "ping": {
          this.send(session.ws, { type: "pong", ts: typeof msg.ts === "number" ? msg.ts : Date.now() });
          return;
        }

        case "host:create_room": {
          if (!this.hostAuth.isAuthorized(msg.authToken)) {
            this.sendError(session.ws, "HOST_AUTH_REQUIRED", "Host login is required.");
            return;
          }
          const room = this.roomManager.createRoom();
          session.role = "host";
          session.roomCode = room.code;
          session.hostToken = room.hostToken;
          session.playerId = null;
          this.send(session.ws, {
            type: "host:room_created",
            roomCode: room.code,
            hostToken: room.hostToken,
            state: this.roomManager.getHostState(room.code),
          });
          return;
        }

        case "host:reconnect": {
          if (!this.hostAuth.isAuthorized(msg.authToken)) {
            this.sendError(session.ws, "HOST_AUTH_REQUIRED", "Host login is required.");
            return;
          }
          const room = this.roomManager.verifyHost(msg.roomCode, msg.hostToken);
          session.role = "host";
          session.roomCode = room.code;
          session.hostToken = room.hostToken;
          session.playerId = null;
          this.send(session.ws, {
            type: "host:state",
            state: this.roomManager.getHostState(room.code),
          });
          return;
        }

        case "host:start_game": {
          const roomCode = this.requireHostRoom(session);
          this.roomManager.startGame(roomCode);
          this.broadcastRoomState(roomCode);
          return;
        }

        case "host:reading_done": {
          const roomCode = this.requireHostRoom(session);
          this.roomManager.finishReading(roomCode, msg.questionId);
          this.broadcastRoomState(roomCode);
          return;
        }

        case "host:reveal": {
          const roomCode = this.requireHostRoom(session);
          this.roomManager.revealQuestion(roomCode);
          this.broadcastRoomState(roomCode);
          return;
        }

        case "host:next": {
          const roomCode = this.requireHostRoom(session);
          this.roomManager.nextStep(roomCode);
          this.broadcastRoomState(roomCode);
          return;
        }

        case "host:skip": {
          const roomCode = this.requireHostRoom(session);
          this.roomManager.skipQuestion(roomCode);
          this.broadcastRoomState(roomCode);
          return;
        }

        case "host:replay": {
          const roomCode = this.requireHostRoom(session);
          this.roomManager.replaySamePlayers(roomCode);
          this.broadcastRoomState(roomCode);
          return;
        }

        case "host:set_timer": {
          const roomCode = this.requireHostRoom(session);
          this.roomManager.setTimerSeconds(roomCode, msg.timerSeconds);
          this.broadcastRoomState(roomCode);
          return;
        }

        case "host:set_voice": {
          const roomCode = this.requireHostRoom(session);
          this.roomManager.setVoiceEnabled(roomCode, msg.enabled);
          this.broadcastRoomState(roomCode);
          return;
        }

        case "host:set_questions": {
          const roomCode = this.requireHostRoom(session);
          const result = parseAndValidateQuestions(msg.rawJson);
          if (!result.ok) {
            this.sendError(session.ws, "INVALID_QUESTIONS", result.errors.join("\n"));
            return;
          }
          this.roomManager.setUploadedQuestions(roomCode, result.questions, msg.bankName);
          this.send(session.ws, {
            type: "host:questions_updated",
            count: result.questions.length,
            source: "uploaded",
          });
          this.broadcastRoomState(roomCode);
          return;
        }

        case "host:set_bank_selection": {
          const roomCode = this.requireHostRoom(session);
          this.roomManager.setBankSelection(roomCode, {
            selectedBankIds: Array.isArray(msg.selectedBankIds) ? msg.selectedBankIds : [],
            questionLimit: typeof msg.questionLimit === "number" ? msg.questionLimit : 0,
          });
          this.broadcastRoomState(roomCode);
          return;
        }

        case "host:reset_questions": {
          const roomCode = this.requireHostRoom(session);
          const room = this.roomManager.resetQuestions(roomCode);
          this.send(session.ws, {
            type: "host:questions_updated",
            count: room.questions.length,
            source: room.questionSource,
          });
          this.broadcastRoomState(roomCode);
          return;
        }

        case "player:join": {
          const { room, player } = this.roomManager.joinPlayer(
            msg.roomCode,
            msg.name,
            msg.playerId,
            msg.joinPassword,
          );
          session.role = "player";
          session.roomCode = room.code;
          session.playerId = player.id;
          session.hostToken = null;

          const playerState = this.roomManager.getPlayerState(room.code, player.id);
          this.send(session.ws, {
            type: "player:joined",
            playerId: player.id,
            roomCode: room.code,
            state: playerState,
          });
          this.broadcastRoomState(room.code);
          return;
        }

        case "player:leave": {
          if (session.role === "player" && session.roomCode && session.playerId) {
            const prevRoom = session.roomCode;
            const prevPlayerId = session.playerId;
            session.role = "unassigned";
            session.roomCode = null;
            session.playerId = null;
            if (this.roomManager.leavePlayer(prevRoom, prevPlayerId)) {
              this.broadcastRoomState(prevRoom);
            }
          }
          return;
        }

        case "player:lock_in": {
          if (session.role !== "player" || !session.roomCode || !session.playerId) {
            this.sendError(session.ws, "NOT_IN_ROOM", "Join a room before answering.");
            return;
          }
          this.roomManager.lockInAnswer(session.roomCode, session.playerId, msg.choice);
          this.broadcastRoomState(session.roomCode);
          return;
        }

        default:
          return assertNever(msg);
      }
    } catch (err) {
      if (err instanceof RoomError) {
        this.sendError(session.ws, err.code, err.message);
        return;
      }
      const message = err instanceof Error ? err.message : "Unexpected server error.";
      this.sendError(session.ws, "INTERNAL_ERROR", message);
    }
  }

  private requireHostRoom(session: SocketSession): string {
    if (session.role !== "host" || !session.roomCode || !session.hostToken) {
      throw new RoomError("HOST_REQUIRED", "Only the room host can perform this action.");
    }
    this.roomManager.verifyHost(session.roomCode, session.hostToken);
    return session.roomCode;
  }

  private send(ws: WebSocket, msg: ServerMessage): void {
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }

  private sendError(ws: WebSocket, code: string, message: string): void {
    this.send(ws, { type: "error", code, message });
  }
}
