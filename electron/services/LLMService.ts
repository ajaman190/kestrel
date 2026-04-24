// ─── LLMService: Gemini (text+multimodal) + Groq (text cascade) ──────────────

import { GoogleGenerativeAI, GenerativeModel } from "@google/generative-ai"
import fs from "fs"
import type { AppConfig } from "../config"
import type { ChatMessage } from "../../src/types"

// ─── Provider constants ───────────────────────────────────────────────────────

const GROQ_ENDPOINT = "https://api.groq.com/openai/v1/chat/completions"

const GROQ_MODELS: string[] = [
  "openai/gpt-oss-120b",
  "llama-3.3-70b-versatile",
  "meta-llama/llama-4-scout-17b-16e-instruct",
  "llama-3.1-8b-instant",
]

const GEMINI_REST_BASE = "https://generativelanguage.googleapis.com/v1beta/models"
const GEMINI_GROUNDED_MODEL = "gemini-2.5-flash-lite"
const GEMINI_MODEL = "gemini-2.5-flash"

const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504, 529])

// ─── Types ────────────────────────────────────────────────────────────────────

interface OpenAIChatResponse {
  choices: Array<{ message: { content: string }; finish_reason: string }>
}

// ─── Class ────────────────────────────────────────────────────────────────────

export class LLMService {
  private geminiModel: GenerativeModel | null = null
  private geminiApiKey: string | null = null
  private groqApiKey: string | null = null

  constructor(config: AppConfig) {
    // Gemini — PRIMARY text (grounded) + ALL multimodal
    this.geminiApiKey = config.geminiApiKey
    const genAI = new GoogleGenerativeAI(config.geminiApiKey)
    this.geminiModel = genAI.getGenerativeModel({ model: GEMINI_MODEL })
    console.log(`[LLM] Gemini ready — text: ${GEMINI_GROUNDED_MODEL}+Search, multimodal: ${GEMINI_MODEL}`)

    // Groq — FALLBACK text
    this.groqApiKey = config.groqApiKey
    if (this.groqApiKey) {
      console.log(`[LLM] Groq ready — cascade: ${GROQ_MODELS.join(" → ")}`)
    }

    if (!this.geminiApiKey && !this.groqApiKey) {
      throw new Error("No LLM provider configured. Set at least GEMINI_API_KEY.")
    }
  }

  // ─── Public API ─────────────────────────────────────────────────────────────

  /** Text generation via full provider waterfall */
  async generateText(messages: ChatMessage[]): Promise<string> {
    return this.routeTextRequest(messages)
  }

  /** Streaming text generation — calls onChunk for each piece, returns full text */
  async generateTextStream(
    messages: ChatMessage[],
    onChunk: (chunk: string) => void
  ): Promise<string> {
    return this.routeTextRequestStream(messages, onChunk)
  }

  /** Analyze images via Gemini multimodal (always Gemini) */
  async analyzeImages(imagePaths: string[], prompt: string): Promise<string> {
    if (!this.geminiModel) throw new Error("Image analysis requires Gemini")

    const imageParts = await Promise.all(
      imagePaths.map(async (p) => ({
        inlineData: {
          data: (await fs.promises.readFile(p)).toString("base64"),
          mimeType: "image/png",
        },
      }))
    )

    const result = await this.retryProvider(
      () => this.geminiModel!.generateContent([prompt, ...imageParts]),
      "Gemini/vision",
      4
    )
    return result.response.text()
  }

  /** Analyze audio via Gemini multimodal */
  async analyzeAudio(base64: string, mimeType: string, prompt: string): Promise<string> {
    if (!this.geminiModel) throw new Error("Audio analysis requires Gemini")

    const audioPart = { inlineData: { data: base64, mimeType } }
    const result = await this.retryProvider(
      () => this.geminiModel!.generateContent([prompt, audioPart]),
      "Gemini/audio",
      4
    )
    return result.response.text()
  }

  /** Test connectivity with primary provider */
  async testConnection(): Promise<{ success: boolean; error?: string }> {
    try {
      const testMsg: ChatMessage[] = [
        { role: "system", content: "Reply OK." },
        { role: "user", content: "Hello" },
      ]
      if (this.geminiApiKey) {
        await this.callGeminiREST(testMsg, GEMINI_GROUNDED_MODEL, false)
        return { success: true }
      }
      if (this.groqApiKey) {
        await this.callOpenAICompatible(GROQ_ENDPOINT, this.groqApiKey, GROQ_MODELS[0], testMsg)
        return { success: true }
      }
      return { success: false, error: "No provider configured" }
    } catch (error: any) {
      return { success: false, error: error.message }
    }
  }

  /** Current provider info */
  getConfig(): { provider: string; model: string } {
    if (this.geminiApiKey) return { provider: "gemini", model: GEMINI_GROUNDED_MODEL }
    if (this.groqApiKey) return { provider: "groq", model: GROQ_MODELS[0] }
    return { provider: "unknown", model: "unknown" }
  }

