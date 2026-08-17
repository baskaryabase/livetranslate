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
const SAMPLE_RATE = 24000; // Gemini Live Translate's fixed output format

export default function App() {
  const [languages, setLanguages] = useState([]);
  const [selected, setSelected] = useState(null);
  const [connected, setConnected] = useState(false);
  const [sourceCaptions, setSourceCaptions] = useState([]);
  const [translatedCaptions, setTranslatedCaptions] = useState([]);
  const [muted, setMuted] = useState(false);

  const wsRef = useRef(null);
  const audioCtxRef = useRef(null);
  const gainRef = useRef(null);
  const nextStartRef = useRef(0);
  const shouldReconnectRef = useRef(false);
  const reconnectDelayRef = useRef(1000);

  useEffect(() => {
    fetch(`${API_BASE}/api/languages`)
      .then((r) => r.json())
      .then(setLanguages)
      .catch(() => setLanguages([]));
  }, []);

  function connectSocket(code) {
    const ws = new WebSocket(`${WS_BASE}/ws/receive?lang=${encodeURIComponent(code)}`);
    ws.binaryType = "arraybuffer";
    wsRef.current = ws;

    ws.onopen = () => {
      setConnected(true);
      reconnectDelayRef.current = 1000;
    };

    ws.onmessage = (event) => {
      if (typeof event.data === "string") {
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === "source_transcript") {
            setSourceCaptions((prev) => {
              if (prev[prev.length - 1] === msg.text) return prev;
              return [...prev.slice(-5), msg.text];
            });
          }
          if (msg.type === "translated_transcript") {
            setTranslatedCaptions((prev) => {
              if (prev[prev.length - 1] === msg.text) return prev;
              return [...prev.slice(-5), msg.text];
            });
          }
        } catch {
          // ignore malformed control messages
        }
        return;
      }
      playChunk(event.data);
    };

    ws.onclose = () => {
      setConnected(false);
      if (shouldReconnectRef.current) {
        setTimeout(() => connectSocket(code), reconnectDelayRef.current);
        reconnectDelayRef.current = Math.min(reconnectDelayRef.current * 2, 8000);
      }
    };

    ws.onerror = () => ws.close();
  }

  function join(code) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const audioCtx = new AudioCtx();
    audioCtxRef.current = audioCtx;
    nextStartRef.current = audioCtx.currentTime + 0.25; // small head start so the first chunk doesn't glitch

    const gain = audioCtx.createGain();
    gain.gain.value = muted ? 0 : 1;
    gain.connect(audioCtx.destination);
    gainRef.current = gain;

    shouldReconnectRef.current = true;
    setSelected(code);
    setSourceCaptions([]);
    setTranslatedCaptions([]);
    connectSocket(code);
  }

  function playChunk(arrayBuffer) {
    const audioCtx = audioCtxRef.current;
    if (!audioCtx) return;

    const int16 = new Int16Array(arrayBuffer);
    const float32 = new Float32Array(int16.length);
    for (let i = 0; i < int16.length; i++) float32[i] = int16[i] / 32768;

    const buffer = audioCtx.createBuffer(1, float32.length, SAMPLE_RATE);
    buffer.copyToChannel(float32, 0);

    const src = audioCtx.createBufferSource();
    src.buffer = buffer;
    src.connect(gainRef.current);

    // Simple jitter buffer: always schedule the next chunk right after the
    // previous one, never earlier than "now" (which would throw).
    const now = audioCtx.currentTime;
    const startAt = Math.max(now + 0.05, nextStartRef.current);
    src.start(startAt);
    nextStartRef.current = startAt + buffer.duration;
  }

  function leave() {
    shouldReconnectRef.current = false;
    wsRef.current?.close();
    audioCtxRef.current?.close();
    setSelected(null);
    setConnected(false);
    setSourceCaptions([]);
    setTranslatedCaptions([]);
  }

  function toggleMute() {
    setMuted((m) => {
      const next = !m;
      if (gainRef.current) gainRef.current.gain.value = next ? 0 : 1;
      return next;
    });
  }

  if (!selected) {
    return (
      <div style={styles.page}>
        <div style={styles.hero}>
          <p style={styles.eyebrow}>VVLiveTranslate</p>
          <h1 style={styles.title}>Choose your listening language</h1>
          <p style={styles.subtitle}>Hear the translated audio live and follow both the speaker's words and the translated captions on screen.</p>
        </div>
        <div style={styles.grid}>
          {languages.map((l) => (
            <button key={l.code} style={styles.langButton} onClick={() => join(l.code)}>
              <span style={styles.langButtonLabel}>{l.label}</span>
              <span style={styles.langButtonMeta}>{l.code}</span>
            </button>
          ))}
          {languages.length === 0 && <p style={styles.muted}>Loading languages...</p>}
        </div>
      </div>
    );
  }

  const currentLabel = languages.find((l) => l.code === selected)?.label || selected;

  return (
    <div style={styles.page}>
      <div style={styles.header}>
        <div>
          <p style={styles.eyebrow}>Receiver</p>
          <strong style={styles.currentLabel}>{currentLabel}</strong>
          <div style={styles.muted}>{connected ? "Live" : "Reconnecting..."}</div>
        </div>
        <div style={styles.headerButtons}>
          <button style={styles.smallButton} onClick={toggleMute}>
            {muted ? "Unmute" : "Mute"}
          </button>
          <button style={styles.smallButton} onClick={leave}>
            Change language
          </button>
        </div>
      </div>

      <div style={styles.dualPanel}>
        <section style={styles.captionCard}>
          <div style={styles.cardHeader}>
            <h2 style={styles.cardTitle}>Speaker transcript</h2>
            <span style={styles.cardBadge}>Source</span>
          </div>
          <div style={styles.captionBox}>
            {sourceCaptions.length === 0 ? (
              <p style={styles.captionMuted}>The original transcript will appear here.</p>
            ) : (
              sourceCaptions.map((caption, index) => (
                <p key={`${index}-${caption}`} style={index === sourceCaptions.length - 1 ? styles.captionLineLatest : styles.captionLine}>
                  {caption}
                </p>
              ))
            )}
          </div>
        </section>

        <section style={styles.captionCard}>
          <div style={styles.cardHeader}>
            <h2 style={styles.cardTitle}>Translated transcript</h2>
            <span style={styles.cardBadgeAccent}>{currentLabel}</span>
          </div>
          <div style={styles.captionBoxAccent}>
            {translatedCaptions.length === 0 ? (
              <p style={styles.captionMutedAccent}>The translated transcript will appear here.</p>
            ) : (
              translatedCaptions.map((caption, index) => (
                <p key={`${index}-${caption}`} style={index === translatedCaptions.length - 1 ? styles.captionLineLatestAccent : styles.captionLineAccent}>
                  {caption}
                </p>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

const styles = {
  page: {
    fontFamily: '"Avenir Next", "Segoe UI", sans-serif',
    maxWidth: 1100,
    margin: "0 auto",
    padding: 24,
    minHeight: "100vh",
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    background: "linear-gradient(180deg, #fff8ee 0%, #f4f8ff 48%, #eef7f1 100%)",
    color: "#132238",
  },
  hero: { maxWidth: 720, marginBottom: 24 },
  eyebrow: { margin: 0, textTransform: "uppercase", letterSpacing: "0.12em", fontSize: 12, color: "#c26b2b", fontWeight: 700 },
  title: { fontSize: 36, margin: "8px 0 12px", lineHeight: 1.08 },
  subtitle: { margin: 0, color: "#4f5f78", fontSize: 16, lineHeight: 1.5 },
  grid: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 14 },
  langButton: { padding: "18px 16px", fontSize: 16, border: "1px solid #d8e0eb", borderRadius: 18, background: "rgba(255,255,255,0.88)", cursor: "pointer", display: "grid", gap: 8, textAlign: "left", boxShadow: "0 18px 32px rgba(19,34,56,0.06)" },
  langButtonLabel: { fontWeight: 700, fontSize: 18 },
  langButtonMeta: { color: "#6b7280", textTransform: "uppercase", fontSize: 12, letterSpacing: "0.08em" },
  header: { display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 20, gap: 16, flexWrap: "wrap" },
  currentLabel: { display: "block", fontSize: 28, marginTop: 8 },
  headerButtons: { display: "flex", gap: 10, flexWrap: "wrap" },
  smallButton: { padding: "10px 14px", fontSize: 13, border: "1px solid #d6deea", borderRadius: 999, background: "rgba(255,255,255,0.9)", cursor: "pointer", fontWeight: 700 },
  dualPanel: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))", gap: 18, flex: 1 },
  captionCard: { display: "grid", gap: 12 },
  cardHeader: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 },
  cardTitle: { margin: 0, fontSize: 18 },
  cardBadge: { padding: "6px 10px", borderRadius: 999, background: "#e7eef9", color: "#35588f", fontSize: 12, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.06em" },
  cardBadgeAccent: { padding: "6px 10px", borderRadius: 999, background: "#fce7f3", color: "#9d174d", fontSize: 12, fontWeight: 700 },
  captionBox: { minHeight: 340, background: "linear-gradient(180deg, #16263b, #20324f)", color: "#fff", borderRadius: 20, padding: 20, display: "flex", flexDirection: "column", justifyContent: "flex-end", gap: 8, boxShadow: "0 24px 50px rgba(19,34,56,0.18)" },
  captionBoxAccent: { minHeight: 340, background: "linear-gradient(180deg, #4c1d95, #7c3aed)", color: "#fff", borderRadius: 20, padding: 20, display: "flex", flexDirection: "column", justifyContent: "flex-end", gap: 8, boxShadow: "0 24px 50px rgba(76,29,149,0.22)" },
  captionMuted: { color: "#94a3b8", textAlign: "center", margin: 0 },
  captionMutedAccent: { color: "#e9d5ff", textAlign: "center", margin: 0 },
  captionLine: { margin: 0, fontSize: 16, color: "#bfdbfe", lineHeight: 1.45 },
  captionLineLatest: { margin: 0, fontSize: 22, color: "#fff", fontWeight: 700, lineHeight: 1.4 },
  captionLineAccent: { margin: 0, fontSize: 16, color: "#f5d0fe", lineHeight: 1.45 },
  captionLineLatestAccent: { margin: 0, fontSize: 22, color: "#fff", fontWeight: 700, lineHeight: 1.4 },
  muted: { color: "#64748b", fontSize: 13 },
};
