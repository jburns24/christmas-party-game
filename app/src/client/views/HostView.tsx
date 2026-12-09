import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { HostRoomState, ServerMessage } from "../../shared/types.js";
import { assertNever } from "../../shared/types.js";
import { getChoiceTheme } from "../choiceMeta.js";
import { HostQuestionEditor } from "../components/HostQuestionEditor.js";
import { Snowfall } from "../components/Snowfall.js";
import { VersionFooter } from "../components/VersionFooter.js";
import { ReconnectingWsClient } from "../wsClient.js";
import type { ConnectionStatus } from "../wsClient.js";

const STORAGE_AUTH_KEY = "cpg_host_auth_token";
const STORAGE_ROOM_KEY = "cpg_host_room";

interface PersistedHostRoom {
  roomCode: string;
  hostToken: string;
}

interface AppPublicConfig {
  hostAuthRequired: boolean;
  version: string;
  defaultTimerSeconds: number;
  scoring: { maxPoints: number; stepPoints: number; minPoints: number };
}

function loadPersistedRoom(): PersistedHostRoom | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_ROOM_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedHostRoom>;
    if (parsed.roomCode && parsed.hostToken) {
      return { roomCode: parsed.roomCode, hostToken: parsed.hostToken };
    }
  } catch {
    // ignore
  }
  return null;
}

function savePersistedRoom(room: PersistedHostRoom | null): void {
  try {
    if (room) {
      sessionStorage.setItem(STORAGE_ROOM_KEY, JSON.stringify(room));
    } else {
      sessionStorage.removeItem(STORAGE_ROOM_KEY);
    }
  } catch {
    // ignore
  }
}

