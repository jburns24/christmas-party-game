import React, { useEffect, useRef, useState } from "react";
import type { PlayerSelfState, ServerMessage } from "../../shared/types.js";
import { assertNever } from "../../shared/types.js";
import { getChoiceTheme } from "../choiceMeta.js";
import { Snowfall } from "../components/Snowfall.js";
import { VersionFooter } from "../components/VersionFooter.js";
import { ReconnectingWsClient } from "../wsClient.js";
import type { ConnectionStatus } from "../wsClient.js";

const STORAGE_PLAYER_KEY = "cpg_player_session";

interface PersistedPlayerSession {
  roomCode: string;
  playerId: string;
  playerName: string;
}

function loadSavedPlayer(): PersistedPlayerSession | null {
  try {
    const raw = localStorage.getItem(STORAGE_PLAYER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedPlayerSession>;
    if (parsed.roomCode && parsed.playerId && parsed.playerName) {
      return {
        roomCode: parsed.roomCode,
        playerId: parsed.playerId,
        playerName: parsed.playerName,
      };
    }
  } catch {
    // ignore
  }
  return null;
}

function savePlayerSession(session: PersistedPlayerSession | null): void {
  try {
    if (session) {
      localStorage.setItem(STORAGE_PLAYER_KEY, JSON.stringify(session));
    } else {
      localStorage.removeItem(STORAGE_PLAYER_KEY);
    }
  } catch {
    // ignore
  }
}

function getInitialCodeFromUrl(): string {
  const params = new URLSearchParams(window.location.search);
  return (params.get("code") ?? "").trim().toUpperCase().replace(/[^A-Z]/g, "").slice(0, 4);
}

export const PhoneView: React.FC = () => {
  const urlCode = getInitialCodeFromUrl();
  const savedOnBoot = loadSavedPlayer();

  const [roomCodeInput, setRoomCodeInput] = useState<string>(
    urlCode || savedOnBoot?.roomCode || "",
  );
  const [nameInput, setNameInput] = useState<string>(savedOnBoot?.playerName || "");
  const [connStatus, setConnStatus] = useState<ConnectionStatus>("connecting");
  const [playerState, setPlayerState] = useState<PlayerSelfState | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  const [pendingChoice, setPendingChoice] = useState<string | null>(null);
  const [displaySecondsLeft, setDisplaySecondsLeft] = useState<number | null>(null);
  const [serverVersion, setServerVersion] = useState<string | undefined>(undefined);

  const wsRef = useRef<ReconnectingWsClient | null>(null);
  const activeSessionRef = useRef<PersistedPlayerSession | null>(
    savedOnBoot && (!urlCode || urlCode === savedOnBoot.roomCode) ? savedOnBoot : null,
  );

  useEffect(() => {
    fetch("/api/config")
      .then((r) => r.json())
      .then((d: { version?: string }) => setServerVersion(d.version))
      .catch(() => undefined);
  }, []);

  // Reset optimistic pending choice when question changes or server confirms lock-in
  useEffect(() => {
    setPendingChoice(null);
  }, [playerState?.phase, playerState?.currentQuestion?.id, playerState?.lockedChoice]);

  // Countdown sync for active question
  useEffect(() => {
    if (!playerState || playerState.phase !== "question" || playerState.timerRemainingMs === null) {
      setDisplaySecondsLeft(null);
      return;
    }
    const endsAt = Date.now() + playerState.timerRemainingMs;
    const tick = () => {
      setDisplaySecondsLeft(Math.max(0, Math.ceil((endsAt - Date.now()) / 1000)));
    };
    tick();
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [
    playerState?.phase,
    playerState?.currentQuestion?.id,
    playerState?.timerRemainingMs,
  ]);

  useEffect(() => {
    const client = new ReconnectingWsClient({
      onStatusChange: (status) => setConnStatus(status),
      onOpen: () => {
        const session = activeSessionRef.current;
        if (session) {
          client.send({
            type: "player:join",
            roomCode: session.roomCode,
            name: session.playerName,
            playerId: session.playerId,
          });
        }
      },
      onMessage: (msg: ServerMessage) => {
        switch (msg.type) {
          case "pong":
            return;
          case "player:joined": {
            const session: PersistedPlayerSession = {
              roomCode: msg.roomCode,
              playerId: msg.playerId,
              playerName: msg.state.playerName,
            };
            activeSessionRef.current = session;
            savePlayerSession(session);
            setPlayerState(msg.state);
            setPendingChoice(null);
            setErrorMsg(null);
            setJoining(false);
            return;
          }
          case "player:state":
            setPlayerState(msg.state);
            setErrorMsg(null);
            return;
          case "room:closed":
            activeSessionRef.current = null;
            savePlayerSession(null);
            setPlayerState(null);
            setErrorMsg(msg.reason);
            return;
          case "error":
            setJoining(false);
            if (msg.code === "ALREADY_LOCKED_IN") {
              return;
            }
            if (msg.code === "ROOM_NOT_FOUND") {
              activeSessionRef.current = null;
              savePlayerSession(null);
              setPlayerState(null);
            }
            setPendingChoice(null);
            setErrorMsg(msg.message);
            return;
          case "host:room_created":
          case "host:state":
          case "host:questions_updated":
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
  }, []);

  const handleJoinSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanCode = roomCodeInput.trim().toUpperCase();
    const cleanName = nameInput.trim();
    if (cleanCode.length !== 4) {
      setErrorMsg("Enter the 4-letter room code shown on the TV.");
      return;
    }
    if (cleanName.length === 0) {
      setErrorMsg("Enter your name to join.");
      return;
    }

    setErrorMsg(null);
    setJoining(true);

    const saved = loadSavedPlayer();
    const reuseId =
      saved && saved.roomCode === cleanCode && saved.playerName.toLowerCase() === cleanName.toLowerCase()
        ? saved.playerId
        : undefined;

    const sent = wsRef.current?.send({
      type: "player:join",
      roomCode: cleanCode,
      name: cleanName,
      playerId: reuseId,
    });
    if (!sent) {
      setJoining(false);
      setErrorMsg("Still connecting to the server — try again in a second.");
    }
  };

  const handleLockIn = (choice: string) => {
    if (!playerState || playerState.lockedChoice !== null || pendingChoice !== null) return;
    setPendingChoice(choice);
    const sent = wsRef.current?.send({ type: "player:lock_in", choice });
    if (!sent) {
      setPendingChoice(null);
    }
  };

  const handleLeaveRoom = () => {
    wsRef.current?.send({ type: "player:leave" });
    activeSessionRef.current = null;
    savePlayerSession(null);
    setPlayerState(null);
    setPendingChoice(null);
    setErrorMsg(null);
  };

  // Join screen
  if (!playerState) {
    return (
      <div className="page-shell phone-shell">
        <Snowfall />
        <main className="phone-container">
          <div className="phone-hero">
            <div className="festive-badge">Holiday Party 2026</div>
            <h1>Christmas Trivia</h1>
            <p className="muted">Enter the 4-letter room code from the big screen.</p>
          </div>

          <form onSubmit={handleJoinSubmit} className="card phone-join-card">
            <div className="field-row">
              <label className="field-label" htmlFor="room-code-input">
                Room Code
              </label>
              <input
                id="room-code-input"
                type="text"
                inputMode="text"
                autoCapitalize="characters"
                autoComplete="off"
                maxLength={4}
                className="text-input code-input"
                value={roomCodeInput}
                onChange={(e) =>
                  setRoomCodeInput(e.target.value.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 4))
                }
                placeholder="ABCD"
                required
              />
            </div>

            <div className="field-row">
              <label className="field-label" htmlFor="player-name-input">
                Your Name
              </label>
              <input
                id="player-name-input"
                type="text"
                autoComplete="name"
                maxLength={28}
                className="text-input text-input-lg"
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
                placeholder="e.g. Buddy"
                required
              />
            </div>

            {errorMsg && <div className="alert alert-error">{errorMsg}</div>}

            <button
              type="submit"
              className="btn btn-gold btn-xl btn-block"
              disabled={joining || connStatus !== "connected"}
            >
              {connStatus !== "connected"
                ? "Connecting..."
                : joining
                  ? "Joining..."
                  : "Join Party"}
            </button>
          </form>

          <a href="/host" className="subtle-link">
            Hosting the game? Open Host TV Screen
          </a>
        </main>
        <VersionFooter version={serverVersion} />
      </div>
    );
  }

  return (
    <div className="page-shell phone-shell">
      <Snowfall />

      <header className="phone-topbar">
        <div className="phone-player-meta">
          <span className="phone-name">{playerState.playerName}</span>
          <span className="phone-room-tag">Room {playerState.roomCode}</span>
        </div>
        <div className="phone-score-pill">{playerState.score.toLocaleString()} pts</div>
      </header>

      {connStatus !== "connected" && (
        <div className="phone-reconnect-banner">Reconnecting to game...</div>
      )}

      {errorMsg && <div className="alert alert-error phone-alert">{errorMsg}</div>}

      <main className="phone-container phone-game-main">
        {playerState.phase === "lobby" && (
          <div className="card phone-status-card">
            <div className="big-festive-icon">★</div>
            <h2>You're in!</h2>
            <p className="muted">
              Watch the TV screen — the host will start the trivia shortly.
            </p>
            <div className="phone-stat-pill">
              {playerState.totalPlayers} player{playerState.totalPlayers === 1 ? "" : "s"} in lobby
            </div>
            <button type="button" className="btn btn-ghost btn-sm" onClick={handleLeaveRoom}>
              Leave Room
            </button>
          </div>
        )}

        {playerState.phase === "question" && playerState.currentQuestion && (
          <div className="phone-question-wrap">
            <div className="phone-q-header">
              <span className="q-num-pill">
                Q{playerState.currentQuestion.index + 1}/{playerState.currentQuestion.total}
              </span>
              <span className={`q-type-pill type-${playerState.currentQuestion.type}`}>
                {playerState.currentQuestion.type === "vote" ? "Vote" : "Trivia"}
              </span>
              {displaySecondsLeft !== null && (
                <span className={`timer-pill timer-pill-sm ${displaySecondsLeft <= 5 ? "timer-urgent" : ""}`}>
                  {displaySecondsLeft}s
                </span>
              )}
            </div>

            <div className="phone-prompt-card">{playerState.currentQuestion.prompt}</div>

            {playerState.lockedChoice !== null && (
              <div className="phone-locked-banner">
                <strong>Locked in!</strong>{" "}
                {playerState.lockInOrder !== null && (
                  <span>You were #{playerState.lockInOrder} to answer.</span>
                )}
              </div>
            )}

            <div
              className={`phone-choices-grid choices-count-${playerState.currentQuestion.choices.length}`}
            >
              {playerState.currentQuestion.choices.map((choice, idx) => {
                const theme = getChoiceTheme(idx);
                const effectiveChoice = playerState.lockedChoice ?? pendingChoice;
                const isLocked = effectiveChoice !== null;
                const isSelected = effectiveChoice === choice;
                const isLockedOther = isLocked && effectiveChoice !== choice;

                return (
                  <button
                    key={choice}
                    type="button"
                    disabled={isLocked}
                    onClick={() => handleLockIn(choice)}
                    className={`phone-choice-btn ${theme.className} ${
                      isSelected ? "selected" : ""
                    } ${isLockedOther ? "dimmed" : ""}`}
                  >
                    <span className="choice-badge choice-badge-sm">
                      <span className="choice-symbol">{theme.symbol}</span>
                      <span>{theme.letter}</span>
                    </span>
                    <span className="phone-choice-text">{choice}</span>
                    {isSelected && <span className="locked-check">✓</span>}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {playerState.phase === "reveal" && playerState.reveal && (
          <div className="card phone-reveal-card">
            {playerState.lastResult?.isCorrect ? (
              <div className="result-banner result-win">
                <div className="result-title">
                  {playerState.lastResult.correctOrder === 1
                    ? "Fastest Correct!"
                    : "Nice Job!"}
                </div>
                <div className="result-points">+{playerState.lastResult.pointsEarned} pts</div>
              </div>
            ) : (
              <div className="result-banner result-miss">
                <div className="result-title">
                  {playerState.lastResult?.choice === null ? "Time's Up!" : "Not This Time"}
                </div>
                <div className="result-points">+0 pts</div>
              </div>
            )}

            <div className="phone-reveal-answer">
              <div className="callout-eyebrow">
                {playerState.reveal.isTieVote ? "Winning Picks (Tie)" : "Answer"}
              </div>
              <div className="phone-winning-text">
                {playerState.reveal.winningChoices.length > 0
                  ? playerState.reveal.winningChoices.join(" / ")
                  : "No votes cast"}
              </div>
            </div>

            {playerState.reveal.revealNote && (
              <div className="phone-reveal-note">{playerState.reveal.revealNote}</div>
            )}

            <div className="phone-rank-summary">
              <span>Rank #{playerState.rank} of {playerState.totalPlayers}</span>
              <span>Total: {playerState.score.toLocaleString()} pts</span>
            </div>
          </div>
        )}

        {playerState.phase === "scoreboard" && (
          <div className="card phone-status-card">
            <div className="eyebrow">Current Standing</div>
            <div className="phone-big-rank">#{playerState.rank}</div>
            <div className="phone-big-score">{playerState.score.toLocaleString()} pts</div>
            <p className="muted">
              Out of {playerState.totalPlayers} players. Next question coming up!
            </p>
          </div>
        )}

        {playerState.phase === "podium" && (
          <div className="card phone-status-card">
            <div className="big-festive-icon">★</div>
            <div className="eyebrow">Game Over — Happy Holidays!</div>
            <h2>You Finished #{playerState.rank}</h2>
            <div className="phone-big-score">{playerState.score.toLocaleString()} pts</div>

            {playerState.podium.length > 0 && (
              <div className="phone-podium-list">
                {playerState.podium.map((entry) => (
                  <div key={entry.playerId} className="phone-podium-row">
                    <span>#{entry.rank} {entry.playerName}</span>
                    <strong>{entry.score.toLocaleString()}</strong>
                  </div>
                ))}
              </div>
            )}
            <p className="muted">Stay here if the host starts a replay!</p>
          </div>
        )}
      </main>

      <VersionFooter version={serverVersion} />
    </div>
  );
};
