import { useEffect, useRef, useState } from "react";

const browserHostname = typeof window !== "undefined" ? window.location.hostname : "localhost";
const browserProtocol = typeof window !== "undefined" ? window.location.protocol : "http:";
const defaultHttpProtocol = browserProtocol === "https:" ? "https:" : "http:";
const defaultWsProtocol = browserProtocol === "https:" ? "wss:" : "ws:";
const defaultApiHost = import.meta.env.VITE_API_HOST || browserHostname;
const defaultApiPort = import.meta.env.VITE_API_PORT || "";
const defaultApiOrigin = `${defaultHttpProtocol}//${defaultApiHost}${defaultApiPort ? `:${defaultApiPort}` : ""}`;
const defaultWsOrigin = `${defaultWsProtocol}//${defaultApiHost}${defaultApiPort ? `:${defaultApiPort}` : ""}`;
const WS_BASE = import.meta.env.VITE_WS_BASE || defaultWsOrigin;
const API_BASE = import.meta.env.VITE_API_BASE || defaultApiOrigin;
const numberFormatter = new Intl.NumberFormat();

function formatNumber(value) {
  return numberFormatter.format(value || 0);
}

function formatBytes(value) {
  if (!value) return "0 B";

  const units = ["B", "KB", "MB", "GB"];
  let size = value;
  let unitIndex = 0;

  while (size >= 1024 && unitIndex < units.length - 1) {
    size /= 1024;
    unitIndex += 1;
  }

  const decimals = size >= 10 || unitIndex === 0 ? 0 : 1;
  return `${size.toFixed(decimals)} ${units[unitIndex]}`;
}

