import { useMemo, useRef, useState } from "react";

/** @typedef {"A" | "B"} Speaker */
/** @typedef {"text" | "voice"} InputMode */

/**
 * @typedef {Object} DetectionResult
 * @property {boolean} is_fraud
 * @property {number} risk_score
 * @property {string} reason
 * @property {string} raw_output
 * @property {string} full_dialog
 * @property {string} [translated_text]
 * @property {string} [parse_error]
 */

/**
 * @typedef {Object} ChatMessage
 * @property {string} id
 * @property {Speaker} speaker
 * @property {string} text
 * @property {DetectionResult | null} detection
 * @property {string | null} error
 */

function randomId() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function toHistoryPayload(list) {
  return list.map((m) => ({ speaker: m.speaker, text: m.text }));
}

function encodeWavFromAudioBuffer(audioBuffer, targetSampleRate = 16000) {
  const channels = Math.min(1, audioBuffer.numberOfChannels);
  const source = audioBuffer.getChannelData(0);
  const srcRate = audioBuffer.sampleRate;
  const ratio = srcRate / targetSampleRate;
  const length = Math.max(1, Math.round(source.length / ratio));
  const pcm16 = new Int16Array(length);

  for (let i = 0; i < length; i += 1) {
    const srcIndex = Math.min(source.length - 1, Math.round(i * ratio));
    const s = Math.max(-1, Math.min(1, source[srcIndex]));
    pcm16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }

  const dataSize = pcm16.length * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const writeText = (offset, text) => {
    for (let i = 0; i < text.length; i += 1) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };

  writeText(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeText(8, "WAVE");
  writeText(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, targetSampleRate, true);
  view.setUint32(28, targetSampleRate * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true);
  writeText(36, "data");
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < pcm16.length; i += 1) {
    view.setInt16(offset, pcm16[i], true);
    offset += 2;
  }

  return new Blob([buffer], { type: "audio/wav" });
}

async function convertBlobToWav(blob) {
  const audioCtx = new window.AudioContext();
  try {
    const arr = await blob.arrayBuffer();
    const decoded = await audioCtx.decodeAudioData(arr.slice(0));
    return encodeWavFromAudioBuffer(decoded, 16000);
  } finally {
    await audioCtx.close();
  }
}

function EmptyChatIllustration() {
  return (
    <svg
      className="empty-state__icon"
      viewBox="0 0 48 48"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden
    >
      <rect x="6" y="10" width="36" height="28" rx="6" stroke="currentColor" strokeWidth="1.5" />
      <path d="M14 20h20M14 26h14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <circle cx="34" cy="32" r="5" fill="currentColor" fillOpacity="0.12" stroke="currentColor" strokeWidth="1.2" />
    </svg>
  );
}

