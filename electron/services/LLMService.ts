import { GoogleGenerativeAI, GenerativeModel } from "@google/generative-ai"
import fs from "fs"
import type { AppConfig } from "../config"
import type { ChatMessage } from "../../src/types"


const GROQ_ENDPOINT = "https://api.groq.com/openai/v1/chat/completions"

const GROQ_MODELS: string[] = [
  "openai/gpt-oss-120b",
  "llama-3.3-70b-versatile",
  "meta-llama/llama-4-scout-17b-16e-instruct",
  "llama-3.1-8b-instant",
]

const NVIDIA_ENDPOINT = "https://integrate.api.nvidia.com/v1/chat/completions"
const NVIDIA_VISION_MODEL = "nvidia/llama-3.2-nv-vision-11b-instruct"

const GEMINI_REST_BASE = "https://generativelanguage.googleapis.com/v1beta/models"

// Model cascade: PRIMARY → SECONDARY → Groq → TERTIARY
const GEMINI_PRIMARY = "gemini-2.5-flash"               // 20 RPD  — search REQUIRED, quality first
const GEMINI_SECONDARY = "gemini-3.1-flash-lite-preview"  // 500 RPD — no search, overflow absorber
const GEMINI_TERTIARY = "gemini-2.5-flash-lite"          // 20 RPD  — search enabled

// 429 intentionally excluded — handled by key rotation (not retry)
const RETRYABLE_STATUS = new Set([408, 425, 500, 502, 503, 504, 529])

/** Extract text from all non-thought parts in a Gemini SSE chunk */
function extractGeminiText(parsed: any): string {
  const parts: any[] = parsed?.candidates?.[0]?.content?.parts ?? []
  return parts
    .filter((p: any) => !p.thought)
    .map((p: any) => p.text ?? "")
    .join("")
}


interface OpenAIChatResponse {
  choices: Array<{ message: { content: string }; finish_reason: string }>
}

interface KeyState {
  key: string
  requestCount: number
}


export class LLMService {
  private geminiModels: Map<string, GenerativeModel> = new Map()
  private geminiKeys: KeyState[] = []
  private currentKeyIndex = 0
  private rotationRequests: number
  private groqApiKey: string | null = null
  private nvidiaApiKey: string | null = null

  constructor(config: AppConfig) {
    this.rotationRequests = config.geminiRotationRequests
    for (const key of config.geminiApiKeys) {
      this.geminiKeys.push({ key, requestCount: 0 })
      const genAI = new GoogleGenerativeAI(key)
      this.geminiModels.set(key, genAI.getGenerativeModel({ model: GEMINI_PRIMARY }))
    }
    console.log(`[LLM] Gemini ready — ${this.geminiKeys.length} key(s), rotate every ${this.rotationRequests} requests`)
    console.log(`[LLM] Cascade: ${GEMINI_PRIMARY}+Search(20RPD) → ${GEMINI_SECONDARY}(no-search,500RPD) → Groq(unlimited) → ${GEMINI_TERTIARY}+Search(20RPD)`)

    this.groqApiKey = config.groqApiKey
    if (this.groqApiKey) {
      console.log(`[LLM] Groq ready — cascade: ${GROQ_MODELS.join(" → ")}`)
    }

    this.nvidiaApiKey = config.nvidiaApiKey
    if (this.nvidiaApiKey) {
      console.log(`[LLM] NVIDIA ready — vision model: ${NVIDIA_VISION_MODEL}`)
    }

    if (this.geminiKeys.length === 0 && !this.groqApiKey) {
      throw new Error("No LLM provider configured. Set at least GEMINI_API_KEY or GEMINI_API_KEY_1.")
    }
  }

  private async tryAllGeminiKeys<T>(
    fn: (key: string) => Promise<T>,
    label: string
  ): Promise<T> {
    if (this.geminiKeys.length === 0) {
      throw new Error("No Gemini keys configured")
    }

    const startIdx = this.currentKeyIndex
    let keys429 = 0

    for (let i = 0; i < this.geminiKeys.length; i++) {
      const idx = (startIdx + i) % this.geminiKeys.length
      const keyState = this.geminiKeys[idx]

      try {
        // retryProvider handles transient errors but NOT 429
        const result = await this.retryProvider(
          () => fn(keyState.key),
          `${label}/key${idx + 1}`,
          2
        )

        // Success — advance rotation
        keyState.requestCount++
        if (keyState.requestCount >= this.rotationRequests) {
          keyState.requestCount = 0
          this.currentKeyIndex = (idx + 1) % this.geminiKeys.length
          console.log(`[LLM] Rotated to key ${this.currentKeyIndex + 1}/${this.geminiKeys.length} after ${this.rotationRequests} requests`)
        } else {
          this.currentKeyIndex = idx
        }
        return result
      } catch (err: any) {
        const status: number = err?.status ?? 0
        const msg: string = err?.message ?? ""
        const is429 = status === 429 || msg.includes("429") || msg.includes("Too Many Requests")

        if (is429) {
          keys429++
          this.currentKeyIndex = (idx + 1) % this.geminiKeys.length
          console.warn(`[LLM] ${label}/key${idx + 1} rate-limited (429) — rotating immediately to key ${this.currentKeyIndex + 1}`)
          continue  // Try next key right away, zero delay
        }

        // Non-429 error: rotating won't help, propagate up
        throw err
      }
    }

    // All keys hit 429
    const err: any = new Error(
      `All ${this.geminiKeys.length} Gemini key(s) rate-limited (429). Add more keys via NUM_API_KEYS or wait for quota reset.`
    )
    err.status = 429
    err.allKeys429 = true
    throw err
  }


