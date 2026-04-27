// ─── AssistantService: mode logic + orchestration ─────────────────────────────

import type { LLMService } from "./LLMService"
import type { STTService } from "./STTService"
import type { CaptureService } from "./CaptureService"
import type { ContextManager } from "./ContextManager"
import type { SettingsService } from "./SettingsService"
import { EVENTS } from "../config"

type Mode = "autopilot" | "chat"
type InputToggle = "screen" | "systemAudio" | "mic"
type InputToggles = Record<InputToggle, boolean>

export class AssistantService {
  private mode: Mode = "chat"
  private toggles: InputToggles = { screen: true, systemAudio: false, mic: false }
  private isProcessing = false

  constructor(
    private llm: LLMService,
    private stt: STTService,
    private capture: CaptureService,
    private context: ContextManager,
    private emit: (event: string, data?: any) => void,
    private settings: SettingsService
  ) { }

  // ─── Mode ───────────────────────────────────────────────────────────────────

  setMode(mode: Mode): void {
    this.mode = mode
    console.log(`[Assistant] Mode → ${mode}`)

    // Mode-aware toggle presets:
    // Autopilot: enable speaker (listen to questions), disable mic
    // Chat: disable both (user types, no audio by default)
    if (mode === "autopilot") {
      this.toggles = { screen: true, systemAudio: true, mic: false }
    } else {
      this.toggles = { screen: true, systemAudio: false, mic: false }
    }

    this.emit(EVENTS.MODE_CHANGED, mode)
    this.emit(EVENTS.TOGGLES_CHANGED, { ...this.toggles })
    console.log(`[Assistant] Toggles auto-set for ${mode}:`, this.toggles)
  }

  getMode(): Mode {
    return this.mode
  }

  // ─── Toggles ────────────────────────────────────────────────────────────────

  setToggle(input: InputToggle, enabled: boolean): InputToggles {
    this.toggles[input] = enabled
    console.log(`[Assistant] Toggle ${input} → ${enabled}`)
    this.emit(EVENTS.TOGGLES_CHANGED, { ...this.toggles })

    return { ...this.toggles }
  }

  getToggles(): InputToggles {
    return { ...this.toggles }
  }

  // ─── Speech Detected (from renderer VAD) ────────────────────────────────────

  async onSpeechDetected(base64: string, mimeType: string, source: "system_audio" | "mic"): Promise<void> {
    if (!this.stt.isAvailable()) {
      console.warn("[Assistant] STT not available — skipping")
      return
    }

    try {
      const transcription = await this.stt.transcribeBase64(base64, mimeType)
      if (!transcription.trim()) return

      if (source === "system_audio") {
        this.context.addHeard(transcription)
        this.emit(EVENTS.TRANSCRIPTION, { text: transcription, source: "system_audio" })

        // In autopilot mode: auto-respond
        if (this.mode === "autopilot") {
          await this.generateAutopilotResponse(transcription)
        }
        // In chat mode: just added to context, no auto-response
      } else if (source === "mic") {
        this.context.addSaid(transcription)
        this.emit(EVENTS.TRANSCRIPTION, { text: transcription, source: "mic" })

        // In chat mode with mic: treat as user message
        if (this.mode === "chat") {
          await this.onUserMessage(transcription)
        }
        // In autopilot with mic: just context (AI knows what you said)
      }
    } catch (error: any) {
      console.error(`[Assistant] Speech processing error:`, error.message)
      this.emit(EVENTS.RESPONSE_ERROR, error.message)
    }
  }

  // ─── User Message (Chat mode) ──────────────────────────────────────────────

  async onUserMessage(message: string): Promise<void> {
    if (this.isProcessing) {
      console.warn("[Assistant] Already processing — skipping")
      return
    }

    this.isProcessing = true
    this.emit(EVENTS.RESPONSE_START)

    try {
      const priorContext = this.settings.getPriorContext()
      const latestImagePath = this.toggles.screen
        ? this.capture.getScreenshotPaths().slice(-1)[0] ?? null
        : null
      // When sending image directly, don't also inject redundant text description
      const screenContext = (latestImagePath || !this.toggles.screen) ? null : this.context.getLatestSeen()
      // Build prompt BEFORE adding to context — prevents duplicate user message
      const messages = this.context.buildChatPrompt(message, screenContext ?? undefined, priorContext || undefined)
      this.context.addChatUser(message)

      console.log(`[Assistant] Chat sending — msg: "${message.substring(0, 60)}"${latestImagePath ? " + screenshot" : ""}`)

      // Send image directly to model when available
      const response = await this.llm.generateTextStreamWithImage(messages, latestImagePath, (chunk) => {
        this.emit(EVENTS.RESPONSE_CHUNK, chunk)
      })

      this.context.addChatAI(response)
      this.emit(EVENTS.RESPONSE_COMPLETE, { content: response, role: "ai" })
    } catch (error: any) {
      console.error("[Assistant] Chat error:", error.message)
      this.emit(EVENTS.RESPONSE_ERROR, error.message)
    } finally {
      this.isProcessing = false
    }
  }

