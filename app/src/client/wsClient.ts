import type { ClientMessage, ServerMessage } from "../shared/types.js";

export type ConnectionStatus = "connecting" | "connected" | "reconnecting" | "disconnected";

export interface ReconnectingWsOptions {
  onOpen: () => void;
  onMessage: (msg: ServerMessage) => void;
  onStatusChange: (status: ConnectionStatus) => void;
}

const PING_INTERVAL_MS = 25_000;
const STALE_PONG_MS = 65_000;
const BASE_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 5_000;

export function buildWsUrl(): string {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${window.location.host}/ws`;
}

export class ReconnectingWsClient {
  private ws: WebSocket | null = null;
  private readonly options: ReconnectingWsOptions;
  private closedByCaller = false;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private lastPongAt = Date.now();
  private hasConnectedOnce = false;

  private readonly handleVisibilityChange = () => {
    if (document.visibilityState === "visible" && !this.closedByCaller) {
      this.ensureAlive();
    }
  };

  private readonly handleOnline = () => {
    if (!this.closedByCaller) {
      this.ensureAlive();
    }
  };

  constructor(options: ReconnectingWsOptions) {
    this.options = options;
    document.addEventListener("visibilitychange", this.handleVisibilityChange);
    window.addEventListener("online", this.handleOnline);
    this.connect();
  }

  send(msg: ClientMessage): boolean {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
      return true;
    }
    return false;
  }

  close(): void {
    this.closedByCaller = true;
    document.removeEventListener("visibilitychange", this.handleVisibilityChange);
    window.removeEventListener("online", this.handleOnline);
    this.clearTimers();
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.options.onStatusChange("disconnected");
  }

  private ensureAlive(): void {
    const stale = Date.now() - this.lastPongAt > STALE_PONG_MS;
    if (!this.ws || this.ws.readyState === WebSocket.CLOSED || this.ws.readyState === WebSocket.CLOSING) {
      this.reconnectAttempt = 0;
      this.connect();
      return;
    }
    if (this.ws.readyState === WebSocket.OPEN && stale) {
      this.ws.close();
      return;
    }
    if (this.ws.readyState === WebSocket.OPEN) {
      this.send({ type: "ping", ts: Date.now() });
    }
  }

  private connect(): void {
    if (this.closedByCaller) return;
    this.clearTimers();

    this.options.onStatusChange(this.hasConnectedOnce ? "reconnecting" : "connecting");

    const ws = new WebSocket(buildWsUrl());
    this.ws = ws;

    ws.addEventListener("open", () => {
      if (this.ws !== ws) return;
      this.hasConnectedOnce = true;
      this.reconnectAttempt = 0;
      this.lastPongAt = Date.now();
      this.options.onStatusChange("connected");
      this.startPingLoop();
      this.options.onOpen();
    });

    ws.addEventListener("message", (event) => {
      if (this.ws !== ws) return;
      this.lastPongAt = Date.now();
      try {
        const msg = JSON.parse(String(event.data)) as ServerMessage;
        if (msg.type === "pong") {
          return;
        }
        this.options.onMessage(msg);
      } catch {
        // Ignore malformed frames
      }
    });

    ws.addEventListener("close", () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.clearPingLoop();
      if (!this.closedByCaller) {
        this.scheduleReconnect();
      }
    });

    ws.addEventListener("error", () => {
      if (this.ws !== ws) return;
      ws.close();
    });
  }

  private startPingLoop(): void {
    this.clearPingLoop();
    this.pingTimer = setInterval(() => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      if (Date.now() - this.lastPongAt > STALE_PONG_MS) {
        this.ws.close();
        return;
      }
      this.send({ type: "ping", ts: Date.now() });
    }, PING_INTERVAL_MS);
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer !== null) return;
    this.options.onStatusChange("reconnecting");
    const exp = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * Math.pow(2, this.reconnectAttempt));
    const jitter = Math.floor(Math.random() * 300);
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, exp + jitter);
  }

  private clearPingLoop(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private clearTimers(): void {
    this.clearPingLoop();
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
}
