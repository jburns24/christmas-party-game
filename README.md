# Christmas Party Trivia

A Jackbox-style holiday party trivia game designed for ~16–30 players on phones with a shared big-screen TV host view. Built as a single stateless Node/TypeScript container (`linux/arm64`) with in-memory rooms and resilient WebSockets for k3s behind Cloudflare Tunnel + Traefik.

> **Privacy Rule:** This repository is **public**. Never commit real party questions, real employee names, Slack quotes, or company data. Only `app/questions.sample.json` (with obviously fake names like `Elf A`, `Reindeer B`) is tracked. `questions.json` and `*.private.json` are gitignored.

## Gameplay Demos

### Host TV Screen (`/host`)
*Lobby with QR code & live joins → 6-choice trivia with live lock-in bar → reveal with First-to-Lock-In callout & backstory → scoreboard → Most Likely To vote → final podium.*

![Host TV Gameplay Demo](docs/demos/host-gameplay.gif)

### Phone Client (`/?code=XXXX`)
*Join with prefilled room code → lobby wait → 2×3 mobile tap targets & instant lock-in → round feedback & points → final podium.*

![Phone Client Gameplay Demo](docs/demos/phone-gameplay.gif)

## Features

- **Host TV Screen (`/host`)**:
  - Festive Christmas theme sized for reading from across a room.
  - 4-letter room code, shareable join URL, local SVG QR code, and live player lobby.
  - Protected by `HOST_PASSWORD` so strangers on the internet cannot host or view questions.
  - **Multiple question banks**: load a single file, a directory of `.json` banks, or a comma-separated list via `QUESTIONS_PATH`, or upload/paste a JSON bank directly in the lobby.
  - **Lobby deck controls**: toggle which bank(s) to play, enable/disable shuffle, set a question limit (e.g. play 20), and configure the optional countdown timer (`Off`, `15s`, `20s`, `30s`, `45s`).
  - **Live question view**: up to 6 choices in a color-coded 2×3 grid with distinct icons, live `X of N locked in` progress bar, countdown timer, `Reveal Answer`, and `Skip Question`.
  - **Reveal & scoring**: highlights winning choice(s), shows who picked what, displays a **First to Lock In** callout, shows optional `reveal_note` backstory, and awards speed-based points by lock-in order.
  - **Scoreboard & Final Podium**: ranked leaderboard between questions, 1st/2nd/3rd podium at the end, plus `Same Players (Replay)` and `New Room`.
- **Phone Client (`/` and `/?code=XXXX`)**:
  - Mobile-first UI with large tap targets in a 2×3 color-coded grid.
  - Lock-in answers cannot be changed once tapped.
  - Auto-reconnects with exponential backoff, 25s app-level ping/pong (Cloudflare Tunnel safe), and automatic rejoin via persisted `playerId` + `roomCode` when phones wake from sleep.

## Quick Start (Local Development)

Requires Node.js 22+.

```bash
cd app
npm ci
npm run build
npm start
```

Open:
- **Host TV screen:** `http://localhost:3000/host`
- **Phone client:** `http://localhost:3000/` (or scan the QR code / click Copy Join Link)

For hot-reload development (two terminals):

```bash
# Terminal 1 — server on :3000
cd app
HOST_PASSWORD=festive npm run dev:server

# Terminal 2 — Vite client on :5173 (proxies /api, /ws, /healthz to :3000)
cd app
npm run dev:client
```

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | HTTP + WebSocket listen port |
| `HOST_PASSWORD` | *(empty — open)* | Password required to unlock `/host` and issue host WebSocket commands. **Set this in production.** |
| `QUESTIONS_PATH` | `app/questions.sample.json` | Path to a single `.json` file, a directory containing `.json` files (each file becomes a selectable bank), or a comma-separated list of files/directories. |
| `QUESTION_TIMER_SECONDS` | `20` | Default per-question countdown timer in seconds (`0` disables timer by default; host can adjust in lobby). |
| `SCORE_MAX` | `1000` | Points awarded to the 1st correct lock-in. |
| `SCORE_STEP` | `50` | Point decrease for each subsequent correct lock-in. |
| `SCORE_MIN` | `200` | Minimum points floor for any correct answer. |
| `APP_VERSION` | `dev` | Version displayed in `/healthz` and the UI footer (baked into Docker images at release time). |

### Scoring Rules

- **Trivia (`"choice"`)**: Players who pick `answer` score by their lock-in order among correct players: `max(SCORE_MIN, SCORE_MAX - (correctRank - 1) * SCORE_STEP)`. Wrong or unanswered = `0` (wrong answers do not consume a correct rank slot).
- **Most Likely To (`"vote"`)**: The choice(s) with the most votes become the winning answer(s). If there is a tie for most votes, all tied top choices win. Players who picked a winning choice score by lock-in order among winning players.

