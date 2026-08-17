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

`TARGET_LANGUAGES` is a comma-separated list of BCP-47 codes (e.g. `ta,te,kn,hi,en`). Each one opens its own Gemini session — see the architecture doc for why this matters for cost and scale. Check the "Supported languages" table at https://ai.google.dev/gemini-api/docs/live-api/live-translate before adding a code.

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

If the backend is on a different host than the page you're serving, set `VITE_WS_BASE` and `VITE_API_BASE` before running. For production custom domains, the app now defaults to the current host unless you override it.

## 4. Run the receiver app

```
cd receiver-app
npm install
npm run dev
```

Attendees open this URL (QR code on a screen/table tent works well), tap their language, and get live translated audio with captions underneath. The same `VITE_WS_BASE` / `VITE_API_BASE` override applies here when the backend is hosted on a different origin.

## 5. Before the real event

This is a working MVP, not yet load-tested at 400–500 concurrent listeners. Per the architecture plan, before the event:

- Deploy `server/` to Cloud Run with `min instances = 1` and `max instances = 1` for the current stateful design, then revisit horizontal scaling after shared state is added.
- Build and host `admin-app/` and `receiver-app/` in GCS buckets behind the shared HTTPS load balancer and Cloud CDN.
- Use the local deployment scripts in `terraform/scripts/` to publish the frontends to Cloud Storage and roll out new backend revisions to Cloud Run.
- Load-test the receiver WebSocket fan-out with a script simulating hundreds of connections.
- Rehearse end-to-end with the real mic/PA setup and real venue WiFi — this is the highest-risk part, not the Gemini integration.
- Keep the caption panel on by default; it's the fallback if audio streaming has trouble for anyone.

## Known simplifications in this MVP

- Mic downsampling to 16kHz uses simple decimation (no anti-aliasing filter) — fine for speech, could be improved.
- No auth on the receiver side (anyone with the URL can listen) — add if the event needs it.
- No horizontal scaling/pub-sub across multiple backend instances yet — keep Cloud Run single-instance for now, then add Redis or Pub/Sub style coordination before scaling out.
- `@google/genai` and other npm packages could not be installed/build-verified in this sandbox (no registry access here) — run `npm install` locally to confirm before the event.

## Deployment shortcuts

- Frontends to GCS buckets: `terraform/scripts/deploy_frontends.sh`
- Backend image build + Cloud Run deploy: `terraform/scripts/deploy_backend.sh asia-south1 your-gcp-project-id`
- Full local release: `terraform/scripts/release_all.sh asia-south1 your-gcp-project-id`
