# AGENTS.md

Single-container Node/TypeScript Jackbox-style holiday trivia game (`app/`). Serves both the big-screen Host TV view (`/host`), mobile-first Phone client (`/`), REST helpers (`/healthz`, `/api/*`), and WebSocket game server (`/ws`) from one process.

## Repo map

| Path | What lives there |
|---|---|
| `app/src/shared/` | Shared TypeScript protocol (`types.ts`), question validator (`validation.ts`), and lock-in speed/vote scoring (`scoring.ts`) |
| `app/src/server/` | Hono HTTP server (`app.ts`), WS hub & host auth (`wsHandler.ts`), in-memory room state machine (`roomManager.ts`), multi-bank question loader (`questionsLoader.ts`), ElevenLabs server-side TTS + cache (`ttsService.ts`), home sample resolver (`sampleQuestion.ts`), env config (`config.ts`) |
| `app/src/client/` | React 19 + Vite SPA: `HostView.tsx`, `PhoneView.tsx`, `HostQuestionEditor.tsx`, `wsClient.ts` (25s ping/pong + backoff reconnect), `styles.css` |
| `app/tests/` | Vitest unit tests for scoring, validation, room state machine (reading phase, timer expiry, reveal pause, co-winners, join password, question-count limits), and mocked ElevenLabs TTS service |
| `app/scripts/load-test.ts` | 25–30 phone load + mid-game reconnect simulator |
| `app/questions.sample.json` | Fake Christmas sample questions (only sample data is committed) |
| `app/Dockerfile` | Multi-stage `node:22-alpine` image (`linux/arm64` target, `APP_VERSION` build arg) |
| `.env.example` | Documented environment variable template with placeholders |
| `.github/workflows/` | `ci.yml`, `pr-lint.yaml`, `semantic-release.yaml`, `build-push.yaml` |
| `.github/chainguard/push-tag.sts.yaml` | Octo STS trust policy for `app/vX.Y.Z` tag pushes |

## Core commands

```bash
cd app
npm ci                # install dependencies
npm run typecheck     # tsc --noEmit for server + client
npm test              # vitest run
npm run build         # vite build (dist/public) + tsc (dist/server)
npm start             # run built production server on PORT (default 3000)
npm run load-test -- --url http://localhost:3000 --players 30
```

## Critical conventions

- **Privacy:** This repo is PUBLIC. Never commit real questions, real names, Slack quotes, company data, or real passwords/API keys. `questions.json` and `*.private.json` are gitignored.
- **Voice reading flow:** Questions enter `"reading"` before `"question"` when voice is enabled. ElevenLabs TTS stays strictly server-side (`ELEVENLABS_API_KEY` never reaches the browser), cached per `questionId` and prefetched during `"reveal"`, with browser `speechSynthesis` fallback and a server-side reading safety cap so a disconnected host cannot hang a round.
- **Answer timer & reveal pause:** Default `QUESTION_TIMER_SECONDS` is `3` (starts after reading finishes). Timer expiry auto-reveals; `"reveal"` and `"scoreboard"` never auto-advance — host presses Next.
- **Stateless single replica:** All room state and TTS cache live in memory. Do not add a database or assume multi-replica sticky sessions.
- **Cloudflare Tunnel WebSockets:** Keep WebSocket URLs relative to `window.location` (`wss:`/`ws:` on `/ws`) and preserve the 25s app-level `ping`/`pong` + server heartbeat.
- **Branches & releases:** Default branch is `main`. PR titles must follow Conventional Commits (`pr-lint.yaml`). Squash-merging changes under `app/**` tags `app/vX.Y.Z` via `semantic-release.yaml`, which triggers `build-push.yaml` on native `ubuntu-24.04-arm` (no QEMU) to publish `ghcr.io/jburns24/christmas-party-game/app:<semver>`.
