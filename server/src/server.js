import "dotenv/config";
import http from "node:http";
import express from "express";
import { WebSocketServer } from "ws";

import { PORT, ADMIN_TOKEN, GEMINI_API_KEY, TARGET_LANGUAGES, ECHO_TARGET_LANGUAGE } from "./config.js";
import { GeminiLanguageSession } from "./geminiLanguageSession.js";

if (!GEMINI_API_KEY) {
  console.error("GEMINI_API_KEY is not set. Copy .env.example to .env and fill it in.");
  process.exit(1);
}
if (!ADMIN_TOKEN) {
  console.warn("WARNING: ADMIN_TOKEN is empty -- anyone can connect as the admin. Set it before your event.");
}
if (TARGET_LANGUAGES.length === 0) {
  console.error("No TARGET_LANGUAGES configured.");
  process.exit(1);
}

// --- One Gemini Live Translate session per target language ---------------
// This is the crux of the whole architecture: N languages -> N Gemini
// sessions, no matter whether 5 or 500 people are listening. Receivers are
// fanned out over plain WebSocket "rooms" keyed by language code.

const sessions = new Map(); // code -> GeminiLanguageSession
const languageLabels = new Map(TARGET_LANGUAGES.map(({ code, label }) => [code, label]));
const rooms = new Map(); // code -> Set<ws>
const adminClients = new Set();
const sourceTranscriptHistory = [];
const transcriptHistoryByRoom = new Map(); // code -> { translated: last few lines }
const recentAdminAudioChunks = [];
const MAX_RECENT_ADMIN_AUDIO_CHUNKS = 30;
const serverMetrics = {
  startedAt: new Date().toISOString(),
  totalAdminConnections: 0,
  totalReceiverConnections: 0,
  totalAdminAudioChunks: 0,
  totalAdminAudioBytes: 0,
  sourceTranscriptMessages: 0,
  translatedTranscriptMessages: 0,
};

function createUsageTotals() {
  return {
    promptTokenCount: 0,
    cachedContentTokenCount: 0,
    responseTokenCount: 0,
    toolUsePromptTokenCount: 0,
    thoughtsTokenCount: 0,
    totalTokenCount: 0,
  };
}

function createLanguageMetrics(code, label) {
  return {
    code,
    label,
    connected: false,
    receiverJoinCount: 0,
    openCount: 0,
    closeCount: 0,
    errorCount: 0,
    goAwayCount: 0,
    sourceTranscriptMessages: 0,
    translatedTranscriptMessages: 0,
    outputAudioChunks: 0,
    outputAudioBytes: 0,
    lastOpenedAt: null,
    lastClosedAt: null,
    lastCloseReason: null,
    lastError: null,
    lastErrorAt: null,
    lastGoAwayAt: null,
    lastGoAwayTimeLeft: null,
    lastUsageAt: null,
    usage: createUsageTotals(),
  };
}

function mergeUsageTotals(target, usage) {
  if (!usage) return;
  target.promptTokenCount += usage.promptTokenCount || 0;
  target.cachedContentTokenCount += usage.cachedContentTokenCount || 0;
  target.responseTokenCount += usage.responseTokenCount || 0;
  target.toolUsePromptTokenCount += usage.toolUsePromptTokenCount || 0;
  target.thoughtsTokenCount += usage.thoughtsTokenCount || 0;
  target.totalTokenCount += usage.totalTokenCount || 0;
}

const languageMetricsByCode = new Map(
  TARGET_LANGUAGES.map(({ code, label }) => [code, createLanguageMetrics(code, label)])
);

for (const { code, label } of TARGET_LANGUAGES) {
  rooms.set(code, new Set());
  transcriptHistoryByRoom.set(code, { translated: [] });
}