export const HostView: React.FC = () => {
  const [config, setConfig] = useState<AppPublicConfig | null>(null);
  const [authToken, setAuthToken] = useState<string>(() => sessionStorage.getItem(STORAGE_AUTH_KEY) ?? "");
  const [passwordInput, setPasswordInput] = useState("");
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loginBusy, setLoginBusy] = useState(false);

  const [connStatus, setConnStatus] = useState<ConnectionStatus>("connecting");
  const [roomState, setRoomState] = useState<HostRoomState | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [showEditor, setShowEditor] = useState(false);
  const [displaySecondsLeft, setDisplaySecondsLeft] = useState<number | null>(null);
  const [customLimitInput, setCustomLimitInput] = useState<string>("");

  const wsRef = useRef<ReconnectingWsClient | null>(null);
  const authTokenRef = useRef<string>(authToken);
  authTokenRef.current = authToken;

  useEffect(() => {
    fetch("/api/config")
      .then((r) => r.json())
      .then((data: AppPublicConfig) => setConfig(data))
      .catch(() => {
        setConfig({
          hostAuthRequired: false,
          version: "dev",
          defaultTimerSeconds: 20,
          scoring: { maxPoints: 1000, stepPoints: 50, minPoints: 200 },
        });
      });
  }, []);

  const isUnlocked = config !== null && (!config.hostAuthRequired || authToken.length > 0);

  // Smooth local countdown synced from server timerRemainingMs
  useEffect(() => {
    if (!roomState || roomState.phase !== "question" || roomState.timerRemainingMs === null) {
      setDisplaySecondsLeft(null);
      return;
    }
    const endsAt = Date.now() + roomState.timerRemainingMs;
    const tick = () => {
      const rem = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
      setDisplaySecondsLeft(rem);
    };
    tick();
    const id = setInterval(tick, 200);
    return () => clearInterval(id);
  }, [roomState?.phase, roomState?.currentQuestionIndex, roomState?.timerRemainingMs]);

  useEffect(() => {
    if (!isUnlocked) return;

    const client = new ReconnectingWsClient({
      onStatusChange: (status) => setConnStatus(status),
      onOpen: () => {
        setErrorBanner(null);
        const saved = loadPersistedRoom();
        if (saved) {
          client.send({
            type: "host:reconnect",
            roomCode: saved.roomCode,
            hostToken: saved.hostToken,
            authToken: authTokenRef.current || undefined,
          });
        } else {
          client.send({
            type: "host:create_room",
            authToken: authTokenRef.current || undefined,
          });
        }
      },
      onMessage: (msg: ServerMessage) => {
        switch (msg.type) {
          case "pong":
            return;
          case "host:room_created":
            savePersistedRoom({ roomCode: msg.roomCode, hostToken: msg.hostToken });
            setRoomState(msg.state);
            setErrorBanner(null);
            return;
          case "host:state":
            setRoomState(msg.state);
            setErrorBanner(null);
            return;
          case "host:questions_updated":
            setErrorBanner(null);
            return;
          case "error":
            if (msg.code === "HOST_AUTH_REQUIRED") {
              sessionStorage.removeItem(STORAGE_AUTH_KEY);
              setAuthToken("");
              return;
            }
            if (msg.code === "ROOM_NOT_FOUND" || msg.code === "HOST_UNAUTHORIZED") {
              // Stale saved room (e.g. server restarted) -> create a fresh room automatically
              savePersistedRoom(null);
              client.send({
                type: "host:create_room",
                authToken: authTokenRef.current || undefined,
              });
              return;
            }
            setErrorBanner(msg.message);
            return;
          case "player:joined":
          case "player:state":
          case "room:closed":
            return;
          default:
            return assertNever(msg);
        }
      },
    });

    wsRef.current = client;
    return () => {
      client.close();
      wsRef.current = null;
    };
  }, [isUnlocked]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginBusy(true);
    setLoginError(null);
    try {
      const res = await fetch("/api/host/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: passwordInput }),
      });
      const data = (await res.json()) as { token?: string; error?: string };
      if (!res.ok || !data.token) {
        setLoginError(data.error ?? "Incorrect password.");
        return;
      }
      sessionStorage.setItem(STORAGE_AUTH_KEY, data.token);
      setAuthToken(data.token);
      setPasswordInput("");
    } catch {
      setLoginError("Could not reach server.");
    } finally {
      setLoginBusy(false);
    }
  };

  const joinUrl = useMemo(() => {
    if (!roomState) return "";
    return `${window.location.origin}/?code=${roomState.roomCode}`;
  }, [roomState?.roomCode]);

  const handleCopyJoinLink = useCallback(async () => {
    if (!joinUrl) return;
    try {
      await navigator.clipboard.writeText(joinUrl);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2200);
    } catch {
      // Fallback for non-HTTPS clipboard restrictions
      const ta = document.createElement("textarea");
      ta.value = joinUrl;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2200);
    }
  }, [joinUrl]);

  const handleNewRoom = () => {
    savePersistedRoom(null);
    wsRef.current?.send({
      type: "host:create_room",
      authToken: authTokenRef.current || undefined,
    });
  };

  const handleToggleBank = (bankId: string) => {
    if (!roomState) return;
    const current = roomState.bankSelection.selectedBankIds;
    const exists = current.includes(bankId);
    let nextIds: string[];
    if (exists) {
      if (current.length <= 1) return; // keep at least one bank selected
      nextIds = current.filter((id) => id !== bankId);
    } else {
      nextIds = [...current, bankId];
    }
    wsRef.current?.send({
      type: "host:set_bank_selection",
      selectedBankIds: nextIds,
      shuffle: roomState.bankSelection.shuffle,
      questionLimit: roomState.bankSelection.questionLimit,
    });
  };

  const handleToggleShuffle = () => {
    if (!roomState) return;
    wsRef.current?.send({
      type: "host:set_bank_selection",
      selectedBankIds: roomState.bankSelection.selectedBankIds,
      shuffle: !roomState.bankSelection.shuffle,
      questionLimit: roomState.bankSelection.questionLimit,
    });
  };

  const handleSetQuestionLimit = (limit: number) => {
    if (!roomState) return;
    setCustomLimitInput(limit > 0 ? String(limit) : "");
    wsRef.current?.send({
      type: "host:set_bank_selection",
      selectedBankIds: roomState.bankSelection.selectedBankIds,
      shuffle: roomState.bankSelection.shuffle,
      questionLimit: limit,
    });
  };

  if (!config) {
    return (
      <div className="page-shell host-shell">
        <Snowfall />
        <main className="center-card">
          <h1>Holiday Party Trivia</h1>
          <p className="muted">Connecting to North Pole HQ...</p>
        </main>
      </div>
    );
  }

  if (!isUnlocked) {
    return (
      <div className="page-shell host-shell">
        <Snowfall />
        <main className="center-card auth-card">
          <div className="festive-badge">Host Control Room</div>
          <h1>Holiday Party Trivia</h1>
          <p className="muted">Enter the host password to open the TV screen and manage questions.</p>
          <form onSubmit={handleLogin} className="stack-form">
            <input
              type="password"
              className="text-input text-input-lg"
              value={passwordInput}
              onChange={(e) => setPasswordInput(e.target.value)}
              placeholder="Host password"
              autoFocus
              required
            />
            {loginError && <div className="alert alert-error">{loginError}</div>}
            <button type="submit" className="btn btn-gold btn-lg" disabled={loginBusy}>
              {loginBusy ? "Checking..." : "Open Host Screen"}
            </button>
          </form>
          <a href="/" className="subtle-link">
            Looking to join as a player? Go to Player Screen
          </a>
        </main>
        <VersionFooter version={config.version} />
      </div>
    );
  }

  if (!roomState) {
    return (
      <div className="page-shell host-shell">
        <Snowfall />
        <main className="center-card">
          <h1>Setting Up Your Party Room...</h1>
          <p className="muted">Status: {connStatus}</p>
        </main>
        <VersionFooter version={config.version} />
      </div>
    );
  }

  const lockPct =
    roomState.activePlayerCount > 0
      ? Math.min(100, Math.round((roomState.lockedInCount / roomState.activePlayerCount) * 100))
      : 0;

  return (
    <div className="page-shell host-shell">
      <Snowfall />

      <header className="host-topbar">
        <div className="host-brand">
          <span className="brand-star">★</span>
          <span className="brand-title">Holiday Party Trivia</span>
          <span className="room-pill">
            ROOM <strong>{roomState.roomCode}</strong>
          </span>
        </div>

        <div className="host-topbar-actions">
          <span className={`conn-dot conn-${connStatus}`} title={`Connection: ${connStatus}`}>
            {connStatus === "connected" ? "Live" : "Reconnecting..."}
          </span>
          <button type="button" className="btn btn-secondary btn-sm" onClick={handleCopyJoinLink}>
            {copiedLink ? "Copied Link!" : "Copy Join Link"}
          </button>
          {roomState.phase !== "lobby" && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => wsRef.current?.send({ type: "host:replay" })}
            >
              Same Players
            </button>
          )}
          <button type="button" className="btn btn-ghost btn-sm" onClick={handleNewRoom}>
            New Room
          </button>
        </div>
      </header>

      {errorBanner && (
        <div className="host-toast-error" role="alert">
          <span>{errorBanner}</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setErrorBanner(null)}>
            Dismiss
          </button>
        </div>
      )}

      <main className="host-main">
        {roomState.phase === "lobby" && (
          <section className="lobby-grid">
            <div className="card join-hero-card">
              <div className="eyebrow">Join on your phone</div>
              <div className="big-room-code">{roomState.roomCode}</div>
              <div className="qr-frame">
                <img
                  src={`/api/qr?url=${encodeURIComponent(joinUrl)}`}
                  alt={`QR code to join room ${roomState.roomCode}`}
                  className="qr-img"
                />
              </div>
              <div className="join-url-box">{joinUrl}</div>
              <button type="button" className="btn btn-secondary" onClick={handleCopyJoinLink}>
                {copiedLink ? "Join Link Copied!" : "Copy Join Link"}
              </button>
            </div>

            <div className="lobby-right">
              <div className="card players-card">
                <div className="card-header-row">
                  <h2>
                    Players Joined <span className="count-pill">{roomState.players.length}</span>
                  </h2>
                  <span className="muted">Waiting for players to scan or enter code</span>
                </div>

                {roomState.players.length === 0 ? (
                  <div className="empty-players">
                    No players yet — scan the QR code or open the link on a phone!
                  </div>
                ) : (
                  <div className="player-chips">
                    {roomState.players.map((p) => (
                      <div
                        key={p.id}
                        className={`player-chip ${p.connected ? "online" : "offline"}`}
                      >
                        <span className="status-dot" />
                        <span className="player-chip-name">{p.name}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="card host-setup-card">
                <div className="setup-section">
                  <div className="setup-row-header">
                    <h3>
                      Question Banks{" "}
                      <span className="count-pill">
                        Playing {roomState.questionCount} of {roomState.availableQuestionCount}
                      </span>
                    </h3>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => setShowEditor(true)}
                    >
                      Upload / Paste JSON
                    </button>
                  </div>

                  <div className="bank-pills">
                    {roomState.banks.map((bank) => {
                      const active = roomState.bankSelection.selectedBankIds.includes(bank.id);
                      return (
                        <button
                          key={bank.id}
                          type="button"
                          className={`bank-pill ${active ? "active" : ""}`}
                          onClick={() => handleToggleBank(bank.id)}
                        >
                          <span className="bank-check">{active ? "✓" : "+"}</span>
                          <span>{bank.name}</span>
                          <span className="bank-count">{bank.questionCount}</span>
                        </button>
                      );
                    })}
                  </div>

                  <div className="deck-options-row">
                    <button
                      type="button"
                      className={`chip-toggle ${roomState.bankSelection.shuffle ? "active" : ""}`}
                      onClick={handleToggleShuffle}
                    >
                      {roomState.bankSelection.shuffle ? "Shuffle: ON" : "Shuffle: OFF"}
                    </button>

                    <div className="limit-controls">
                      <span className="control-label">Questions:</span>
                      {[0, 10, 15, 20].map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          className={`chip-toggle ${roomState.bankSelection.questionLimit === preset ? "active" : ""}`}
                          onClick={() => handleSetQuestionLimit(preset)}
                        >
                          {preset === 0 ? "All" : preset}
                        </button>
                      ))}
                      <input
                        type="number"
                        min={1}
                        max={200}
                        className="limit-input"
                        placeholder="#"
                        aria-label="Custom question limit"
                        value={customLimitInput}
                        onChange={(e) => {
                          setCustomLimitInput(e.target.value);
                          const n = Number.parseInt(e.target.value, 10);
                          if (Number.isInteger(n) && n > 0) {
                            wsRef.current?.send({
                              type: "host:set_bank_selection",
                              selectedBankIds: roomState.bankSelection.selectedBankIds,
                              shuffle: roomState.bankSelection.shuffle,
                              questionLimit: n,
                            });
                          } else if (e.target.value === "") {
                            wsRef.current?.send({
                              type: "host:set_bank_selection",
                              selectedBankIds: roomState.bankSelection.selectedBankIds,
                              shuffle: roomState.bankSelection.shuffle,
                              questionLimit: 0,
                            });
                          }
                        }}
                      />
                    </div>
                  </div>
                </div>

                <div className="setup-section timer-row">
                  <div className="limit-controls">
                    <span className="control-label">Countdown Timer:</span>
                    {[0, 15, 20, 30, 45].map((sec) => (
                      <button
                        key={sec}
                        type="button"
                        className={`chip-toggle ${roomState.timerSeconds === sec ? "active" : ""}`}
                        onClick={() =>
                          wsRef.current?.send({ type: "host:set_timer", timerSeconds: sec })
                        }
                      >
                        {sec === 0 ? "Off" : `${sec}s`}
                      </button>
                    ))}
                  </div>

                  <button
                    type="button"
                    className="btn btn-gold btn-xl"
                    disabled={roomState.questionCount === 0}
                    onClick={() => wsRef.current?.send({ type: "host:start_game" })}
                  >
                    Start Game ({roomState.questionCount} Qs)
                  </button>
                </div>
              </div>
            </div>
          </section>
        )}

        {roomState.phase === "question" && roomState.currentQuestion && (
          <section className="question-stage">
            <div className="question-meta-bar">
              <div className="question-badges">
                <span className="q-num-pill">
                  Question {roomState.currentQuestion.index + 1} of {roomState.currentQuestion.total}
                </span>
                <span className={`q-type-pill type-${roomState.currentQuestion.type}`}>
                  {roomState.currentQuestion.type === "vote" ? "Most Likely To (Vote)" : "Trivia"}
                </span>
              </div>

              <div className="lockin-bar-wrap">
                <div className="lockin-bar-labels">
                  <span>
                    <strong>{roomState.lockedInCount}</strong> of{" "}
                    <strong>{roomState.activePlayerCount}</strong> locked in
                  </span>
                  <span>{lockPct}%</span>
                </div>
                <div className="lockin-progress-track">
                  <div className="lockin-progress-fill" style={{ width: `${lockPct}%` }} />
                </div>
              </div>

              {displaySecondsLeft !== null && (
                <div className={`timer-pill ${displaySecondsLeft <= 5 ? "timer-urgent" : ""}`}>
                  {displaySecondsLeft}s
                </div>
              )}
            </div>

            <div className="prompt-card">
              <h1 className="prompt-text">{roomState.currentQuestion.prompt}</h1>
            </div>

            <div
              className={`choices-grid choices-count-${roomState.currentQuestion.choices.length}`}
            >
              {roomState.currentQuestion.choices.map((choice, idx) => {
                const theme = getChoiceTheme(idx);
                return (
                  <div key={choice} className={`choice-tile ${theme.className}`}>
                    <span className="choice-badge">
                      <span className="choice-symbol">{theme.symbol}</span>
                      <span>{theme.letter}</span>
                    </span>
                    <span className="choice-label">{choice}</span>
                  </div>
                );
              })}
            </div>

            <div className="host-action-bar">
              <button
                type="button"
                className="btn btn-secondary btn-lg"
                onClick={() => wsRef.current?.send({ type: "host:skip" })}
              >
                Skip Question
              </button>
              <button
                type="button"
                className="btn btn-gold btn-xl"
                onClick={() => wsRef.current?.send({ type: "host:reveal" })}
              >
                Reveal Answer
              </button>
            </div>
          </section>
        )}

        {roomState.phase === "reveal" && roomState.reveal && (
          <section className="reveal-stage">
            <div className="reveal-header">
              <div className="question-badges">
                <span className="q-num-pill">
                  Question {roomState.currentQuestionIndex + 1} of {roomState.questionCount}
                </span>
                <span className={`q-type-pill type-${roomState.reveal.type}`}>
                  {roomState.reveal.type === "vote"
                    ? roomState.reveal.isTieVote
                      ? "Vote Result — Tie!"
                      : "Crowd Favorite"
                    : "Correct Answer"}
                </span>
              </div>
              <h2 className="reveal-prompt">{roomState.reveal.prompt}</h2>
            </div>

            <div className="reveal-callouts">
              {roomState.reveal.firstCorrectLockIn ? (
                <div className="callout-card callout-fastest">
                  <span className="callout-icon">★</span>
                  <div>
                    <div className="callout-eyebrow">First to Lock In (Correct!)</div>
                    <div className="callout-main">
                      {roomState.reveal.firstCorrectLockIn.playerName}{" "}
                      <span className="callout-pts">
                        +{roomState.reveal.firstCorrectLockIn.pointsEarned} pts
                      </span>
                    </div>
                  </div>
                </div>
              ) : roomState.reveal.firstOverallLockIn ? (
                <div className="callout-card callout-fastest">
                  <span className="callout-icon">★</span>
                  <div>
                    <div className="callout-eyebrow">First to Lock In</div>
                    <div className="callout-main">
                      {roomState.reveal.firstOverallLockIn.playerName} (picked{" "}
                      {roomState.reveal.firstOverallLockIn.choice})
                    </div>
                  </div>
                </div>
              ) : null}

              {roomState.reveal.revealNote && (
                <div className="callout-card callout-note">
                  <span className="callout-icon">✦</span>
                  <div>
                    <div className="callout-eyebrow">Backstory</div>
                    <div className="callout-note-text">{roomState.reveal.revealNote}</div>
                  </div>
                </div>
              )}
            </div>

            <div className="reveal-breakdown-grid">
              {roomState.reveal.breakdown.map((item, idx) => {
                const theme = getChoiceTheme(idx);
                return (
                  <div
                    key={item.choice}
                    className={`reveal-choice-card ${theme.className} ${
                      item.isWinner ? "is-winner" : "not-winner"
                    }`}
                  >
                    <div className="reveal-choice-top">
                      <span className="choice-badge choice-badge-sm">
                        <span className="choice-symbol">{theme.symbol}</span>
                        <span>{theme.letter}</span>
                      </span>
                      <span className="reveal-choice-label">{item.choice}</span>
                      {item.isWinner && <span className="winner-pill">✓ Winner</span>}
                      <span className="pick-count-pill">{item.count}</span>
                    </div>
                    <div className="reveal-pickers">
                      {item.players.length > 0 ? (
                        item.players.map((name) => (
                          <span key={name} className="picker-tag">
                            {name}
                          </span>
                        ))
                      ) : (
                        <span className="muted-tiny">No picks</span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {roomState.reveal.playerResults.some((r) => r.pointsEarned > 0) && (
              <div className="card round-points-card">
                <h3>Points Earned This Round</h3>
                <div className="round-points-list">
                  {roomState.reveal.playerResults
                    .filter((r) => r.pointsEarned > 0)
                    .map((r) => (
                      <div key={r.playerId} className="round-point-chip">
                        <span className="rp-order">#{r.correctOrder}</span>
                        <span className="rp-name">{r.playerName}</span>
                        <span className="rp-pts">+{r.pointsEarned}</span>
                      </div>
                    ))}
                </div>
              </div>
            )}

            <div className="host-action-bar">
              <button
                type="button"
                className="btn btn-gold btn-xl"
                onClick={() => wsRef.current?.send({ type: "host:next" })}
              >
                {roomState.currentQuestionIndex >= roomState.questionCount - 1
                  ? "Show Final Podium"
                  : "Show Scoreboard"}
              </button>
            </div>
          </section>
        )}

        {roomState.phase === "scoreboard" && (
          <section className="scoreboard-stage">
            <div className="stage-title-row">
              <h1>Scoreboard</h1>
              <span className="q-num-pill">
                After Question {roomState.currentQuestionIndex + 1} of {roomState.questionCount}
              </span>
            </div>

            <div className="card scoreboard-card">
              <div className="scoreboard-list">
                {roomState.scoreboard.slice(0, 12).map((entry) => (
                  <div
                    key={entry.playerId}
                    className={`scoreboard-row ${entry.rank <= 3 ? `rank-top-${entry.rank}` : ""}`}
                  >
                    <span className="sb-rank">#{entry.rank}</span>
                    <span className="sb-name">
                      {entry.playerName}
                      {!entry.connected && <span className="offline-tag">away</span>}
                    </span>
                    <span className="sb-delta">
                      {entry.lastDelta > 0 ? `+${entry.lastDelta}` : ""}
                    </span>
                    <span className="sb-score">{entry.score.toLocaleString()}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="host-action-bar">
              <button
                type="button"
                className="btn btn-secondary btn-lg"
                onClick={() => wsRef.current?.send({ type: "host:skip" })}
              >
                Skip Next
              </button>
              <button
                type="button"
                className="btn btn-gold btn-xl"
                onClick={() => wsRef.current?.send({ type: "host:next" })}
              >
                Next Question
              </button>
            </div>
          </section>
        )}

        {roomState.phase === "podium" && (
          <section className="podium-stage">
            <div className="podium-title">
              <div className="eyebrow">Happy Holidays!</div>
              <h1>Final Podium</h1>
            </div>

            <div className="podium-columns">
              {[1, 0, 2].map((idx) => {
                const entry = roomState.scoreboard[idx];
                if (!entry) return null;
                const displayRank = entry.rank;
                const pedestalStyle = Math.min(3, displayRank);
                const medalLabel =
                  displayRank === 1 ? "★ 1st" : displayRank === 2 ? "✦ 2nd" : `◆ ${displayRank}rd`;
                return (
                  <div key={entry.playerId} className={`podium-col podium-place-${pedestalStyle}`}>
                    <div className="podium-medal">{medalLabel}</div>
                    <div className="podium-player-name">{entry.playerName}</div>
                    <div className="podium-player-score">{entry.score.toLocaleString()} pts</div>
                    <div className="podium-pedestal">{displayRank}</div>
                  </div>
                );
              })}
            </div>

            {roomState.scoreboard.length > 3 && (
              <div className="card scoreboard-card">
                <h3>Full Standings</h3>
                <div className="scoreboard-list compact">
                  {roomState.scoreboard.slice(3).map((entry) => (
                    <div key={entry.playerId} className="scoreboard-row">
                      <span className="sb-rank">#{entry.rank}</span>
                      <span className="sb-name">{entry.playerName}</span>
                      <span className="sb-score">{entry.score.toLocaleString()}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="host-action-bar">
              <button
                type="button"
                className="btn btn-gold btn-xl"
                onClick={() => wsRef.current?.send({ type: "host:replay" })}
              >
                Same Players (Replay)
              </button>
              <button type="button" className="btn btn-secondary btn-lg" onClick={handleNewRoom}>
                New Room
              </button>
            </div>
          </section>
        )}
      </main>

      {showEditor && (
        <HostQuestionEditor
          onClose={() => setShowEditor(false)}
          hasUploadedBank={roomState.banks.some((b) => b.source === "uploaded")}
          onApply={(rawJson, bankName) => {
            wsRef.current?.send({ type: "host:set_questions", rawJson, bankName });
          }}
          onReset={() => {
            wsRef.current?.send({ type: "host:reset_questions" });
          }}
        />
      )}

      <VersionFooter version={config.version} />
    </div>
  );
};