## Question File Schema

Each question file must be a JSON array of objects:

```json
[
  {
    "id": "q1",
    "type": "choice",
    "prompt": "Who said 'I accidentally deployed tinsel straight to production'?",
    "choices": ["Elf A", "Reindeer B", "Snowman C", "Gingerbread D", "Mrs. Claus", "Frosty"],
    "answer": "Elf A",
    "reveal_note": "Optional fun backstory shown on reveal."
  },
  {
    "id": "q2",
    "type": "vote",
    "prompt": "Most likely to accidentally reply-all to the whole company?",
    "choices": ["Elf A", "Reindeer B", "Snowman C", "Gingerbread D", "Sugarplum E", "Frosty"],
    "answer": null,
    "reveal_note": "Optional note shown after votes are revealed."
  }
]
```

Validation rules (enforced on startup and on host UI upload/paste):
- Must be a non-empty JSON array.
- `id`: required non-empty string, unique within the file.
- `type`: `"choice"` or `"vote"`.
- `prompt`: required non-empty string.
- `choices`: array of **2 to 6** unique non-empty strings.
- `answer`: for `"choice"`, must match one of `choices`; for `"vote"`, must be `null`.
- `reveal_note`: optional string.

## Deploying on k3s (Homelab / arm64)

- **Image:** `ghcr.io/jburns24/christmas-party-game/app:<semver>` (`linux/arm64`)
- **Replicas:** `1` (state is in-memory per process; do not scale > 1).
- **Port:** `3000` (env `PORT`)
- **Health check:** `GET /healthz`
- **Resources:** `requests: 64Mi`, `limits: 256Mi` (target 128–256Mi)
- **WebSockets:** Relative `wss://` / `ws://` on `/ws` with 25s app-level ping/pong and server heartbeat so Cloudflare Tunnel (~100s idle timeout) does not drop active players.

### Loading Private Questions on Kubernetes

Keep real questions out of Git and mount them from a Kubernetes `Secret` (single file or multiple banks in a directory):

```bash
# Multiple question banks in a directory (each *.json key becomes a bank in the lobby)
kubectl create secret generic party-questions \
  --from-file=slack-quotes.json=./slack-quotes.private.json \
  --from-file=most-likely.json=./most-likely.private.json \
  --from-file=holiday-trivia.json=./holiday-trivia.private.json \
  -n party-game
```

Mount the Secret as a directory and point `QUESTIONS_PATH` at it:

```yaml
env:
  - name: PORT
    value: "3000"
  - name: HOST_PASSWORD
    valueFrom:
      secretKeyRef:
        name: party-game-auth
        key: host-password
  - name: QUESTIONS_PATH
    value: "/etc/questions"
volumeMounts:
  - name: questions
    mountPath: /etc/questions
    readOnly: true
volumes:
  - name: questions
    secret:
      secretName: party-questions
```

You can also upload or paste a JSON bank directly in the Host lobby UI before clicking **Start Game** (stored in memory only).

## Testing & Load Testing

```bash
cd app
npm run typecheck
npm test
```

### Load Test (~30 Simulated Phones + Mid-Game Reconnects)

Start the server (or point at a deployed URL such as `https://game.theshire.club`):

```bash
cd app
npm run load-test -- --url http://localhost:3000 --players 30
# If HOST_PASSWORD is set:
npm run load-test -- --url https://game.theshire.club --players 30 --password "$HOST_PASSWORD"
```

The load test creates a room, joins 30 phones, plays through every question with randomized answer delays, drops & reconnects 40% of phones mid-game (verifying score preservation), and reports errors and total duration.

## Release Process

Follows the same Conventional Commits + native `ubuntu-24.04-arm` release pipeline as `jburns24/monthly-budget`:

1. Open a PR against `main` with a Conventional Commits title (`feat: ...`, `fix: ...`, etc.) — validated by `.github/workflows/pr-lint.yaml`.
2. `.github/workflows/ci.yml` runs typecheck, Vitest unit tests, production build, and a native `linux/arm64` Docker build check on `ubuntu-24.04-arm`.
3. Squash-merging into `main` triggers `.github/workflows/semantic-release.yaml` when files under `app/**` change, minting a tag `app/vX.Y.Z` via Octo STS (`.github/chainguard/push-tag.sts.yaml`).
4. Pushing `app/vX.Y.Z` triggers `.github/workflows/build-push.yaml` on `ubuntu-24.04-arm`, building natively (no QEMU) and pushing `ghcr.io/jburns24/christmas-party-game/app:<semver>` (plus `major.minor`, `major`, and `sha-<short>` tags) with `APP_VERSION` baked into `/healthz` and the UI footer.