function ensureSession(code) {
  let session = sessions.get(code);
  if (session) return session;

  const metrics = languageMetricsByCode.get(code);

  session = new GeminiLanguageSession({
    apiKey: GEMINI_API_KEY,
    languageCode: code,
    languageLabel: languageLabels.get(code) || code,
    echoTargetLanguage: ECHO_TARGET_LANGUAGE,
  });
  session.primeAudio(recentAdminAudioChunks);

  session.on("status", (event) => {
    metrics.connected = event.connected;
    if (event.connected) {
      metrics.openCount += 1;
      metrics.lastOpenedAt = new Date().toISOString();
      return;
    }

    metrics.closeCount += 1;
    metrics.lastClosedAt = new Date().toISOString();
    metrics.lastCloseReason = event.reason || "no reason given";
  });

  session.on("sessionError", ({ message, at }) => {
    metrics.errorCount += 1;
    metrics.lastError = message;
    metrics.lastErrorAt = at || new Date().toISOString();
  });

  session.on("goAway", ({ timeLeft, at }) => {
    metrics.goAwayCount += 1;
    metrics.lastGoAwayTimeLeft = timeLeft;
    metrics.lastGoAwayAt = at || new Date().toISOString();
  });

  session.on("usage", (usage) => {
    mergeUsageTotals(metrics.usage, usage);
    metrics.lastUsageAt = new Date().toISOString();
  });

  session.on("audio", (buf) => {
    metrics.outputAudioChunks += 1;
    metrics.outputAudioBytes += buf.length;
    broadcastBinary(code, buf);
  });
  session.on("caption", (cap) => {
    if (cap.kind === "input") {
      metrics.sourceTranscriptMessages += 1;
      serverMetrics.sourceTranscriptMessages += 1;
      pushTranscript(sourceTranscriptHistory, cap.text);
      broadcastAdminJSON({ type: "source_transcript", text: cap.text });
      broadcastSourceTranscript(cap.text);
      return;
    }

    if (cap.kind !== "output") return;

    metrics.translatedTranscriptMessages += 1;
    serverMetrics.translatedTranscriptMessages += 1;
    const history = transcriptHistoryByRoom.get(code)?.translated;
    pushTranscript(history, cap.text);
    broadcastJSON(code, { type: "translated_transcript", languageCode: code, text: cap.text });
  });

  sessions.set(code, session);
  return session;
}

function shouldRunSession(code) {
  const room = rooms.get(code);
  return Boolean(room && room.size > 0 && adminClients.size > 0);
}

function stopSession(code) {
  const session = sessions.get(code);
  if (!session) return;

  sessions.delete(code);
  transcriptHistoryByRoom.set(code, { translated: [] });
  session.close();
}

function reconcileSession(code) {
  if (shouldRunSession(code)) {
    ensureSession(code);
    return;
  }

  stopSession(code);
}

function reconcileAllSessions() {
  for (const { code } of TARGET_LANGUAGES) {
    reconcileSession(code);
  }
}

function stopSessionIfIdle(code) {
  const room = rooms.get(code);
  if (!room || room.size > 0) return;

  stopSession(code);
}

function pushTranscript(history, text) {
  if (!history || !text) return;
  if (history[history.length - 1] === text) return;
  history.push(text);
  if (history.length > 6) history.shift();
}

function rememberAdminAudioChunk(chunk) {
  recentAdminAudioChunks.push(Buffer.from(chunk));
  if (recentAdminAudioChunks.length > MAX_RECENT_ADMIN_AUDIO_CHUNKS) {
    recentAdminAudioChunks.shift();
  }

  serverMetrics.totalAdminAudioChunks += 1;
  serverMetrics.totalAdminAudioBytes += chunk.length;
}

function buildLanguageStats(code) {
  const metrics = languageMetricsByCode.get(code);
  return {
    ...metrics,
    listeners: rooms.get(code)?.size || 0,
    usage: { ...metrics.usage },
  };
}

function buildStatsResponse() {
  const languages = TARGET_LANGUAGES.map(({ code }) => buildLanguageStats(code));
  const apiUsage = createUsageTotals();
  for (const language of languages) {
    mergeUsageTotals(apiUsage, language.usage);
  }

  return {
    generatedAt: new Date().toISOString(),
    summary: {
      startedAt: serverMetrics.startedAt,
      configuredLanguages: TARGET_LANGUAGES.length,
      activeGeminiSessions: languages.filter((language) => language.connected).length,
      activeAdminConnections: adminClients.size,
      totalAdminConnections: serverMetrics.totalAdminConnections,
      activeReceivers: languages.reduce((sum, language) => sum + language.listeners, 0),
      totalReceiverConnections: serverMetrics.totalReceiverConnections,
      adminAudioChunks: serverMetrics.totalAdminAudioChunks,
      adminAudioBytes: serverMetrics.totalAdminAudioBytes,
      sourceTranscriptMessages: serverMetrics.sourceTranscriptMessages,
      translatedTranscriptMessages: serverMetrics.translatedTranscriptMessages,
      promptTokenCount: apiUsage.promptTokenCount,
      responseTokenCount: apiUsage.responseTokenCount,
      totalTokenCount: apiUsage.totalTokenCount,
    },
    apiUsage,
    languages,
  };
}

function broadcastBinary(code, buf) {
  const room = rooms.get(code);
  if (!room || room.size === 0) return;
  for (const ws of room) {
    if (ws.readyState === ws.OPEN) ws.send(buf, { binary: true });
  }
}

function broadcastJSON(code, obj) {
  const room = rooms.get(code);
  if (!room || room.size === 0) return;
  const payload = JSON.stringify(obj);
  for (const ws of room) {
    if (ws.readyState === ws.OPEN) ws.send(payload);
  }
}

