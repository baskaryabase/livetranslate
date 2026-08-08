# VVLiveTranslate — Architecture & Build Plan

Live speech translation for a 400–500 person, multi-language audience, using Gemini's Live Translate API.

## 1. Key fact that shapes the whole design

Gemini's `gemini-3.5-live-translate-preview` model does **speech-to-speech translation for one target language per session** (source language is auto-detected). It does not do one-to-many fan-out itself.

This means: **do not open one Gemini session per audience member.** Open one Gemini session **per target language** (e.g. 6–10 languages, not 400–500), and have your own backend broadcast each translated stream to everyone who picked that language. This keeps you at single-digit concurrent Gemini sessions instead of 500, which matters for cost, GCP quota, and reliability.

## 2. Architecture

```
[Admin mic] --PCM 16kHz--> [Backend: audio ingest]
                                   |
                    fan-out same audio to N Gemini sessions
                    (one per target language, persistent WS)
                                   |
                    Gemini returns: translated PCM 24kHz audio
                    + input/output text transcripts (free, same session)
                                   |
                    [Backend: per-language broadcast room]
                                   |
              --------------------+--------------------
              |            |            |              |
        [Receiver: ES] [Receiver: FR] [Receiver: HI] ... [Receiver: ZH]
        (audio + live captions, language picked on load)
```

Three components:

1. **Admin app (React)** — one page, one job: capture mic audio, stream it to your backend.
2. **Backend orchestrator (Node.js recommended)** — owns the Gemini API key, manages N persistent Live sessions (one per configured target language), and fans out each session's output to all receivers subscribed to that language over WebSocket.
3. **Receiver app (React)** — language picker + audio player + live caption display, one page, loaded on attendees' own phones (QR code to a URL, no app install).

## 3. Why a backend is required (not client-direct)

- Keeps the GCP API key off 500 phones.
- Lets you open 6–10 Gemini sessions total instead of hundreds — this is the difference between a $30–$100 event and a potential quota/cost problem.
- Lets you broadcast one Gemini output stream to many receivers cheaply (plain WebSocket fan-out), rather than paying/streaming per listener.
- Gemini sessions have hard limits (connection ~10 min, context ~15 min for audio-only) — the backend can silently reconnect/resume sessions using session resumption so the event never audibly drops for the audience.

## 4. Audio pipeline details

