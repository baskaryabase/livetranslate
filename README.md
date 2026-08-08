# VVLiveTranslate — MVP implementation

Code for the architecture in `VVLiveTranslate_Architecture_Plan.md`. Three pieces:

- `server/` — Node.js backend. Opens one persistent Gemini Live Translate session per target language and fans out translated audio + captions to receivers over WebSocket.
- `admin-app/` — React (Vite) page for the speaker/operator: captures mic audio, streams it to the backend, shows per-language connection status.
- `receiver-app/` — React (Vite) page for attendees: pick a language, hear translated audio, see live captions. This is what the QR code at the event should point to.

## 1. Get a Gemini API key

Create a key in Google AI Studio / your GCP project, then:

```
cd server
cp .env.example .env
# edit .env: set GEMINI_API_KEY, ADMIN_TOKEN, and TARGET_LANGUAGES
```

`TARGET_LANGUAGES` is a comma-separated list of BCP-47 codes (e.g. `es,fr,hi,zh-Hans,ar,pt-BR`). Each one opens its own Gemini session — see the architecture doc for why this matters for cost and scale. Check the "Supported languages" table at https://ai.google.dev/gemini-api/docs/live-api/live-translate before adding a code.

## 2. Run the backend

```
cd server
npm install
npm start
```

It listens on `PORT` (default 8080) and exposes:
- `GET /api/languages` — list of configured languages, used by the receiver app
- `GET /api/status` — per-language Gemini connection status + listener counts, used by the admin app
- `WS /ws/admin?token=...` — admin sends raw PCM16 16kHz audio here
- `WS /ws/receive?lang=xx` — receivers get translated PCM16 24kHz audio + JSON caption messages here

## 3. Run the admin app

```
cd admin-app
npm install
npm run dev
```

Open it, enter the same `ADMIN_TOKEN` you put in `server/.env`, click **Start Broadcasting**, allow mic access. The language list at the bottom turns green as each Gemini session connects.

If the backend isn't on `localhost:8080`, set `VITE_WS_BASE` and `VITE_API_BASE` env vars before running (e.g. in a `.env` file in `admin-app/`).

## 4. Run the receiver app

```
cd receiver-app
npm install
npm run dev
```

Attendees open this URL (QR code on a screen/table tent works well), tap their language, and get live translated audio with captions underneath. Same `VITE_WS_BASE` / `VITE_API_BASE` override applies here.

## 5. Before the real event

This is a working MVP, not yet load-tested at 400–500 concurrent listeners. Per the architecture plan, before the event:

- Deploy `server/` somewhere with enough headroom for ~500 concurrent WebSocket connections (Cloud Run works; scale instances and check they can hold that many open sockets).
- Build and host `admin-app/` and `receiver-app/` (`npm run build` in each, serve the `dist/` folder — Firebase Hosting or Cloud Run static serving both work).
- Load-test the receiver WebSocket fan-out with a script simulating hundreds of connections.
- Rehearse end-to-end with the real mic/PA setup and real venue WiFi — this is the highest-risk part, not the Gemini integration.
- Keep the caption panel on by default; it's the fallback if audio streaming has trouble for anyone.

## Known simplifications in this MVP

- Mic downsampling to 16kHz uses simple decimation (no anti-aliasing filter) — fine for speech, could be improved.
- No auth on the receiver side (anyone with the URL can listen) — add if the event needs it.
- No horizontal scaling/pub-sub across multiple backend instances yet — single-instance fan-out, add Redis pub/sub if you outgrow one instance.
- `@google/genai` and other npm packages could not be installed/build-verified in this sandbox (no registry access here) — run `npm install` locally to confirm before the event.