  async generateText(messages: ChatMessage[]): Promise<string> {
    return this.routeTextRequest(messages)
  }

  async generateTextStream(
    messages: ChatMessage[],
    onChunk: (chunk: string) => void
  ): Promise<string> {
    return this.routeTextRequestStream(messages, onChunk)
  }

  async generateTextStreamWithImage(
    messages: ChatMessage[],
    imagePath: string | null,
    onChunk: (chunk: string) => void
  ): Promise<string> {
    if (imagePath) {
      console.log(`[LLM] generateTextStreamWithImage — sending image: ${imagePath.split(/[\\/]/).pop()}`)
      return this.routeTextRequestStreamWithImage(messages, imagePath, onChunk)
    }
    console.log("[LLM] generateTextStreamWithImage — text only (no image)")
    return this.routeTextRequestStream(messages, onChunk)
  }

  async analyzeImages(imagePaths: string[], prompt: string): Promise<string> {
    if (this.geminiKeys.length > 0) {
      try {
        return await this.tryAllGeminiKeys(async (key) => {
          const model = this.geminiModels.get(key)!
          const imageParts = await Promise.all(
            imagePaths.map(async (p) => ({
              inlineData: {
                data: (await fs.promises.readFile(p)).toString("base64"),
                mimeType: "image/png",
              },
            }))
          )
          const result = await model.generateContent([prompt, ...imageParts])
          return result.response.text()
        }, "Gemini/vision")
      } catch (err: any) {
        console.warn(`[LLM] Gemini vision failed: ${err?.message}`)
      }
    }

    // Fallback to NVIDIA if available
    if (this.nvidiaApiKey) {
      return this.analyzeImagesNvidia(imagePaths, prompt)
    }

    throw new Error("Image analysis failed — all Gemini keys exhausted and no NVIDIA key")
  }

  async analyzeAudio(base64: string, mimeType: string, prompt: string): Promise<string> {
    return this.tryAllGeminiKeys(async (key) => {
      const model = this.geminiModels.get(key)!
      const audioPart = { inlineData: { data: base64, mimeType } }
      const result = await model.generateContent([prompt, audioPart])
      return result.response.text()
    }, "Gemini/audio")
  }