export default function App() {
  const [currentSpeaker, setCurrentSpeaker] = useState("A");
  const [inputMode, setInputMode] = useState("text");
  const [input, setInput] = useState("");
  const [messages, setMessages] = useState([]);
  const [loading, setLoading] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [voiceHint, setVoiceHint] = useState("");
  const [globalError, setGlobalError] = useState(null);
  const recorderRef = useRef(null);
  const streamRef = useRef(null);
  const chunksRef = useRef([]);

  const canSend = useMemo(
    () => input.trim().length > 0 && !loading && !isTranscribing && !isRecording,
    [input, loading, isTranscribing, isRecording],
  );

  const pendingMessageId = useMemo(() => {
    if (!loading || messages.length === 0) return null;
    return messages[messages.length - 1]?.id ?? null;
  }, [loading, messages]);

  function releaseMediaResources() {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    recorderRef.current = null;
    chunksRef.current = [];
  }

  async function transcribeBlob(blob) {
    setIsTranscribing(true);
    setVoiceHint("正在转为 wav 并转写…");
    try {
      const wavBlob = blob.type === "audio/wav" ? blob : await convertBlobToWav(blob);
      const file = new File([wavBlob], "recording.wav", { type: "audio/wav" });
      const form = new FormData();
      form.append("file", file);

      const res = await fetch("/api/transcribe", { method: "POST", body: form });
      const dataText = await res.text();
      let data = null;
      try {
        data = dataText ? JSON.parse(dataText) : null;
      } catch {
        data = null;
      }

      if (!res.ok) {
        const detail = (data && (data.detail || data.message)) || dataText || `HTTP ${res.status}`;
        throw new Error(typeof detail === "string" ? detail : JSON.stringify(detail));
      }

      const text = String(data?.text ?? "").trim();
      if (!text) {
        throw new Error("语音转写结果为空，请重试");
      }
      setInput(text);
      setVoiceHint("转写完成，已填入输入框。");
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setGlobalError(msg);
      setVoiceHint("");
    } finally {
      setIsTranscribing(false);
    }
  }

  async function startRecording() {
    setGlobalError(null);
    setVoiceHint("");
    if (!navigator?.mediaDevices?.getUserMedia) {
      setGlobalError("当前浏览器不支持录音");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      streamRef.current = stream;
      recorderRef.current = recorder;
      chunksRef.current = [];

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      };

      recorder.onstop = async () => {
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || "audio/webm" });
        releaseMediaResources();
        if (blob.size > 0) {
          await transcribeBlob(blob);
        } else {
          setVoiceHint("");
          setGlobalError("没有录到语音，请重试");
        }
      };

      recorder.start();
      setIsRecording(true);
      setVoiceHint("录音中，点击“停止录音并转写”结束。");
    } catch (e) {
      releaseMediaResources();
      const msg = e instanceof Error ? e.message : String(e);
      setGlobalError(`无法开始录音: ${msg}`);
    }
  }

  function stopRecording() {
    if (!recorderRef.current || recorderRef.current.state !== "recording") return;
    recorderRef.current.stop();
    setIsRecording(false);
    setVoiceHint("录音已停止，正在处理音频…");
  }

  async function handleSend() {
    const text = input.trim();
    if (!text || loading || isTranscribing || isRecording) return;

    setGlobalError(null);
    const id = randomId();
    const newMsg = { id, speaker: currentSpeaker, text, detection: null, error: null };

    setMessages((prev) => [...prev, newMsg]);
    setInput("");
    setVoiceHint("");
    const historyForApi = toHistoryPayload([...messages, newMsg]);

    if (currentSpeaker === "B") {
      setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, detection: null, error: null } : m)));
      return;
    }

    setLoading(true);
    try {
      const res = await fetch("/api/detect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ history: historyForApi }),
      });

      const dataText = await res.text();
      let data = null;
      try {
        data = dataText ? JSON.parse(dataText) : null;
      } catch {
        data = null;
      }

      if (!res.ok) {
        const detail = (data && (data.detail || data.message)) || dataText || `HTTP ${res.status}`;
        throw new Error(typeof detail === "string" ? detail : JSON.stringify(detail));
      }

      const detection = {
        is_fraud: Boolean(data.is_fraud),
        risk_score: Number(data.risk_score ?? 0),
        reason: String(data.reason ?? ""),
        raw_output: String(data.raw_output ?? ""),
        full_dialog: String(data.full_dialog ?? ""),
        translated_text: String(data.translated_text ?? ""),
        parse_error: data.parse_error,
      };

      setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, detection, error: null } : m)));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setGlobalError(msg);
      setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, error: msg } : m)));
    } finally {
      setLoading(false);
    }
  }

  async function handleReset() {
    if (isRecording) {
      stopRecording();
    } else {
      releaseMediaResources();
    }
    setGlobalError(null);
    setVoiceHint("");
    setMessages([]);
    setInput("");
    try {
      await fetch("/api/reset", { method: "POST" });
    } catch {
      // 重置以本地为准；后端失败不阻塞
    }
  }

  return (
    <div className="app-shell">
      <div className="app-frame">
        <header className="product-hero">
          <div className="product-hero__main">
            <div className="product-badge-row">
              <span className="product-badge">对话工作台</span>
              <span className="ui-version-pill">语音输入已启用</span>
            </div>
            <h1 className="product-hero__title">电话对话诈骗识别模拟</h1>
            <p className="product-hero__subtitle">
              支持文本输入或语音输入（本地模型转写），逐轮基于完整对话历史进行识别
            </p>
          </div>
        </header>

        <div className="app-layout">
          <div className="chat-column">
            <section className="panel panel--chat">
              <div className="panel__header">
                <h2 className="panel__title">对话</h2>
              </div>
              <div className="panel__body panel__body--flush">
                <div className="chat-scroll">
                  {messages.length === 0 ? (
                    <div className="empty-state">
                      <EmptyChatIllustration />
                      <p className="empty-state__title">还没有对话</p>
                      <p className="empty-state__desc">A 发言会触发识别；B 发言只记录到历史，不触发识别。</p>
                    </div>
                  ) : (
                    <div className="thread-list">
                      {messages.map((m) => (
                        <div key={m.id} className={`thread-block thread-block--${m.speaker === "B" ? "b" : "a"}`}>
                          <div className="bubble-wrap">
                            <div className="bubble-meta">说话人 {m.speaker}</div>
                            <div className="bubble">{m.text}</div>
                          </div>

                          {loading && m.id === pendingMessageId && m.detection === null && m.error === null ? (
                            <div className="pill-pending">识别中…</div>
                          ) : null}
                          {m.error ? <div className="alert-soft">请求未能完成：{m.error}</div> : null}

                          {m.detection ? (
                            <div className="result-card">
                              <div className="result-card__row">
                                <span className={m.detection.is_fraud ? "badge badge--risk" : "badge badge--safe"}>
                                  {m.detection.is_fraud ? "疑似诈骗" : "暂未识别为诈骗"}
                                </span>
                                <span className="result-card__hint">is_fraud：{String(m.detection.is_fraud)}</span>
                                <span className="result-card__hint">risk_score：{m.detection.risk_score.toFixed(2)}</span>
                              </div>
                              <div className="result-card__parse">原因：{m.detection.reason || "（无）"}</div>
                              {m.detection.parse_error != null ? (
                                <div className="result-card__parse">解析提示：{m.detection.parse_error}</div>
                              ) : null}
                              {m.detection.translated_text ? (
                                <>
                                  <div className="result-card__label">翻译后中文文本</div>
                                  <pre>{m.detection.translated_text}</pre>
                                </>
                              ) : null}
                              <div className="result-card__label">模型原始输出</div>
                              <pre>{m.detection.raw_output || "（空）"}</pre>
                            </div>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </section>
          </div>

          <aside className="side-column side-stack">
            <section className="panel side-panel">
              <div className="panel__header">
                <h2 className="panel__title">输入与操作</h2>
              </div>
              <div className="panel__body">
                <label className="input-panel__label" htmlFor="speaker-seg">
                  当前说话人
                </label>
                <div id="speaker-seg" className="segmented" role="group" aria-label="选择说话人 A 或 B">
                  <button
                    type="button"
                    className={`segmented__btn ${currentSpeaker === "A" ? "segmented__btn--active" : ""}`}
                    onClick={() => setCurrentSpeaker("A")}
                    disabled={loading || isTranscribing}
                  >
                    A
                  </button>
                  <button
                    type="button"
                    className={`segmented__btn ${currentSpeaker === "B" ? "segmented__btn--active" : ""}`}
                    onClick={() => setCurrentSpeaker("B")}
                    disabled={loading || isTranscribing}
                  >
                    B
                  </button>
                </div>

                <div className="field-block">
                  <label className="input-panel__label">输入方式</label>
                  <div className="segmented" role="group" aria-label="选择文本或语音输入">
                    <button
                      type="button"
                      className={`segmented__btn ${inputMode === "text" ? "segmented__btn--active" : ""}`}
                      onClick={() => {
                        if (isRecording) stopRecording();
                        setInputMode("text");
                        setVoiceHint("");
                      }}
                      disabled={loading || isTranscribing}
                    >
                      文本输入
                    </button>
                    <button
                      type="button"
                      className={`segmented__btn ${inputMode === "voice" ? "segmented__btn--active" : ""}`}
                      onClick={() => setInputMode("voice")}
                      disabled={loading || isTranscribing}
                    >
                      语音输入
                    </button>
                  </div>
                </div>

                <div className="field-block">
                  <label className="input-panel__label" htmlFor="msg-input">
                    消息内容
                  </label>
                  <textarea
                    id="msg-input"
                    className="textarea-modern"
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    placeholder={inputMode === "voice" ? "录音后会自动填入转写文本…" : "输入本句台词…"}
                    disabled={loading || isTranscribing}
                    rows={5}
                  />
                </div>

                {inputMode === "voice" ? (
                  <div className="voice-tools">
                    <button
                      type="button"
                      className={`btn-secondary ${isRecording ? "btn-secondary--danger" : ""}`}
                      onClick={isRecording ? stopRecording : startRecording}
                      disabled={loading || isTranscribing}
                    >
                      {isRecording ? "停止录音并转写" : "开始录音"}
                    </button>
                    {voiceHint ? <div className="voice-hint">{voiceHint}</div> : null}
                  </div>
                ) : null}

                <div className="btn-row">
                  <button type="button" className="btn-primary-lg" disabled={!canSend} onClick={handleSend}>
                    {currentSpeaker === "A" ? (loading ? "识别中…" : "发送并识别") : "发送（仅记录）"}
                  </button>
                  <button type="button" className="btn-secondary" onClick={handleReset} disabled={loading || isTranscribing}>
                    重置对话
                  </button>
                </div>

                {globalError ? (
                  <div className="alert-inline" role="alert">
                    {globalError}
                  </div>
                ) : null}
              </div>
            </section>
          </aside>
        </div>
      </div>
    </div>
  );
}
