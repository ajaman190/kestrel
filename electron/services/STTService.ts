// ─── STTService: Deepgram Nova-3 (primary) + AssemblyAI Universal-2 (fallback)

import type { AppConfig } from "../config"

const DEEPGRAM_API_URL = "https://api.deepgram.com/v1/listen"
const ASSEMBLYAI_BASE = "https://api.assemblyai.com"
const RETRYABLE_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504, 529])

// ─── Response Types ───────────────────────────────────────────────────────────

interface DeepgramResponse {
  results?: { channels?: Array<{ alternatives?: Array<{ transcript?: string }> }> }
  error?: string
  message?: string
}

interface AssemblyUploadResponse { upload_url: string }

interface AssemblyTranscript {
  id: string
  status: "queued" | "processing" | "completed" | "error"
  text?: string
  error?: string
}

// ─── Class ────────────────────────────────────────────────────────────────────

export class STTService {
  private readonly deepgramKey: string | null
  private readonly assemblyAiKey: string | null

  constructor(config: AppConfig) {
    this.deepgramKey = config.deepgramApiKey
    this.assemblyAiKey = config.assemblyAiApiKey

    if (this.deepgramKey) console.log("[STT] Deepgram Nova-3 ready (primary)")
    if (this.assemblyAiKey) console.log("[STT] AssemblyAI Universal-2 ready (fallback)")
    if (!this.deepgramKey && !this.assemblyAiKey) {
      console.error("[STT] ⚠ No STT API keys found! Add DEEPGRAM_API_KEY to .env")
    }
  }

  // ─── Public API ─────────────────────────────────────────────────────────────

  async transcribeBase64(base64Data: string, mimeType = "audio/webm"): Promise<string> {
    if (!base64Data || base64Data.length === 0) return ""
    const buffer = Buffer.from(base64Data, "base64")
    return this.route(buffer, mimeType)
  }

  async transcribeFile(filePath: string): Promise<string> {
    const fs = await import("fs")
    const buffer = await fs.promises.readFile(filePath)
    const ext = filePath.split(".").pop()?.toLowerCase() || "wav"
    const mimeMap: Record<string, string> = {
      wav: "audio/wav", mp3: "audio/mpeg", webm: "audio/webm",
      ogg: "audio/ogg", m4a: "audio/mp4", flac: "audio/flac",
    }
    return this.route(buffer, mimeMap[ext] || "audio/wav")
  }

  isAvailable(): boolean {
    return !!(this.deepgramKey || this.assemblyAiKey)
  }

  // ─── Routing: Deepgram → AssemblyAI ─────────────────────────────────────────