  async testConnection(): Promise<{ success: boolean; error?: string }> {
    try {
      const testMsg: ChatMessage[] = [
        { role: "system", content: "Reply OK." },
        { role: "user", content: "Hello" },
      ]
      if (this.geminiKeys.length > 0) {
        await this.tryAllGeminiKeys(
          (key) => this.callGeminiREST(testMsg, GEMINI_PRIMARY, false, key),
          "Gemini/test"
        )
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

  getConfig(): { provider: string; model: string; keyCount: number } {
    if (this.geminiKeys.length > 0) {
      return { provider: "gemini", model: GEMINI_PRIMARY, keyCount: this.geminiKeys.length }
    }
    if (this.groqApiKey) {
      return { provider: "groq", model: GROQ_MODELS[0], keyCount: 0 }
    }
    return { provider: "unknown", model: "unknown", keyCount: 0 }
  }


  private async routeTextRequest(messages: ChatMessage[]): Promise<string> {
    if (this.geminiKeys.length > 0) {
      try {
        return await this.tryAllGeminiKeys(
          (key) => this.callGeminiREST(messages, GEMINI_PRIMARY, true, key),
          `Gemini/${GEMINI_PRIMARY}+Search`
        )
      } catch (err: any) {
        console.warn(`[LLM] Primary failed (${err?.message?.substring(0, 60)}) — trying 3.1 Flash Lite`)
      }

      try {
        return await this.tryAllGeminiKeys(
          (key) => this.callGeminiREST(messages, GEMINI_SECONDARY, false, key),
          `Gemini/${GEMINI_SECONDARY}`
        )
      } catch (err: any) {
        console.warn(`[LLM] Secondary failed — trying Groq`)
      }
    }

    if (this.groqApiKey) {
      for (const model of GROQ_MODELS) {
        try {
          return await this.retryProvider(
            () => this.callOpenAICompatible(GROQ_ENDPOINT, this.groqApiKey!, model, messages),
            `Groq/${model}`
          )
        } catch (err: any) {
          console.warn(`[LLM] Groq/${model} failed — next`)
        }
      }
    }

    if (this.geminiKeys.length > 0) {
      return this.tryAllGeminiKeys(
        (key) => this.callGeminiREST(messages, GEMINI_TERTIARY, true, key),
        `Gemini/${GEMINI_TERTIARY}+Search`
      )
    }

    throw new Error("All LLM providers exhausted — check API keys and rate limits")
  }


  private async routeTextRequestStream(
    messages: ChatMessage[],
    onChunk: (chunk: string) => void
  ): Promise<string> {
    if (this.geminiKeys.length > 0) {
      try {
        return await this.tryAllGeminiKeys(
          (key) => this.callGeminiRESTStream(messages, GEMINI_PRIMARY, true, key, onChunk),
          `Gemini/${GEMINI_PRIMARY}+Search/stream`
        )
      } catch (err: any) {
        console.warn(`[LLM] Primary stream failed (${err?.message?.substring(0, 60)}) — trying 3.1 Flash Lite`)
      }

      try {
        return await this.tryAllGeminiKeys(
          (key) => this.callGeminiRESTStream(messages, GEMINI_SECONDARY, false, key, onChunk),
          `Gemini/${GEMINI_SECONDARY}/stream`
        )
      } catch (err: any) {
        console.warn(`[LLM] Secondary stream failed — trying Groq`)
      }
    }

    if (this.groqApiKey) {
      for (const model of GROQ_MODELS) {
        try {
          return await this.callOpenAICompatibleStream(
            GROQ_ENDPOINT, this.groqApiKey!, model, messages, onChunk
          )
        } catch (err: any) {
          console.warn(`[LLM] Groq/${model} stream failed — next`)
        }
      }
    }

    if (this.geminiKeys.length > 0) {
      return this.tryAllGeminiKeys(
        (key) => this.callGeminiRESTStream(messages, GEMINI_TERTIARY, true, key, onChunk),
        `Gemini/${GEMINI_TERTIARY}+Search/stream`
      )
    }

    throw new Error("All LLM providers exhausted — check API keys and rate limits")
  }


  private async routeTextRequestStreamWithImage(
    messages: ChatMessage[],
    imagePath: string,
    onChunk: (chunk: string) => void
  ): Promise<string> {
    const base64Image = (await fs.promises.readFile(imagePath)).toString("base64")

    if (this.geminiKeys.length > 0) {
      try {
        return await this.tryAllGeminiKeys(
          (key) => this.callGeminiRESTStreamWithImage(messages, GEMINI_PRIMARY, true, key, base64Image, onChunk),
          `Gemini/${GEMINI_PRIMARY}+image+Search/stream`
        )
      } catch (err: any) {
        if (!err?.allKeys429) {
          console.warn(`[LLM] 2.5 Flash image+search failed — retrying without grounding`)
          try {
            return await this.tryAllGeminiKeys(
              (key) => this.callGeminiRESTStreamWithImage(messages, GEMINI_PRIMARY, false, key, base64Image, onChunk),
              `Gemini/${GEMINI_PRIMARY}+image(no-search)/stream`
            )
          } catch (err2: any) {
            console.warn(`[LLM] 2.5 Flash image (no search) failed — trying 3.1 Flash Lite`)
          }
        } else {
          console.warn(`[LLM] All keys 429 on primary image — trying 3.1 Flash Lite`)
        }
      }

      try {
        return await this.tryAllGeminiKeys(
          (key) => this.callGeminiRESTStreamWithImage(messages, GEMINI_SECONDARY, false, key, base64Image, onChunk),
          `Gemini/${GEMINI_SECONDARY}+image/stream`
        )
      } catch (err: any) {
        console.warn(`[LLM] Secondary image failed (${err?.message?.substring(0, 60)}) — trying NVIDIA`)
      }
    }

    if (this.nvidiaApiKey) {
      try {
        return await this.callNvidiaVisionStream(messages, base64Image, onChunk)
      } catch (err: any) {
        console.warn(`[LLM] NVIDIA vision failed: ${err?.message}`)
      }
    }

    console.warn("[LLM] All image providers exhausted — falling back to text-only")
    return this.routeTextRequestStream(messages, onChunk)
  }


  private async analyzeImagesNvidia(imagePaths: string[], prompt: string): Promise<string> {
    if (!this.nvidiaApiKey) throw new Error("NVIDIA API key not configured")

    const imageData = await fs.promises.readFile(imagePaths[0])
    const base64Image = imageData.toString("base64")

    const messages = [
      {
        role: "user",
        content: [
          { type: "text", text: prompt },
          { type: "image_url", image_url: { url: `data:image/png;base64,${base64Image}` } }
        ]
      }
    ]

    const resp = await this.withTimeout(
      fetch(NVIDIA_ENDPOINT, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.nvidiaApiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: NVIDIA_VISION_MODEL,
          messages,
          temperature: 0.2,
          max_tokens: 1024,
        }),
      }),
      60000,
      "NVIDIA/vision"
    )

    if (!resp.ok) {
      const body = await resp.text().catch(() => "")
      throw new Error(`NVIDIA HTTP ${resp.status}: ${body.slice(0, 300)}`)
    }

    const data: OpenAIChatResponse = await resp.json()
    return data.choices[0]?.message?.content ?? ""
  }

