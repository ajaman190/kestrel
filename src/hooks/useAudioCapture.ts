// ─── useAudioCapture: VAD-based audio capture hook ────────────────────────────
// Configurable for system audio (desktopCapturer) or mic (getUserMedia)

import { useState, useEffect, useRef, useCallback } from "react"

type AudioSource = "system_audio" | "mic"

interface UseAudioCaptureOptions {
  source: AudioSource
  enabled: boolean
}

interface UseAudioCaptureReturn {
  isCapturing: boolean
  isSpeechActive: boolean
  start: () => Promise<void>
  stop: () => void
}

// VAD configuration (from original useLiveListening)
const VAD = {
  sampleRate: 44100,
  hopSize: 1024,
  rmsThreshold: 0.012,
  peakThreshold: 0.035,
  silenceChunks: 33,          // ~760ms
  minSpeechChunks: 5,         // ~120ms minimum
  preSpeechChunks: 12,        // ~270ms buffer
  noiseGateThreshold: 0.003,
  maxDurationMs: 30_000,
}

export function useAudioCapture({ source, enabled }: UseAudioCaptureOptions): UseAudioCaptureReturn {
  const [isCapturing, setIsCapturing] = useState(false)
  const [isSpeechActive, setIsSpeechActive] = useState(false)

  const streamRef = useRef<MediaStream | null>(null)
  const audioCtxRef = useRef<AudioContext | null>(null)
  const processorRef = useRef<ScriptProcessorNode | null>(null)
  const sourceNodeRef = useRef<MediaStreamAudioSourceNode | null>(null)

  // VAD state (refs for per-frame performance)
  const speechBuf = useRef<Float32Array[]>([])
  const preSpeechBuf = useRef<Float32Array[]>([])
  const isSpeaking = useRef(false)
  const silenceCount = useRef(0)
  const speechCount = useRef(0)
  const recordStart = useRef(0)

  const encodeWavBase64 = useCallback((samples: Float32Array[], sampleRate: number): string => {
    const totalLen = samples.reduce((a, c) => a + c.length, 0)
    const combined = new Float32Array(totalLen)
    let off = 0
    for (const chunk of samples) { combined.set(chunk, off); off += chunk.length }

    // Noise gate
    for (let i = 0; i < combined.length; i++) {
      if (Math.abs(combined[i]) < VAD.noiseGateThreshold) {
        combined[i] *= Math.abs(combined[i]) / VAD.noiseGateThreshold
      }
    }

    // Normalize to target RMS 0.1
    let sumSq = 0
    for (let i = 0; i < combined.length; i++) sumSq += combined[i] ** 2
    const rms = Math.sqrt(sumSq / combined.length)
    const gain = rms > 0.001 ? 0.1 / rms : 1.0
    for (let i = 0; i < combined.length; i++) {
      combined[i] = Math.max(-1, Math.min(1, combined[i] * gain))
    }

    // WAV header + 16-bit PCM
    const dataLen = combined.length * 2
    const buf = new ArrayBuffer(44 + dataLen)
    const v = new DataView(buf)
    const ws = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)) }
    ws(0, "RIFF"); v.setUint32(4, 36 + dataLen, true); ws(8, "WAVE"); ws(12, "fmt ")
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true)
    v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true)
    v.setUint16(32, 2, true); v.setUint16(34, 16, true); ws(36, "data"); v.setUint32(40, dataLen, true)

    let so = 44
    for (let i = 0; i < combined.length; i++) {
      const s = Math.max(-1, Math.min(1, combined[i]))
      v.setInt16(so, s < 0 ? s * 0x8000 : s * 0x7fff, true)
      so += 2
    }

    const bytes = new Uint8Array(buf)
    let binary = ""
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
    return btoa(binary)
  }, [])

  const processFrame = useCallback((input: Float32Array) => {
    let sumSq = 0, peak = 0
    for (let i = 0; i < input.length; i++) {
      const abs = Math.abs(input[i])
      sumSq += input[i] ** 2
      if (abs > peak) peak = abs
    }
    const rms = Math.sqrt(sumSq / input.length)
    const hasSpeech = rms > VAD.rmsThreshold || peak > VAD.peakThreshold

    if (!isSpeaking.current) {
      preSpeechBuf.current.push(new Float32Array(input))
      if (preSpeechBuf.current.length > VAD.preSpeechChunks) preSpeechBuf.current.shift()

      if (hasSpeech) {
        speechCount.current++
        if (speechCount.current >= 3) {
          isSpeaking.current = true
          silenceCount.current = 0
          recordStart.current = Date.now()
          setIsSpeechActive(true)
          speechBuf.current = [...preSpeechBuf.current]
          preSpeechBuf.current = []
        }
      } else {
        speechCount.current = 0
      }
    } else {
      speechBuf.current.push(new Float32Array(input))
      if (!hasSpeech) silenceCount.current++
      else silenceCount.current = 0

      const elapsed = Date.now() - recordStart.current
      if (silenceCount.current >= VAD.silenceChunks || elapsed >= VAD.maxDurationMs) {
        if (speechBuf.current.length >= VAD.minSpeechChunks) {
          const sr = audioCtxRef.current?.sampleRate || VAD.sampleRate
          const b64 = encodeWavBase64(speechBuf.current, sr)
          window.electronAPI.speechDetected(b64, "audio/wav", source)
        }
        isSpeaking.current = false
        silenceCount.current = 0
        speechCount.current = 0
        speechBuf.current = []
        setIsSpeechActive(false)
      }
    }
  }, [source, encodeWavBase64])

  const start = useCallback(async () => {
    if (isCapturing) return

    let stream: MediaStream
    if (source === "system_audio") {
      // @ts-ignore — Electron's desktopCapturer API
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          // @ts-ignore
          mandatory: { chromeMediaSource: "desktop" },
        },
        video: {
          // @ts-ignore
          mandatory: { chromeMediaSource: "desktop", maxWidth: 1, maxHeight: 1 },
        },
      })
      // Remove video tracks — we only need audio
      stream.getVideoTracks().forEach((t) => t.stop())
    } else {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      })
    }

    streamRef.current = stream
    const ctx = new AudioContext({ sampleRate: VAD.sampleRate })
    audioCtxRef.current = ctx

    const src = ctx.createMediaStreamSource(stream)
    sourceNodeRef.current = src
    const processor = ctx.createScriptProcessor(VAD.hopSize, 1, 1)
    processorRef.current = processor

    processor.onaudioprocess = (e) => processFrame(e.inputBuffer.getChannelData(0))
    src.connect(processor)
    processor.connect(ctx.destination)

    setIsCapturing(true)
  }, [isCapturing, source, processFrame])

  const stop = useCallback(() => {
    sourceNodeRef.current?.disconnect()
    processorRef.current?.disconnect()
    streamRef.current?.getTracks().forEach((t) => t.stop())
    audioCtxRef.current?.close()
    sourceNodeRef.current = null
    processorRef.current = null
    streamRef.current = null
    audioCtxRef.current = null
    isSpeaking.current = false
    speechBuf.current = []
    preSpeechBuf.current = []
    setIsCapturing(false)
    setIsSpeechActive(false)
  }, [])

  // Auto start/stop based on enabled prop
  useEffect(() => {
    if (enabled && !isCapturing) {
      start().catch((err) => console.error(`[AudioCapture/${source}] Start error:`, err))
    } else if (!enabled && isCapturing) {
      stop()
    }
  }, [enabled]) // eslint-disable-line react-hooks/exhaustive-deps

  // Cleanup on unmount
  useEffect(() => () => stop(), []) // eslint-disable-line react-hooks/exhaustive-deps

  return { isCapturing, isSpeechActive, start, stop }
}