function broadcastAdminJSON(obj) {
  if (adminClients.size === 0) return;
  const payload = JSON.stringify(obj);
  for (const ws of adminClients) {
    if (ws.readyState === ws.OPEN) ws.send(payload);
  }
}

function broadcastSourceTranscript(text) {
  const payload = JSON.stringify({ type: "source_transcript", text });
  for (const room of rooms.values()) {
    for (const ws of room) {
      if (ws.readyState === ws.OPEN) ws.send(payload);
    }
  }
}

// --- HTTP API --------------------------------------------------------------

const app = express();

app.use((req, res, next) => {
  const origin = req.headers.origin || "*";
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Access-Control-Allow-Methods", "GET,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization");

  if (req.method === "OPTIONS") {
    res.sendStatus(204);
    return;
  }

  next();
});

app.get("/api/languages", (_req, res) => {
  res.json(TARGET_LANGUAGES.map(({ code, label }) => ({ code, label })));
});

app.get("/api/status", (_req, res) => {
  const status = {};
  for (const { code } of TARGET_LANGUAGES) {
    const metrics = languageMetricsByCode.get(code);
    status[code] = {
      connected: metrics.connected,
      listeners: rooms.get(code)?.size || 0,
    };
  }
  res.json(status);
});

app.get("/api/stats", (_req, res) => {
  res.json(buildStatsResponse());
});

app.get("/healthz", (_req, res) => res.send("ok"));

const server = http.createServer(app);

// --- WebSockets --------------------------------------------------------------
// /ws/admin           binary PCM16 16kHz audio in, fanned out to every Gemini session
// /ws/receive?lang=xx  binary PCM16 24kHz audio out + JSON caption messages

const wssAdmin = new WebSocketServer({ noServer: true });
const wssReceive = new WebSocketServer({ noServer: true });

server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (url.pathname === "/ws/admin") {
    if (ADMIN_TOKEN && url.searchParams.get("token") !== ADMIN_TOKEN) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }
    wssAdmin.handleUpgrade(req, socket, head, (ws) => wssAdmin.emit("connection", ws, req));
    return;
  }

  if (url.pathname === "/ws/receive") {
    const lang = url.searchParams.get("lang");
    if (!lang || !rooms.has(lang)) {
      socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
      socket.destroy();
      return;
    }
    wssReceive.handleUpgrade(req, socket, head, (ws) => {
      ws._lang = lang;
      wssReceive.emit("connection", ws, req);
    });
    return;
  }

  socket.destroy();
});

wssAdmin.on("connection", (ws) => {
  adminClients.add(ws);
  serverMetrics.totalAdminConnections += 1;
  console.log("Admin connected");
  reconcileAllSessions();

  for (const text of sourceTranscriptHistory) {
    ws.send(JSON.stringify({ type: "source_transcript", text }));
  }

  ws.on("message", (data, isBinary) => {
    if (!isBinary) return; // ignore stray text frames
    rememberAdminAudioChunk(data);
    for (const session of sessions.values()) session.sendAudio(data);
  });
  ws.on("close", () => {
    adminClients.delete(ws);
    reconcileAllSessions();
    console.log("Admin disconnected");
  });
  ws.on("error", (err) => {
    adminClients.delete(ws);
    reconcileAllSessions();
    console.error("Admin socket error:", err.message);
  });
});

wssReceive.on("connection", (ws) => {
  const lang = ws._lang;
  rooms.get(lang).add(ws);
  languageMetricsByCode.get(lang).receiverJoinCount += 1;
  serverMetrics.totalReceiverConnections += 1;
  reconcileSession(lang);
  console.log(`Receiver joined "${lang}" (${rooms.get(lang).size} listening)`);

  // Replay a couple of recent caption lines so late joiners aren't staring
  // at a blank screen.
  for (const text of sourceTranscriptHistory) {
    ws.send(JSON.stringify({ type: "source_transcript", text }));
  }
  for (const text of transcriptHistoryByRoom.get(lang).translated) {
    ws.send(JSON.stringify({ type: "translated_transcript", languageCode: lang, text }));
  }

  ws.on("close", () => {
    rooms.get(lang).delete(ws);
    stopSessionIfIdle(lang);
    console.log(`Receiver left "${lang}" (${rooms.get(lang).size} listening)`);
  });
  ws.on("error", () => {
    rooms.get(lang).delete(ws);
    stopSessionIfIdle(lang);
  });
});

server.listen(PORT, () => {
  console.log(`VVLiveTranslate backend listening on :${PORT}`);
  console.log(`Languages: ${TARGET_LANGUAGES.map((l) => l.code).join(", ")}`);
});

process.on("SIGINT", () => {
  console.log("Shutting down...");
  for (const session of sessions.values()) session.close();
  server.close(() => process.exit(0));
});