  private async callNvidiaVisionStream(
    messages: ChatMessage[],
    base64Image: string,
    onChunk: (chunk: string) => void
  ): Promise<string> {
    if (!this.nvidiaApiKey) throw new Error("NVIDIA API key not configured")

    // Build message with image
    const lastUserMsg = messages.filter(m => m.role === "user").pop()
    const systemMsg = messages.find(m => m.role === "system")?.content ?? ""

    const nvMessages = [
      ...(systemMsg ? [{ role: "system", content: systemMsg }] : []),
      {
        role: "user",
        content: [
          { type: "text", text: lastUserMsg?.content ?? "Describe this image" },
          { type: "image_url", image_url: { url: `data:image/png;base64,${base64Image}` } }
        ]
      }
    ]

    const resp = await this.withTimeout(
      fetch(NVIDIA_ENDPOINT, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.nvidiaApiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: NVIDIA_VISION_MODEL,
          messages: nvMessages,
          temperature: 0.7,
          stream: true,
        }),
      }),
      60000,
      "NVIDIA/vision/stream"
    )

    if (!resp.ok) {
      const body = await resp.text().catch(() => "")
      throw new Error(`NVIDIA HTTP ${resp.status}: ${body.slice(0, 300)}`)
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
        } catch { /* skip malformed */ }
      }
    }

    return fullText
  }


  private async callGeminiREST(
    messages: ChatMessage[],
    model: string,
    withGrounding: boolean,
    apiKey: string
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

    const url = `${GEMINI_REST_BASE}/${model}:generateContent?key=${apiKey}`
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
    const parts: any[] = data?.candidates?.[0]?.content?.parts ?? []
    const text = parts
      .filter((p: any) => !p.thought)
      .map((p: any) => p.text ?? "")
      .join("")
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


  private async callGeminiRESTStream(
    messages: ChatMessage[],
    model: string,
    withGrounding: boolean,
    apiKey: string,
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

    const url = `${GEMINI_REST_BASE}/${model}:streamGenerateContent?alt=sse&key=${apiKey}`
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
          const text = extractGeminiText(parsed)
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

  private async callGeminiRESTStreamWithImage(
    messages: ChatMessage[],
    model: string,
    withGrounding: boolean,
    apiKey: string,
    base64Image: string,
    onChunk: (chunk: string) => void
  ): Promise<string> {
    const sysMsg = messages.find((m) => m.role === "system")?.content ?? ""
    const turns = messages.filter((m) => m.role !== "system")

    // Build contents with image in last user message
    const contents = turns.map((m, i) => {
      const isLastUser = m.role === "user" && i === turns.length - 1
      if (isLastUser) {
        return {
          role: "user",
          parts: [
            { text: m.content },
            { inlineData: { mimeType: "image/png", data: base64Image } }
          ],
        }
      }
      return {
        role: m.role === "assistant" ? "model" : "user",
        parts: [{ text: m.content }],
      }
    })

    const body: Record<string, unknown> = {
      contents,
    }
    if (sysMsg) body.system_instruction = { parts: [{ text: sysMsg }] }
    if (withGrounding) body.tools = [{ google_search: {} }]

    const url = `${GEMINI_REST_BASE}/${model}:streamGenerateContent?alt=sse&key=${apiKey}`
    const resp = await this.withTimeout(
      fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
      60000,
      `Gemini/${model}/stream+image`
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
          const text = extractGeminiText(parsed)
          if (text) {
            fullText += text
            onChunk(text)
          }
        } catch { /* skip */ }
      }
    }

    if (!fullText) throw new Error("Gemini image stream returned empty response")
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
