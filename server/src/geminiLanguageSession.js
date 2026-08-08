import { EventEmitter } from "node:events";
import { GoogleGenAI, Modality } from "@google/genai";

const MODEL = "gemini-3.5-live-translate-preview";

// One persistent Gemini Live Translate connection for ONE target language.
// The server creates exactly one of these per configured language (not per
// listener) -- see VVLiveTranslate_Architecture_Plan.md section 1.
//
// Handles the two hard limits Gemini imposes on Live sessions:
//   - connection length ~10 minutes -> we get a `goAway` warning and reconnect
//   - session context window ~15 min for audio-only -> contextWindowCompression
//     keeps the session alive indefinitely instead of hard-terminating
//
// Emits:
//   'audio'  (Buffer)               raw 16-bit PCM, 24kHz, mono, translated speech
//   'caption' ({ kind, text })      kind is 'input' (source transcript) or
//                                   'output' (translated transcript, what
//                                   receivers should see as captions)
//   'status' ({ connected, reason? })
//   'usage' (UsageMetadata)         token usage metadata emitted by Gemini
//   'goAway' ({ timeLeft, at })     notice that Gemini will rotate the session
//   'sessionError' ({ message, at })
export class GeminiLanguageSession extends EventEmitter {
  constructor({ apiKey, languageCode, languageLabel, echoTargetLanguage = true }) {
    super();
    if (!apiKey) {
      throw new Error("GEMINI_API_KEY is required");
    }
    this.ai = new GoogleGenAI({ apiKey });
    this.languageCode = languageCode;
    this.languageLabel = languageLabel;
    this.echoTargetLanguage = echoTargetLanguage;

    this.session = null;
    this.connected = false;
    this.closing = false;

    this._resumptionHandle = null;
    this._reconnectDelayMs = 1000;
    this._goAwayTimer = null;
    this._pendingAudioChunks = [];
    this._maxPendingAudioChunks = 30;

    this._connect();
  }

  get isConnected() {
    return this.connected;
  }

  async _connect() {
    if (this.closing) return;

    try {
      this.session = await this.ai.live.connect({
        model: MODEL,
        config: {
          responseModalities: [Modality.AUDIO],
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          translationConfig: {
            targetLanguageCode: this.languageCode,
            echoTargetLanguage: this.echoTargetLanguage,
          },
          sessionResumption: { handle: this._resumptionHandle },
          contextWindowCompression: { slidingWindow: {} },
        },
        callbacks: {
          onopen: () => {
            this.connected = true;
            this._reconnectDelayMs = 1000;
            this._flushPendingAudio();
            this.emit("status", { connected: true });
            console.log(`[${this.languageCode}] session open`);
          },
          onmessage: (message) => this._handleMessage(message),
          onerror: (err) => {
            this.emit("sessionError", { message: err?.message || String(err), at: new Date().toISOString() });
            console.error(`[${this.languageCode}] session error:`, err?.message || err);
          },
          onclose: (event) => {
            this.connected = false;
            this.emit("status", { connected: false, reason: event?.reason });
            console.warn(
              `[${this.languageCode}] session closed (${event?.reason || "no reason given"}), reconnecting...`
            );
            this._scheduleReconnect();
          },
        },
      });
    } catch (err) {
      this.emit("sessionError", { message: err?.message || String(err), at: new Date().toISOString() });
      console.error(`[${this.languageCode}] connect failed:`, err.message);
      this._scheduleReconnect();
    }
  }

  _scheduleReconnect() {
    if (this.closing) return;
    setTimeout(() => this._connect(), this._reconnectDelayMs);
    this._reconnectDelayMs = Math.min(this._reconnectDelayMs * 2, 15000);
  }

  _handleMessage(message) {
    // Keep the latest resumption handle so a forced reconnect (goAway, or
    // an unexpected drop) can pick the session back up with minimal gap.
    if (message.sessionResumptionUpdate) {
      const update = message.sessionResumptionUpdate;
      if (update.resumable && update.newHandle) {
        this._resumptionHandle = update.newHandle;
      }
    }

    // Server warns ~60s before it will force-close the connection. We don't
    // need to do anything special here beyond logging -- onclose will fire
    // and _scheduleReconnect() will use the resumption handle above.
    if (message.goAway) {
      this.emit("goAway", { timeLeft: message.goAway.timeLeft, at: new Date().toISOString() });
      console.log(`[${this.languageCode}] goAway, time left: ${message.goAway.timeLeft}`);
    }

    if (message.usageMetadata) {
      this.emit("usage", message.usageMetadata);
    }

    const content = message.serverContent;
    if (!content) return;

    if (content.inputTranscription?.text) {
      this.emit("caption", { kind: "input", text: content.inputTranscription.text });
    }
    if (content.outputTranscription?.text) {
      this.emit("caption", { kind: "output", text: content.outputTranscription.text });
    }
    if (content.modelTurn?.parts) {
      for (const part of content.modelTurn.parts) {
        if (part.inlineData?.data) {
          this.emit("audio", Buffer.from(part.inlineData.data, "base64"));
        }
      }
    }
  }

  _queueAudio(chunk) {
    if (this.closing || !chunk) return;

    this._pendingAudioChunks.push(Buffer.from(chunk));
    if (this._pendingAudioChunks.length > this._maxPendingAudioChunks) {
      this._pendingAudioChunks.shift();
    }
  }

  _sendAudioChunk(chunk) {
    this.session.sendRealtimeInput({
      audio: {
        data: chunk.toString("base64"),
        mimeType: "audio/pcm;rate=16000",
      },
    });
  }

  _flushPendingAudio() {
    if (!this.connected || !this.session || this._pendingAudioChunks.length === 0) return;

    const pendingChunks = this._pendingAudioChunks;
    this._pendingAudioChunks = [];

    for (const chunk of pendingChunks) {
      try {
        this._sendAudioChunk(chunk);
      } catch (err) {
        console.error(`[${this.languageCode}] flushPendingAudio failed:`, err.message);
        this._queueAudio(chunk);
        break;
      }
    }
  }

  primeAudio(chunks) {
    if (!Array.isArray(chunks) || chunks.length === 0) return;

    for (const chunk of chunks) {
      this._queueAudio(chunk);
    }

    this._flushPendingAudio();
  }

  // chunk: Buffer of raw 16-bit PCM, 16kHz, mono, little-endian
  sendAudio(chunk) {
    if (!this.connected || !this.session) {
      this._queueAudio(chunk);
      return;
    }

    try {
      this._sendAudioChunk(chunk);
    } catch (err) {
      this.emit("sessionError", { message: err?.message || String(err), at: new Date().toISOString() });
      console.error(`[${this.languageCode}] sendAudio failed:`, err.message);
      this._queueAudio(chunk);
    }
  }

  close() {
    this.closing = true;
    clearTimeout(this._goAwayTimer);
    this._pendingAudioChunks = [];
    try {
      this.session?.close();
    } catch {
      // already closed, ignore
    }
  }
}