function formatTimestamp(value) {
  if (!value) return "Never";
  return new Date(value).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export default function App() {
  const [token, setToken] = useState("");
  const [activePage, setActivePage] = useState("console");
  const [broadcasting, setBroadcasting] = useState(false);
  const [status, setStatus] = useState({});
  const [stats, setStats] = useState(null);
  const [languages, setLanguages] = useState([]);
  const [sourceTranscript, setSourceTranscript] = useState([]);
  const [error, setError] = useState("");
  const [level, setLevel] = useState(0);

  const wsRef = useRef(null);
  const audioCtxRef = useRef(null);
  const streamRef = useRef(null);
  const workletRef = useRef(null);
  const rafRef = useRef(null);

  // Poll session status so the speaker/operator can see at a glance that
  // every target language is still connected to Gemini.
  useEffect(() => {
    let cancelled = false;

    fetch(`${API_BASE}/api/languages`)
      .then((res) => res.json())
      .then((payload) => {
        if (!cancelled) setLanguages(payload);
      })
      .catch(() => setLanguages([]));

    const poll = async () => {
      const [statusResult, statsResult] = await Promise.allSettled([
        fetch(`${API_BASE}/api/status`),
        fetch(`${API_BASE}/api/stats`),
      ]);

      if (statusResult.status === "fulfilled") {
        try {
          const nextStatus = await statusResult.value.json();
          if (!cancelled) setStatus(nextStatus);
        } catch {
          // ignore malformed status payloads
        }
      }

      if (statsResult.status === "fulfilled") {
        try {
          const nextStats = await statsResult.value.json();
          if (!cancelled) setStats(nextStats);
        } catch {
          // ignore malformed stats payloads
        }
      }
    };

    poll();
    const pollId = setInterval(poll, 3000);
    return () => {
      cancelled = true;
      clearInterval(pollId);
    };
  }, []);

  async function start() {
    setError("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      streamRef.current = stream;

      const audioCtx = new AudioContext();
      audioCtxRef.current = audioCtx;
      await audioCtx.audioWorklet.addModule("/worklets/pcm-worklet.js");

      const source = audioCtx.createMediaStreamSource(stream);

      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);

      const worklet = new AudioWorkletNode(audioCtx, "pcm-worklet-processor");
      workletRef.current = worklet;
      source.connect(worklet);

      const ws = new WebSocket(`${WS_BASE}/ws/admin?token=${encodeURIComponent(token)}`);
      ws.binaryType = "arraybuffer";
      wsRef.current = ws;

      ws.onopen = () => setBroadcasting(true);
      ws.onclose = () => setBroadcasting(false);
      ws.onerror = () => setError("WebSocket error — check the backend URL and admin token.");
      ws.onmessage = (event) => {
        if (typeof event.data !== "string") return;
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === "source_transcript") {
            setSourceTranscript((prev) => {
              if (prev[prev.length - 1] === msg.text) return prev;
              return [...prev.slice(-5), msg.text];
            });
          }
        } catch {
          // ignore malformed control messages
        }
      };

      worklet.port.onmessage = (event) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(event.data);
      };

      const meterData = new Uint8Array(analyser.frequencyBinCount);
      const tick = () => {
        analyser.getByteTimeDomainData(meterData);
        let sum = 0;
        for (const v of meterData) sum += Math.abs(v - 128);
        setLevel(Math.min(100, Math.round((sum / meterData.length / 128) * 200)));
        rafRef.current = requestAnimationFrame(tick);
      };
      tick();
    } catch (err) {
      setError(err.message || "Failed to start the microphone.");
    }
  }

  function stop() {
    wsRef.current?.close();
    workletRef.current?.disconnect();
    audioCtxRef.current?.close();
    streamRef.current?.getTracks().forEach((t) => t.stop());
    cancelAnimationFrame(rafRef.current);
    setBroadcasting(false);
    setLevel(0);
  }

  const languageLabels = Object.fromEntries(languages.map((language) => [language.code, language.label]));
  const statLanguages = stats?.languages || [];
  const summary = stats?.summary;
  const statsCards = [
    {
      label: "Active Gemini sessions",
      value: formatNumber(summary?.activeGeminiSessions),
      meta: `${formatNumber(summary?.configuredLanguages)} configured languages`,
    },
    {
      label: "Live receivers",
      value: formatNumber(summary?.activeReceivers),
      meta: `${formatNumber(summary?.totalReceiverConnections)} total receiver joins`,
    },
    {
      label: "Gemini total tokens",
      value: formatNumber(summary?.totalTokenCount),
      meta: `${formatNumber(summary?.promptTokenCount)} prompt / ${formatNumber(summary?.responseTokenCount)} response`,
    },
    {
      label: "Admin audio relayed",
      value: formatNumber(summary?.adminAudioChunks),
      meta: formatBytes(summary?.adminAudioBytes),
    },
    {
      label: "Source transcript lines",
      value: formatNumber(summary?.sourceTranscriptMessages),
      meta: "Input transcript events received from Gemini",
    },
    {
      label: "Translated transcript lines",
      value: formatNumber(summary?.translatedTranscriptMessages),
      meta: "Output transcript events received from Gemini",
    },
  ];

  return (
    <div style={styles.page}>
      <div style={styles.heroCard}>
        <div>
          <p style={styles.eyebrow}>VVLiveTranslate</p>
          <h1 style={styles.title}>Admin Console</h1>
          <p style={styles.subtitle}>Run the live mic feed, watch connection health, and read the speaker transcript as it lands.</p>
        </div>

        <label style={styles.label}>
          Admin token
          <input
            style={styles.input}
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="must match the server's ADMIN_TOKEN"
            disabled={broadcasting}
          />
        </label>

        <div style={styles.controls}>
          {!broadcasting ? (
            <button style={styles.buttonPrimary} onClick={start}>
              Start Broadcasting
            </button>
          ) : (
            <button style={styles.buttonStop} onClick={stop}>
              Stop
            </button>
          )}
          <div style={styles.levelPanel}>
            <span style={styles.levelLabel}>Mic level</span>
            <div style={styles.meterTrack}>
              <div style={{ ...styles.meterFill, width: `${level}%` }} />
            </div>
          </div>
        </div>

        <div style={styles.pageTabs}>
          <button
            style={activePage === "console" ? { ...styles.pageTab, ...styles.pageTabActive } : styles.pageTab}
            onClick={() => setActivePage("console")}
          >
            Console
          </button>
          <button
            style={activePage === "stats" ? { ...styles.pageTab, ...styles.pageTabActive } : styles.pageTab}
            onClick={() => setActivePage("stats")}
          >
            API Stats
          </button>
        </div>
      </div>

      {error && <p style={styles.error}>{error}</p>}

      {activePage === "console" ? (
        <div style={styles.contentGrid}>
          <section style={styles.panel}>
            <div style={styles.panelHeader}>
              <h2 style={styles.sectionTitle}>Spoken transcript</h2>
              <span style={styles.panelBadge}>{broadcasting ? "Live" : "Standby"}</span>
            </div>
            <div style={styles.transcriptPanel}>
              {sourceTranscript.length === 0 ? (
                <p style={styles.emptyCopy}>The source transcript will appear here once speech is detected.</p>
              ) : (
                sourceTranscript.map((line, index) => (
                  <p key={`${index}-${line}`} style={index === sourceTranscript.length - 1 ? styles.transcriptLineLive : styles.transcriptLine}>
                    {line}
                  </p>
                ))
              )}
            </div>
          </section>

          <section style={styles.panel}>
            <div style={styles.panelHeader}>
              <h2 style={styles.sectionTitle}>Language sessions</h2>
              <span style={styles.panelBadge}>{Object.keys(status).length} active</span>
            </div>
            <ul style={styles.list}>
              {Object.keys(status).length === 0 && <li style={styles.listItem}>No status yet - is the backend reachable?</li>}
              {Object.entries(status).map(([code, session]) => (
                <li key={code} style={styles.listItem}>
                  <span style={{ ...styles.dot, background: session.connected ? "#22c55e" : "#f97316" }} />
                  <div style={styles.sessionMeta}>
                    <span style={styles.code}>{languageLabels[code] || code}</span>
                    <span style={styles.sessionCode}>{code}</span>
                  </div>
                  <span style={styles.sessionText}>{session.connected ? "connected" : "reconnecting..."}</span>
                  <span style={styles.sessionText}>{session.listeners} listening</span>
                </li>
              ))}
            </ul>
          </section>
        </div>
      ) : (
        <div style={styles.statsStack}>
          <section style={styles.panel}>
            <div style={styles.panelHeader}>
              <h2 style={styles.sectionTitle}>Gemini API usage</h2>
              <span style={styles.panelBadge}>{summary ? `Updated ${formatTimestamp(stats.generatedAt)}` : "Waiting"}</span>
            </div>
            <div style={styles.statsCardsGrid}>
              {statsCards.map((card) => (
                <article key={card.label} style={styles.statCard}>
                  <span style={styles.statLabel}>{card.label}</span>
                  <strong style={styles.statValue}>{card.value}</strong>
                  <span style={styles.statMeta}>{card.meta}</span>
                </article>
              ))}
            </div>
          </section>

          <section style={styles.panel}>
            <div style={styles.panelHeader}>
              <h2 style={styles.sectionTitle}>Live session detail</h2>
              <span style={styles.panelBadge}>{statLanguages.length} languages tracked</span>
            </div>
            <div style={styles.languageStatsGrid}>
              {statLanguages.length === 0 && <p style={styles.emptyCopy}>No session stats yet - is the backend reachable?</p>}
              {statLanguages.map((language) => (
                <article key={language.code} style={styles.languageStatCard}>
                  <div style={styles.languageStatHeader}>
                    <div style={styles.sessionMeta}>
                      <span style={styles.code}>{language.label}</span>
                      <span style={styles.sessionCode}>{language.code}</span>
                    </div>
                    <span style={language.connected ? styles.statusChipLive : styles.statusChipIdle}>
                      {language.connected ? "connected" : "idle"}
                    </span>
                  </div>

                  <div style={styles.languageStatBody}>
                    <div style={styles.languageStatItem}>
                      <span style={styles.languageStatLabel}>Listeners</span>
                      <strong style={styles.languageStatValue}>{formatNumber(language.listeners)}</strong>
                    </div>
                    <div style={styles.languageStatItem}>
                      <span style={styles.languageStatLabel}>Receiver joins</span>
                      <strong style={styles.languageStatValue}>{formatNumber(language.receiverJoinCount)}</strong>
                    </div>
                    <div style={styles.languageStatItem}>
                      <span style={styles.languageStatLabel}>Session opens</span>
                      <strong style={styles.languageStatValue}>{formatNumber(language.openCount)}</strong>
                    </div>
                    <div style={styles.languageStatItem}>
                      <span style={styles.languageStatLabel}>Session closes</span>
                      <strong style={styles.languageStatValue}>{formatNumber(language.closeCount)}</strong>
                    </div>
                    <div style={styles.languageStatItem}>
                      <span style={styles.languageStatLabel}>GoAway events</span>
                      <strong style={styles.languageStatValue}>{formatNumber(language.goAwayCount)}</strong>
                    </div>
                    <div style={styles.languageStatItem}>
                      <span style={styles.languageStatLabel}>Errors</span>
                      <strong style={styles.languageStatValue}>{formatNumber(language.errorCount)}</strong>
                    </div>
                    <div style={styles.languageStatItem}>
                      <span style={styles.languageStatLabel}>Prompt tokens</span>
                      <strong style={styles.languageStatValue}>{formatNumber(language.usage.promptTokenCount)}</strong>
                    </div>
                    <div style={styles.languageStatItem}>
                      <span style={styles.languageStatLabel}>Response tokens</span>
                      <strong style={styles.languageStatValue}>{formatNumber(language.usage.responseTokenCount)}</strong>
                    </div>
                    <div style={styles.languageStatItem}>
                      <span style={styles.languageStatLabel}>Total tokens</span>
                      <strong style={styles.languageStatValue}>{formatNumber(language.usage.totalTokenCount)}</strong>
                    </div>
                    <div style={styles.languageStatItem}>
                      <span style={styles.languageStatLabel}>Audio out</span>
                      <strong style={styles.languageStatValue}>{formatNumber(language.outputAudioChunks)}</strong>
                    </div>
                    <div style={styles.languageStatItem}>
                      <span style={styles.languageStatLabel}>Input transcripts</span>
                      <strong style={styles.languageStatValue}>{formatNumber(language.sourceTranscriptMessages)}</strong>
                    </div>
                    <div style={styles.languageStatItem}>
                      <span style={styles.languageStatLabel}>Output transcripts</span>
                      <strong style={styles.languageStatValue}>{formatNumber(language.translatedTranscriptMessages)}</strong>
                    </div>
                  </div>

                  <div style={styles.languageFootnotes}>
                    <span>Last open: {formatTimestamp(language.lastOpenedAt)}</span>
                    <span>Last usage: {formatTimestamp(language.lastUsageAt)}</span>
                    <span>Last close: {formatTimestamp(language.lastClosedAt)}</span>
                    {language.lastError && <span>Error: {language.lastError}</span>}
                  </div>
                </article>
              ))}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

const styles = {
  page: {
    fontFamily: '"Avenir Next", "Segoe UI", sans-serif',
    maxWidth: 1100,
    margin: "0 auto",
    padding: 24,
    color: "#10233f",
    minHeight: "100vh",
    background: "linear-gradient(180deg, #f6efe5 0%, #f8fbff 52%, #eef6f1 100%)",
  },
  heroCard: {
    display: "grid",
    gap: 20,
    padding: 24,
    background: "rgba(255,255,255,0.86)",
    border: "1px solid rgba(16,35,63,0.08)",
    borderRadius: 24,
    boxShadow: "0 24px 60px rgba(16,35,63,0.10)",
    backdropFilter: "blur(12px)",
  },
  eyebrow: { margin: 0, textTransform: "uppercase", letterSpacing: "0.12em", fontSize: 12, color: "#c26b2b", fontWeight: 700 },
  title: { fontSize: 36, margin: "6px 0 8px", lineHeight: 1.05 },
  subtitle: { color: "#4f5f78", margin: 0, maxWidth: 640, fontSize: 16, lineHeight: 1.5 },
  label: { display: "block", fontSize: 13, fontWeight: 700, color: "#223659" },
  input: { display: "block", width: "100%", marginTop: 8, padding: "14px 16px", fontSize: 15, boxSizing: "border-box", borderRadius: 14, border: "1px solid #cfd9e6", background: "#fff" },
  controls: { display: "flex", flexWrap: "wrap", gap: 16, alignItems: "center" },
  pageTabs: { display: "inline-flex", gap: 10, padding: 6, borderRadius: 999, background: "#eef4fb", width: "fit-content" },
  pageTab: { padding: "10px 16px", borderRadius: 999, border: "none", background: "transparent", color: "#52627a", fontWeight: 700, cursor: "pointer" },
  pageTabActive: { background: "#10233f", color: "#fff" },
  buttonPrimary: { padding: "14px 22px", fontSize: 16, background: "#10233f", color: "#fff", border: "none", borderRadius: 999, cursor: "pointer", fontWeight: 700 },
  buttonStop: { padding: "14px 22px", fontSize: 16, background: "#c2410c", color: "#fff", border: "none", borderRadius: 999, cursor: "pointer", fontWeight: 700 },
  levelPanel: { display: "grid", gap: 8, minWidth: 220, flex: 1 },
  levelLabel: { fontSize: 12, textTransform: "uppercase", letterSpacing: "0.08em", color: "#64748b", fontWeight: 700 },
  meterTrack: { height: 12, background: "#dbe6f3", borderRadius: 999, overflow: "hidden" },
  meterFill: { height: "100%", background: "linear-gradient(90deg, #22c55e, #f59e0b, #ef4444)", transition: "width 80ms linear" },
  error: { color: "#b91c1c", fontWeight: 600, marginTop: 16 },
  contentGrid: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: 20, marginTop: 22 },
  statsStack: { display: "grid", gap: 20, marginTop: 22 },
  panel: { background: "rgba(255,255,255,0.88)", border: "1px solid rgba(16,35,63,0.08)", borderRadius: 24, padding: 22, boxShadow: "0 18px 40px rgba(16,35,63,0.08)" },
  panelHeader: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 16 },
  panelBadge: { padding: "6px 10px", borderRadius: 999, background: "#e8f1ff", color: "#285ea8", fontSize: 12, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.06em" },
  sectionTitle: { fontSize: 18, margin: 0 },
  statsCardsGrid: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 14 },
  statCard: { display: "grid", gap: 8, padding: 18, borderRadius: 18, background: "linear-gradient(180deg, #f8fbff, #edf5ff)", border: "1px solid #d7e5f8" },
  statLabel: { fontSize: 12, textTransform: "uppercase", letterSpacing: "0.08em", color: "#64748b", fontWeight: 700 },
  statValue: { fontSize: 28, lineHeight: 1.05 },
  statMeta: { color: "#4f5f78", fontSize: 13, lineHeight: 1.4 },
  transcriptPanel: { minHeight: 280, background: "linear-gradient(180deg, #122033, #182b43)", color: "#f8fafc", borderRadius: 18, padding: 18, display: "flex", flexDirection: "column", justifyContent: "flex-end", gap: 10 },
  transcriptLine: { margin: 0, color: "#cbd5e1", fontSize: 15, lineHeight: 1.5 },
  transcriptLineLive: { margin: 0, color: "#fff7ed", fontSize: 21, lineHeight: 1.45, fontWeight: 700 },
  emptyCopy: { margin: 0, color: "#94a3b8", textAlign: "center" },
  languageStatsGrid: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))", gap: 16 },
  languageStatCard: { display: "grid", gap: 16, padding: 18, borderRadius: 20, background: "#fff", border: "1px solid #e2e8f0", boxShadow: "0 16px 32px rgba(16,35,63,0.06)" },
  languageStatHeader: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 },
  statusChipLive: { padding: "6px 10px", borderRadius: 999, background: "#dcfce7", color: "#166534", fontSize: 12, fontWeight: 700, textTransform: "uppercase" },
  statusChipIdle: { padding: "6px 10px", borderRadius: 999, background: "#e2e8f0", color: "#475569", fontSize: 12, fontWeight: 700, textTransform: "uppercase" },
  languageStatBody: { display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 12 },
  languageStatItem: { display: "grid", gap: 4, padding: 12, borderRadius: 14, background: "#f8fafc", border: "1px solid #e2e8f0" },
  languageStatLabel: { fontSize: 12, textTransform: "uppercase", letterSpacing: "0.06em", color: "#64748b", fontWeight: 700 },
  languageStatValue: { fontSize: 18, color: "#10233f" },
  languageFootnotes: { display: "grid", gap: 6, color: "#64748b", fontSize: 12 },
  list: { listStyle: "none", padding: 0, margin: 0, display: "grid", gap: 10 },
  listItem: { display: "grid", gridTemplateColumns: "auto minmax(0, 1fr) auto auto", alignItems: "center", gap: 10, padding: "12px 14px", border: "1px solid #e2e8f0", borderRadius: 16, background: "#fff" },
  dot: { width: 10, height: 10, borderRadius: "50%", display: "inline-block" },
  sessionMeta: { display: "grid", gap: 2 },
  code: { fontWeight: 700 },
  sessionCode: { color: "#64748b", fontSize: 12, textTransform: "uppercase", letterSpacing: "0.08em" },
  sessionText: { color: "#475569", fontSize: 13, whiteSpace: "nowrap" },
};