- **Admin → Gemini**: capture mic via `getUserMedia`, downsample/convert to raw 16-bit PCM, 16kHz, mono, little-endian, send in ~100ms chunks (Gemini's required input format).
- **Gemini → receivers**: output is raw 16-bit PCM, 24kHz, mono. Backend receives this per language session and needs to push it onward.
- **Receiver playback options** (pick based on tolerance for latency vs. reliability):
  - *WebSocket + Web Audio API playback of raw/Opus-encoded chunks* — lowest latency (adds ~1–2s to Gemini's own few-seconds lag), works well for 400–500 concurrent connections on a couple of backend instances. Recommended for a first build.
  - *HLS (chunk into short AAC segments, serve via a CDN, play with hls.js)* — much more robust on flaky venue WiFi (players buffer instead of glitching), scales trivially, but adds 3–6s extra latency. Good fallback/scale-up path if the WebSocket approach proves fragile in rehearsal.
- **Always send live captions too**: Gemini's Live Translate session gives you input and output text transcripts for free in the same stream. Render these as on-screen captions in the receiver app regardless of audio — it's a zero-extra-cost safety net if audio streaming hiccups for anyone, and helps attendees who prefer reading.

## 5. Session management (important, easy to get wrong)

- A Gemini Live connection auto-terminates after ~10 minutes and gives you a "going away" warning ~60s before. Your backend must catch that, open a replacement session, and splice the audio feed over — receivers should never notice.
- Use **session resumption** so context isn't lost on reconnect/network blip.
- Each of the 6–10 language sessions needs this handled independently and in parallel.
- Load-test this reconnect logic before the event — it's the single riskiest piece of plumbing.

## 6. Tech stack recommendation

| Layer | Choice |
|---|---|
| Admin + Receiver frontend | React, single-file-per-page is fine given scope |
| Backend | Node.js (native WebSocket + `@google/genai` SDK has first-class async streaming support) |
| Gemini integration | `google-genai` SDK, `gemini-3.5-live-translate-preview`, `translationConfig.targetLanguageCode` per session |
| Fan-out | Plain WebSocket rooms per language (e.g. `ws` + a lightweight pub/sub if you scale to multiple backend instances) |
| Hosting | Cloud Run (backend), Firebase Hosting or Cloud Run (static frontends) — all inside your existing GCP account |
| Auth to Gemini | Server-side API key only. If you ever want client-direct connections instead, use ephemeral tokens with `translationConfig` locked server-side — but for this design the backend proxies everything, so plain API key server-side is simpler and safer. |

## 7. Cost estimate

Gemini Live Translate pricing works out to roughly **$0.037/minute per audio stream** (input + output combined). Since you pay per **language session**, not per listener:

- 8 target languages × 3-hour event = 24 language-hours = 1,440 minutes → **~$53 total**, regardless of whether 50 or 500 people are listening.

This is the main argument for the "one session per language, fan out yourself" architecture — cost stays flat as audience size grows.

## 8. Venue/network reality check

The Gemini/backend side is not your biggest risk — 500 phones on venue WiFi simultaneously receiving live audio streams is. Plan for:

- Dedicated/high-capacity WiFi or a private SSID for this purpose, tested at expected device count beforehand.
- Adaptive/low-bitrate audio (Opus at ~24–32kbps per stream is plenty for speech) to reduce network load.
- A fallback: if streaming fails for a language, captions-only (text, near-zero bandwidth) keeps that audience following along.

## 9. Risks & mitigations

| Risk | Mitigation |
|---|---|
| `gemini-3.5-live-translate-preview` is a preview model — no SLA | Rehearse end-to-end at least once with a real speaker; keep captions as fallback; consider a low-tech backup (e.g., existing FM interpretation system) for the actual event if available |
| Accents / rapid language switching confuse detection | Brief the speaker to pause/speak clearly at handoffs; this affects transcripts more than the final translation, per Google's own documentation |
| Session drop mid-event | Session resumption + auto-reconnect logic (see §5), tested under load beforehand |
| 500 concurrent WebSocket listeners overwhelming one backend instance | Horizontally scale Cloud Run instances behind a load balancer with sticky sessions, or move to HLS if simpler to scale |
| Background noise/music on stage bleeding into translation | Gemini filters most of this, but test with actual venue audio (mic type, PA system) in rehearsal |

## 10. Build plan (milestones)

1. **Spike (1–2 days)**: single Gemini Live Translate session, admin mic → one hardcoded target language → one receiver page. Prove the audio pipeline end-to-end.
2. **Multi-language backend (2–3 days)**: generalize to N persistent sessions, per-language WebSocket rooms, language picker on receiver page, live captions rendered from transcripts.
3. **Resilience (2–3 days)**: session resumption, auto-reconnect on the 10-minute connection limit, error/retry handling, connection-status UI for admin.
4. **Scale test (1–2 days)**: simulate 400–500 concurrent receiver connections (headless clients or a load-testing script) against your actual backend hosting choice; fix bottlenecks.
5. **Rehearsal**: full dry run at or near the venue, with real WiFi, real mic/PA setup, real speaker, all target languages live simultaneously.
6. **Event day**: admin app running from a controlled machine/network, receivers via QR code, live captions on as default fallback.

## 11. Open decisions to make before building

- Which target languages are actually needed (drives number of Gemini sessions and cost).
- WebSocket-direct-audio vs. HLS for receiver playback — start with WebSocket, keep HLS as the scale-up option if rehearsal shows problems.
- Whether captions should be shown by default alongside audio, or audio-only with captions as a toggle.

Sources:
- [Live translation with Gemini Live API](https://ai.google.dev/gemini-api/docs/live-api/live-translate)
- [Limits and specifications of the Live API — Firebase AI Logic](https://firebase.google.com/docs/ai-logic/live-api/limits-and-specs)
- [Gemini 3.5 Live Translate: How It Works & Pricing](https://aireiter.com/blog/gemini-3-5-live-translate)