  // ─── Provider Waterfall ─────────────────────────────────────────────────────

  private async routeTextRequest(messages: ChatMessage[]): Promise<string> {
    // 1. Gemini grounded (Google Search)
    if (this.geminiApiKey) {
      try {
        return await this.retryProvider(
          () => this.callGeminiREST(messages, GEMINI_GROUNDED_MODEL, true),
          `Gemini/${GEMINI_GROUNDED_MODEL}+Search`,
          3
        )
      } catch (err: any) {
        console.warn(`[LLM] Gemini grounded failed (${err?.status ?? err?.message}) — trying Groq`)
      }
    }

    // 2-5. Groq cascade
    if (this.groqApiKey) {
      for (const model of GROQ_MODELS) {
        try {
          return await this.retryProvider(
            () => this.callOpenAICompatible(GROQ_ENDPOINT, this.groqApiKey!, model, messages),
            `Groq/${model}`
          )
        } catch (err: any) {
          console.warn(`[LLM] Groq/${model} failed (${err?.status ?? err?.message}) — next`)
        }
      }
    }

    // 6. Gemini plain (last resort)
    if (this.geminiApiKey) {
      return await this.retryProvider(
        () => this.callGeminiREST(messages, GEMINI_MODEL, false),
        `Gemini/${GEMINI_MODEL}`,
        4
      )
    }

    throw new Error("All LLM providers exhausted — check API keys and rate limits")
  }

  // ─── Streaming Waterfall ────────────────────────────────────────────────────

  private async routeTextRequestStream(
    messages: ChatMessage[],
    onChunk: (chunk: string) => void
  ): Promise<string> {
    // 1. Gemini grounded streaming
    if (this.geminiApiKey) {
      try {
        return await this.callGeminiRESTStream(messages, GEMINI_GROUNDED_MODEL, true, onChunk)
      } catch (err: any) {
        console.warn(`[LLM] Gemini stream failed (${err?.status ?? err?.message}) — trying Groq`)
      }
    }

    // 2-5. Groq cascade streaming
    if (this.groqApiKey) {
      for (const model of GROQ_MODELS) {
        try {
          return await this.callOpenAICompatibleStream(
            GROQ_ENDPOINT, this.groqApiKey!, model, messages, onChunk
          )
        } catch (err: any) {
          console.warn(`[LLM] Groq/${model} stream failed (${err?.status ?? err?.message}) — next`)
        }
      }
    }

    // 6. Gemini plain streaming (last resort)
    if (this.geminiApiKey) {
      return await this.callGeminiRESTStream(messages, GEMINI_MODEL, false, onChunk)
    }

    throw new Error("All LLM providers exhausted — check API keys and rate limits")
  }

  // ─── Provider Calls ─────────────────────────────────────────────────────────