  // ─── Screenshot Taken ──────────────────────────────────────────────────────

  async onScreenshotTaken(screenshotPath: string): Promise<void> {
    if (!this.toggles.screen) return
    // Image will be sent directly to LLM on next request (both chat + autopilot)
    // No pre-analysis needed — saves API calls
    console.log(`[Assistant] Screenshot captured for direct LLM injection: ${screenshotPath}`)
  }

  // ─── Manual Trigger (Ctrl+Enter) ───────────────────────────────────────────

  async onManualTrigger(): Promise<void> {
    if (this.isProcessing) return

    if (this.mode === "chat") {
      // Process latest screenshots
      const paths = this.capture.getScreenshotPaths()
      if (paths.length === 0) {
        this.emit(EVENTS.RESPONSE_ERROR, "No screenshots to process. Take a screenshot first (Ctrl+H).")
        return
      }

      this.isProcessing = true
      this.emit(EVENTS.RESPONSE_START)

      try {
        const priorContext = this.settings.getPriorContext()
        const latestImagePath = paths[paths.length - 1]
        // Image goes directly — no pre-analyzed text description needed
        const messages = this.context.buildChatPrompt(
          "Analyze what's visible on my screen and help me with it.",
          undefined,
          priorContext || undefined
        )
        const response = await this.llm.generateTextStreamWithImage(messages, latestImagePath, (chunk) => {
          this.emit(EVENTS.RESPONSE_CHUNK, chunk)
        })
        this.context.addChatAI(response)
        this.emit(EVENTS.RESPONSE_COMPLETE, { content: response, role: "ai" })
      } catch (error: any) {
        this.emit(EVENTS.RESPONSE_ERROR, error.message)
      } finally {
        this.isProcessing = false
      }
    } else {
      // Autopilot: force-generate from current context
      try {
        const recentHeard = this.context.getRecentByType("heard", 60_000) // last minute
        const latestHeard = recentHeard.length > 0
          ? recentHeard[recentHeard.length - 1].content
          : "No recent audio. Provide a general helpful response based on what's visible on screen."

        await this.generateAutopilotResponse(latestHeard)
      } catch (error: any) {
        this.emit(EVENTS.RESPONSE_ERROR, error.message)
        this.isProcessing = false
      }
    }
  }

  // ─── Reset ──────────────────────────────────────────────────────────────────

  reset(): void {
    this.context.clear()
    this.capture.clearScreenshots()
    this.isProcessing = false
    console.log("[Assistant] Reset complete")
  }

  clearContext(): void {
    this.context.clear()
    this.isProcessing = false
  }

  dispose(): void { }

  // ─── Private ────────────────────────────────────────────────────────────────

  private async generateAutopilotResponse(latestHeard: string): Promise<void> {
    if (this.isProcessing) {
      // Skip — previous response still streaming. Context is accumulated,
      // so the NEXT trigger will include everything we've heard.
      console.warn("[Assistant] Autopilot: already processing — skipping this trigger")
      return
    }

    this.isProcessing = true
    this.emit(EVENTS.RESPONSE_START)

    try {
      const priorContext = this.settings.getPriorContext()

      // Send latest screenshot image DIRECTLY to model (no separate analyzeImages call)
      const latestImagePath = this.toggles.screen
        ? this.capture.getScreenshotPaths().slice(-1)[0] ?? null
        : null

      const messages = this.context.buildAutopilotPrompt(latestHeard, undefined, priorContext || undefined)

      console.log(`[Assistant] Autopilot generating — heard: "${latestHeard.substring(0, 60)}…"${latestImagePath ? " + screenshot" : ""}`)

      const response = await this.llm.generateTextStreamWithImage(messages, latestImagePath, (chunk) => {
        this.emit(EVENTS.RESPONSE_CHUNK, chunk)
      })

      this.context.addChatAI(response)
      this.emit(EVENTS.RESPONSE_COMPLETE, { content: response, role: "ai" })
      console.log(`[Assistant] Autopilot response: "${response.substring(0, 80)}…"`)
    } catch (error: any) {
      console.error("[Assistant] Autopilot error:", error.message)
      this.emit(EVENTS.RESPONSE_ERROR, error.message)
    } finally {
      this.isProcessing = false
    }
  }

}