  private async route(buffer: Buffer, mimeType: string): Promise<string> {
    if (buffer.length < 512) {
      console.warn(`[STT] Buffer too small (${buffer.length} bytes) — skipping`)
      return ""
    }

    const ct = this.normalizeContentType(mimeType)

    // Primary: Deepgram (up to 3 attempts)
    if (this.deepgramKey) {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          return await this.deepgram(buffer, ct)
        } catch (err: any) {
          const isRetryable = this.isRetryableError(err)
          console.warn(`[STT/Deepgram] Attempt ${attempt + 1}/3 failed: ${err.message}${isRetryable ? " — will retry" : ""}`)
          if (!isRetryable || attempt === 2) break
          await this.backoff(attempt, err)
        }
      }
      console.warn("[STT] Deepgram exhausted — switching to AssemblyAI")
    }

    // Fallback: AssemblyAI (up to 2 attempts)
    if (this.assemblyAiKey) {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          return await this.assemblyAI(buffer, ct)
        } catch (err: any) {
          const isRetryable = this.isRetryableError(err)
          console.warn(`[STT/AssemblyAI] Attempt ${attempt + 1}/2 failed: ${err.message}`)
          if (!isRetryable || attempt === 1) break
          await this.backoff(attempt, err)
        }
      }
    }

    throw new Error("All STT providers failed. Check DEEPGRAM_API_KEY / ASSEMBLYAI_API_KEY in .env")
  }

  // ─── Deepgram Nova-3 ───────────────────────────────────────────────────────

  private async deepgram(buffer: Buffer, contentType: string): Promise<string> {
    const params = new URLSearchParams({
      model: "nova-3",
      smart_format: "true",
      punctuate: "true",
      language: "en",
      filler_words: "false",
    })

    const t0 = Date.now()
    console.log(`[STT/Deepgram] → ${buffer.length} bytes (${contentType})`)

    const res = await fetch(`${DEEPGRAM_API_URL}?${params}`, {
      method: "POST",
      headers: {
        Authorization: `Token ${this.deepgramKey}`,
        "Content-Type": contentType,
      },
      body: new Uint8Array(buffer),
      signal: AbortSignal.timeout(30_000),
    })

    if (!res.ok) {
      const body = await res.text().catch(() => "")
      const retryAfter = res.headers.get("Retry-After")
      const err: any = new Error(`Deepgram HTTP ${res.status}: ${body.substring(0, 200)}`)
      err.status = res.status
      err.retryAfter = retryAfter ? parseInt(retryAfter) * 1000 : null
      throw err
    }

    const data = (await res.json()) as DeepgramResponse
    if (data.error) {
      throw Object.assign(new Error(`Deepgram API: ${data.error} — ${data.message ?? ""}`), { status: 0 })
    }

    const transcript = data.results?.channels?.[0]?.alternatives?.[0]?.transcript ?? ""
    console.log(`[STT/Deepgram] ✓ ${Date.now() - t0}ms — "${transcript.substring(0, 100)}"`)
    return transcript
  }

  // ─── AssemblyAI Universal-2 ─────────────────────────────────────────────────

  private async assemblyAI(buffer: Buffer, contentType: string): Promise<string> {
    const headers: Record<string, string> = { Authorization: this.assemblyAiKey! }
    const t0 = Date.now()

    // Step 1: Upload raw audio
    console.log(`[STT/AssemblyAI] Uploading ${buffer.length} bytes…`)
    const uploadRes = await fetch(`${ASSEMBLYAI_BASE}/v2/upload`, {
      method: "POST",
      headers: { ...headers, "Content-Type": contentType },
      body: new Uint8Array(buffer),
      signal: AbortSignal.timeout(30_000),
    })
    if (!uploadRes.ok) {
      const body = await uploadRes.text().catch(() => "")
      const err: any = new Error(`AssemblyAI upload HTTP ${uploadRes.status}: ${body.substring(0, 200)}`)
      err.status = uploadRes.status
      throw err
    }
    const { upload_url } = (await uploadRes.json()) as AssemblyUploadResponse

    // Step 2: Submit transcription job
    const submitRes = await fetch(`${ASSEMBLYAI_BASE}/v2/transcript`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        audio_url: upload_url,
        speech_models: ["universal-2"],
        language_code: "en",
        punctuate: true,
        format_text: true,
      }),
      signal: AbortSignal.timeout(15_000),
    })
    if (!submitRes.ok) {
      const body = await submitRes.text().catch(() => "")
      const err: any = new Error(`AssemblyAI submit HTTP ${submitRes.status}: ${body.substring(0, 200)}`)
      err.status = submitRes.status
      throw err
    }
    const { id } = (await submitRes.json()) as AssemblyTranscript
    console.log(`[STT/AssemblyAI] Job ${id} submitted — polling…`)

    // Step 3: Poll until completed (max 120s)
    for (let i = 0; i < 60; i++) {
      await this.sleep(2000)
      const pollRes = await fetch(`${ASSEMBLYAI_BASE}/v2/transcript/${id}`, {
        headers,
        signal: AbortSignal.timeout(10_000),
      }).catch((): null => null)

      if (!pollRes || !pollRes.ok) continue

      const poll = (await pollRes.json()) as AssemblyTranscript
      if (poll.status === "completed") {
        console.log(`[STT/AssemblyAI] ✓ ${Date.now() - t0}ms — "${poll.text?.substring(0, 100)}"`)
        return poll.text ?? ""
      }
      if (poll.status === "error") {
        const err: any = new Error(`AssemblyAI job error: ${poll.error}`)
        err.status = 0
        throw err
      }
    }
    throw Object.assign(new Error("AssemblyAI timed out after 120s"), { status: 504 })
  }

  // ─── Utilities ──────────────────────────────────────────────────────────────

  private isRetryableError(err: any): boolean {
    if (err.name === "TimeoutError" || err.name === "AbortError") return true
    if (err.name === "TypeError" && err.message?.includes("fetch")) return true
    if (typeof err.status === "number" && err.status > 0) return RETRYABLE_STATUSES.has(err.status)
    return true
  }

  private async backoff(attempt: number, err?: any): Promise<void> {
    const retryAfterMs: number = err?.retryAfter ?? 0
    const backoffMs = Math.min(1000 * Math.pow(2, attempt), 8000)
    const jitterMs = Math.random() * 300
    const delay = retryAfterMs > 0 ? retryAfterMs : backoffMs + jitterMs
    await this.sleep(delay)
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((r) => setTimeout(r, ms))
  }

  private normalizeContentType(mimeType: string): string {
    return mimeType.split(";")[0].trim()
  }
}