  private async callGeminiREST(
    messages: ChatMessage[],
    model: string,
    withGrounding: boolean
  ): Promise<string> {
    const sysMsg = messages.find((m) => m.role === "system")?.content ?? ""
    const turns = messages.filter((m) => m.role !== "system")

    const body: Record<string, unknown> = {
      contents: turns.map((m) => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: [{ text: m.content }],
      })),
    }
    if (sysMsg) body.system_instruction = { parts: [{ text: sysMsg }] }
    if (withGrounding) body.tools = [{ google_search: {} }]

    const url = `${GEMINI_REST_BASE}/${model}:generateContent?key=${this.geminiApiKey}`
    const resp = await this.withTimeout(
      fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
      30000,
      `Gemini/${model}`
    )

    if (!resp.ok) {
      const errBody = await resp.text().catch((): string => "")
      const err: any = new Error(`Gemini HTTP ${resp.status}: ${errBody.slice(0, 300)}`)
      err.status = resp.status
      throw err
    }

    const data: any = await resp.json()
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text ?? ""
    if (!text) throw new Error("Gemini REST returned empty response")
    return text
  }

  private async callOpenAICompatible(
    endpoint: string,
    apiKey: string,
    model: string,
    messages: ChatMessage[]
  ): Promise<string> {
    const resp = await this.withTimeout(
      fetch(endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ model, messages, temperature: 0.7 }),
      }),
      30000,
      model
    )
    if (!resp.ok) {
      const body = await resp.text().catch((): string => "")
      const err: any = new Error(`HTTP ${resp.status}: ${body.slice(0, 300)}`)
      err.status = resp.status
      err.retryAfter = resp.headers.get("retry-after")
      throw err
    }
    const data: OpenAIChatResponse = await resp.json()
    return data.choices[0]?.message?.content ?? ""
  }

  // ─── Streaming Provider Calls ────────────────────────────────────────────────

  private async callGeminiRESTStream(
    messages: ChatMessage[],
    model: string,
    withGrounding: boolean,
    onChunk: (chunk: string) => void
  ): Promise<string> {
    const sysMsg = messages.find((m) => m.role === "system")?.content ?? ""
    const turns = messages.filter((m) => m.role !== "system")

    const body: Record<string, unknown> = {
      contents: turns.map((m) => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: [{ text: m.content }],
      })),
    }
    if (sysMsg) body.system_instruction = { parts: [{ text: sysMsg }] }
    if (withGrounding) body.tools = [{ google_search: {} }]

    const url = `${GEMINI_REST_BASE}/${model}:streamGenerateContent?alt=sse&key=${this.geminiApiKey}`
    const resp = await this.withTimeout(
      fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
      60000,
      `Gemini/${model}/stream`
    )

    if (!resp.ok) {
      const errBody = await resp.text().catch((): string => "")
      const err: any = new Error(`Gemini HTTP ${resp.status}: ${errBody.slice(0, 300)}`)
      err.status = resp.status
      throw err
    }

    let fullText = ""
    const reader = resp.body!.getReader()
    const decoder = new TextDecoder()
    let buffer = ""

    while (true) {
      const { done, value } = await reader.read()
      if (done) break

      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split("\n")
      buffer = lines.pop() ?? ""

      for (const line of lines) {
        if (!line.startsWith("data: ")) continue
        const jsonStr = line.slice(6).trim()
        if (!jsonStr || jsonStr === "[DONE]") continue
        try {
          const parsed = JSON.parse(jsonStr)
          const text = parsed?.candidates?.[0]?.content?.parts?.[0]?.text ?? ""
          if (text) {
            fullText += text
            onChunk(text)
          }
        } catch { /* skip malformed JSON lines */ }
      }
    }

    if (!fullText) throw new Error("Gemini stream returned empty response")
    return fullText
  }

  private async callOpenAICompatibleStream(
    endpoint: string,
    apiKey: string,
    model: string,
    messages: ChatMessage[],
    onChunk: (chunk: string) => void
  ): Promise<string> {
    const resp = await this.withTimeout(
      fetch(endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ model, messages, temperature: 0.7, stream: true }),
      }),
      60000,
      `${model}/stream`
    )

    if (!resp.ok) {
      const body = await resp.text().catch((): string => "")
      const err: any = new Error(`HTTP ${resp.status}: ${body.slice(0, 300)}`)
      err.status = resp.status
      throw err
    }

    let fullText = ""
    const reader = resp.body!.getReader()
    const decoder = new TextDecoder()
    let buffer = ""

    while (true) {
      const { done, value } = await reader.read()
      if (done) break

      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split("\n")
      buffer = lines.pop() ?? ""

      for (const line of lines) {
        if (!line.startsWith("data: ")) continue
        const jsonStr = line.slice(6).trim()
        if (!jsonStr || jsonStr === "[DONE]") continue
        try {
          const parsed = JSON.parse(jsonStr)
          const text = parsed?.choices?.[0]?.delta?.content ?? ""
          if (text) {
            fullText += text
            onChunk(text)
          }
        } catch { /* skip malformed JSON lines */ }
      }
    }

    if (!fullText) throw new Error("Stream returned empty response")
    return fullText
  }

  // ─── Retry & Timeout ───────────────────────────────────────────────────────

  private async retryProvider<T>(fn: () => Promise<T>, label: string, maxRetries = 3): Promise<T> {
    let lastError: unknown
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        return await fn()
      } catch (err: any) {
        lastError = err
        const status: number = err?.status ?? 0
        const msg: string = err?.message ?? ""
        const isRetryable =
          RETRYABLE_STATUS.has(status) ||
          msg.includes("503") || msg.includes("overloaded") ||
          msg.includes("429") || msg.includes("Too Many Requests") ||
          msg.includes("ECONNRESET") || msg.includes("ETIMEDOUT") ||
          msg.includes("timed out")
        if (!isRetryable || attempt === maxRetries) break
        const retryAfterMs = err?.retryAfter ? Number(err.retryAfter) * 1000 : 0
        const delay = retryAfterMs || Math.min(1000 * 2 ** attempt + Math.random() * 400, 16000)
        console.warn(`[LLM] ${label} retry ${attempt + 1}/${maxRetries} in ${Math.round(delay)}ms`)
        await new Promise((res) => setTimeout(res, delay))
      }
    }
    throw lastError
  }

  private async withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
    let timeoutId: NodeJS.Timeout
    const timeout = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(() => {
        const err: any = new Error(`${label} timed out after ${ms}ms`)
        err.status = 408
        reject(err)
      }, ms)
    })
    try {
      return await Promise.race([promise, timeout])
    } finally {
      clearTimeout(timeoutId!)
    }
  }
}
