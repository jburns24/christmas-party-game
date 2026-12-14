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
  - **Multiple question banks & question-count picker**: load a single file, a directory of `.json` banks, or a comma-separated list via `QUESTIONS_PATH`, or upload/paste a JSON bank directly in the lobby. Pick which bank(s) to play and choose **Play All** or any count up to the full pool (drawn randomly without repeats).
  - **ElevenLabs Voice Reading, Category Spoken Intros & Backstory Read-Aloud**: reads each question aloud server-side as `<intro> <prompt>` (API key never reaches the browser), caches audio in memory, and prefetches the next question during the current reveal. Each question is categorized (`who_said`, `most_likely_to`, `finish_the_quote`, `who_did_it`, `lore`, `story`, or `trivia` — either explicitly in JSON or inferred automatically) and announced with a deterministic per-question grandpa-storyteller intro (plus a matching category pill & eyebrow on the TV screen). Bare-quote prompts are introduced with a "Who said it?" lead-in, and `Most likely to ...` vote prompts strip the duplicate leading phrase automatically. Includes a **Read Backstory** button next to the `reveal_note` Backstory card on the reveal screen (with loading/playing/stop/replay states, cached per backstory text so repeated clicks never re-bill, and automatically hidden when TTS isn't configured). Tuned for enthusiastic storytelling delivery (`stability=0.35`, `similarity_boost=0.75`, and `eleven_v4`/`eleven_v3`-only expressive audio tags prepended at the front and omitted on older models so tags are never spoken literally). Falls back automatically to browser `speechSynthesis` (using the same intro text without tags) or skips straight to the timer if unconfigured or unavailable, with a server-side safety cap and a host **Voice: ON / Muted** toggle plus **Skip Voice & Start Timer** button.
  - **Answer timer, countdown bar & low-health urgency**: up to 6 choices in a color-coded 2×3 grid with distinct icons. Phones stay locked while the question is read aloud; once reading finishes, a prominent server-synced countdown bar drains smoothly alongside the live `X of N locked in` progress bar and auto-reveals when time expires. Near the end of the timer, the host screen pulses a crimson low-health vignette and plays a Web Audio API beep each second (unlocked automatically on the host's first click/keypress): final **5s** for timers > 5s, final **3s** for 4–5s timers, final **2s** for the default 3s timer, and final **1s** for 1–2s timers.
  - **Pause after reveal**: reveal highlights winning choice(s), shows who picked what, displays a **First to Lock In** callout, shows optional `reveal_note` ("Backstory") card with optional **Read Backstory** voice playback, and lists all question winners in lock-in order with points earned. Waits for the host to press **Next** (no auto-advance from reveal or scoreboard).
  - **Scoreboard & Final Podium**: ranked leaderboard between questions, 1st/2nd/3rd podium with **Co-Winners** display on ties, plus `Same Players (Replay)` and `New Room`.
- **Phone Client (`/` and `/?code=XXXX`)**:
  - Mobile-first UI with large tap targets in a 2×3 color-coded grid.
  - Optional `JOIN_PASSWORD` gate on the join screen (separate from `HOST_PASSWORD`).
  - **Example Question preview** on the landing/join screen (built-in fake Christmas sample, or an optional `SAMPLE_QUESTION_ID` from the loaded pool with answer hidden and excluded from play).
  - Lock-in answers cannot be changed once tapped.
  - Auto-reconnects with exponential backoff, 25s app-level ping/pong (Cloudflare Tunnel safe), and automatic rejoin via persisted `playerId` + `roomCode` when phones wake from sleep.

## Quick Start (Local Development)

Requires Node.js 22+. Copy `.env.example` if you want to customize local settings.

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

See `.env.example` for a ready-to-copy template (never commit real secrets).

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | HTTP + WebSocket listen port. |
| `HOST_PASSWORD` | *(empty — open)* | Password required to unlock `/host` and issue host WebSocket commands. **Set this in production.** |
| `JOIN_PASSWORD` | *(empty — open)* | Optional password players must enter on the join screen along with their name and room code. Separate from `HOST_PASSWORD`. |
| `QUESTIONS_PATH` | `app/questions.sample.json` | Path to a single `.json` file, a directory containing `.json` files (e.g. `/data/questions/`), or a comma-separated list of files/directories. |
| `SAMPLE_QUESTION_ID` | *(empty — built-in fake sample)* | Optional question ID from the loaded pool to display on the home/join screen as the format preview (answer hidden, excluded from play). |
| `QUESTION_TIMER_SECONDS` | `3` | Default per-question answer window in seconds, starting after voice reading finishes (`0` disables timer; host can adjust in lobby). |
| `SCORE_MAX` | `1000` | Points awarded to the 1st correct lock-in. |
| `SCORE_STEP` | `50` | Point decrease for each subsequent correct lock-in. |
| `SCORE_MIN` | `200` | Minimum points floor for any correct answer. |
| `ELEVENLABS_API_KEY` | *(empty — browser fallback)* | Optional server-side ElevenLabs API key for voice reading. Never exposed to browsers. Falls back to `speechSynthesis` or skips straight to timer on failure/timeout. |
| `ELEVENLABS_VOICE_ID` | `JBFqnCBsd6RMkjVDRZzb` | Optional ElevenLabs voice ID (defaults to ElevenLabs "George", warm narrator voice). |
| `ELEVENLABS_MODEL_ID` | `eleven_turbo_v2_5` | Optional ElevenLabs TTS model ID (low-latency default; set `eleven_v4` or `eleven_v4_turbo` for expressive audio tags). |
| `ELEVENLABS_STABILITY` | `0.35` | ElevenLabs `voice_settings.stability` (`0`–`1`). Lower values (`0.30`–`0.50`) give more expressive, animated storytelling delivery. |
| `ELEVENLABS_SIMILARITY_BOOST` | `0.75` | ElevenLabs `voice_settings.similarity_boost` (`0`–`1`). Sent on `eleven_v4`, `eleven_v4_turbo`, and v2 models (omitted on `eleven_v3`). |
| `ELEVENLABS_STYLE` | `0` | ElevenLabs `voice_settings.style` (`0`–`1`). Only sent on v2 models when `> 0` (omitted on `eleven_v3`/`eleven_v4*`, which do not support `style`). |
| `ELEVENLABS_DELIVERY_TAGS` | `[warmly, excited]` | Expressive audio tag prefix prepended to question prompts **only** on models that support audio tags (`eleven_v3`, `eleven_v4`, `eleven_v4_turbo`). Set to `""` or `none` to disable. |
| `ELEVENLABS_BACKSTORY_TAGS` | `[delighted, warm storytelling] [soft chuckle]` | Expressive audio tag prefix prepended to reveal backstories **only** on models that support audio tags (`eleven_v3`, `eleven_v4`, `eleven_v4_turbo`). Set to `""` or `none` to disable. |
| `APP_VERSION` | `dev` | Version displayed in `/healthz` and the UI footer (baked into Docker images at release time). |

### Scoring Rules

- **Trivia (`"choice"`)**: Players who pick `answer` score by their lock-in order among correct players (measured once the answer timer starts): `max(SCORE_MIN, SCORE_MAX - (correctRank - 1) * SCORE_STEP)`. Wrong or unanswered = `0` (wrong answers do not consume a correct rank slot).
- **Most Likely To (`"vote"`)**: The choice(s) with the most votes become the winning answer(s). If there is a tie for most votes, all tied top choices win. Players who picked a winning choice score by lock-in order among winning players.
- **End-of-game ties**: If two or more players tie for 1st place at the end, the podium celebrates all tied leaders as **Co-Winners**.

## Question File Schema

Each question file must be a JSON array of objects:

```json
[
  {
    "id": "k01",
    "type": "choice",
    "prompt": "Who said 'I accidentally deployed tinsel straight to production'?",
    "choices": ["Elf A", "Reindeer B", "Snowman C", "Gingerbread D", "Mrs. Claus", "Frosty"],
    "answer": "Elf A",
    "reveal_note": "Optional fun backstory shown on reveal."
  },
  {
    "id": "n01",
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
- `category`: optional enum (`"who_said"`, `"most_likely_to"`, `"finish_the_quote"`, `"who_did_it"`, `"lore"`, `"story"`, `"trivia"`). When omitted, inferred deterministically from `type` and `prompt`.
- `intro`: optional custom spoken intro override string (replaces the default category intro for that question).

### Reviewing & Writing Categories (`npm run categorize`)

Use the built-in CLI to preview inferred categories for a private question bank (never committed to Git) and optionally write them into the file so you can review or override any entry:

```bash
cd app
# Print inferred/explicit categories and summary counts (read-only)
npm run categorize -- /path/to/questions.json

# Also preview the composed spoken intro + prompt for each question
npm run categorize -- /path/to/questions.json --show-intro

# Write inferred `category` fields into questions missing one (preserves all other fields)
npm run categorize -- /path/to/questions.json --write

# Re-infer and overwrite existing `category` fields as well
npm run categorize -- /path/to/questions.json --write --overwrite
```

## Deploying on k3s (Homelab / arm64)

- **Image:** `ghcr.io/jburns24/christmas-party-game/app:<semver>` (`linux/arm64`)
- **Replicas:** `1` (state is in-memory per process; do not scale > 1).
- **Port:** `3000` (env `PORT`)
- **Health check:** `GET /healthz`
- **Resources:** `requests: 64Mi`, `limits: 256Mi` (target 128–256Mi)
- **WebSockets:** Relative `wss://` / `ws://` on `/ws` with 25s app-level ping/pong and server heartbeat so Cloudflare Tunnel (~100s idle timeout) does not drop active players.

### Loading Private Questions on Kubernetes

Keep real questions out of Git and mount them from a Kubernetes `ConfigMap` or `Secret` at `/data/questions/`:

```yaml
env:
  - name: PORT
    value: "3000"
  - name: HOST_PASSWORD
    valueFrom:
      secretKeyRef:
        name: party-game-secrets
        key: host-password
  - name: JOIN_PASSWORD
    valueFrom:
      secretKeyRef:
        name: party-game-secrets
        key: join-password
  - name: ELEVENLABS_API_KEY
    valueFrom:
      secretKeyRef:
        name: party-game-secrets
        key: elevenlabs-api-key
        optional: true
  - name: QUESTIONS_PATH
    value: "/data/questions"
volumeMounts:
  - name: questions
    mountPath: /data/questions
    readOnly: true
volumes:
  - name: questions
    configMap:
      name: party-questions
```

## Testing & Load Testing

```bash
cd app
npm run typecheck
npm test
```

### Load Test (25–30 Simulated Phones + Mid-Game Reconnects)

Start the server (or point at a deployed URL such as `https://game.theshire.club`):

```bash
cd app
npm run load-test -- --url http://localhost:3000 --players 30
# If HOST_PASSWORD and/or JOIN_PASSWORD are set:
npm run load-test -- --url https://game.theshire.club --players 30 --password "$HOST_PASSWORD" --join-password "$JOIN_PASSWORD"
```

## Release Process

Follows the same Conventional Commits + native `ubuntu-24.04-arm` release pipeline as `jburns24/monthly-budget`:

1. Open a PR against `main` with a Conventional Commits title (`feat: ...`, `fix: ...`, etc.) — validated by `.github/workflows/pr-lint.yaml`.
2. `.github/workflows/ci.yml` runs typecheck, Vitest unit tests, production build, and a native `linux/arm64` Docker build check on `ubuntu-24.04-arm`.
3. Squash-merging into `main` triggers `.github/workflows/semantic-release.yaml` when files under `app/**` change, minting a tag `app/vX.Y.Z` via Octo STS (`.github/chainguard/push-tag.sts.yaml`).
4. Pushing `app/vX.Y.Z` triggers `.github/workflows/build-push.yaml` on `ubuntu-24.04-arm`, building natively (no QEMU) and pushing `ghcr.io/jburns24/christmas-party-game/app:<semver>` (plus `major.minor`, `major`, and `sha-<short>` tags) with `APP_VERSION` baked into `/healthz` and the UI footer.
