# AGENTS.md

Single-container Node/TypeScript Jackbox-style holiday trivia game (`app/`). Serves both the big-screen Host TV view (`/host`), mobile-first Phone client (`/`), REST helpers (`/healthz`, `/api/*`), and WebSocket game server (`/ws`) from one process.

## Repo map

| Path | What lives there |
|---|---|
| `app/src/shared/` | Shared TypeScript protocol (`types.ts`), question validator (`validation.ts`), and lock-in speed/vote scoring (`scoring.ts`) |
| `app/src/server/` | Hono HTTP server (`app.ts`), WS hub & host auth (`wsHandler.ts`), in-memory room state machine (`roomManager.ts`), multi-bank question loader (`questionsLoader.ts`), env config (`config.ts`) |
| `app/src/client/` | React 19 + Vite SPA: `HostView.tsx`, `PhoneView.tsx`, `HostQuestionEditor.tsx`, `wsClient.ts` (25s ping/pong + backoff reconnect), `styles.css` |
| `app/tests/` | Vitest unit tests for scoring (lock-in ordering, vote majority, ties), validation (2–6 choices), and room state machine / multi-bank loading |
| `app/scripts/load-test.ts` | 30-phone load + mid-game reconnect simulator |
| `app/questions.sample.json` | Fake Christmas sample questions (only sample data is committed) |
| `app/Dockerfile` | Multi-stage `node:22-alpine` image (`linux/arm64` target, `APP_VERSION` build arg) |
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

- **Privacy:** This repo is PUBLIC. Never commit real questions, real names, Slack quotes, or company data. `questions.json` and `*.private.json` are gitignored.
- **Stateless single replica:** All room state lives in memory (`RoomManager`). Do not add a database or assume multi-replica sticky sessions.
- **Cloudflare Tunnel WebSockets:** Keep WebSocket URLs relative to `window.location` (`wss:`/`ws:` on `/ws`) and preserve the 25s app-level `ping`/`pong` + server heartbeat so idle sockets are not dropped at ~100s.
- **Choices:** Questions support 2 to 6 choices (real decks use 6 in a 2×3 color/icon grid).
- **Branches & releases:** Default branch is `main`. PR titles must follow Conventional Commits (`pr-lint.yaml`). Squash-merging changes under `app/**` tags `app/vX.Y.Z` via `semantic-release.yaml` (requires Octo STS GitHub App installed on the repo), which triggers `build-push.yaml` on native `ubuntu-24.04-arm` (no QEMU) to publish `ghcr.io/jburns24/christmas-party-game/app:<semver>`.
