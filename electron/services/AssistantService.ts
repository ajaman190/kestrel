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
  ) {}

  // ─── Mode ───────────────────────────────────────────────────────────────────

  setMode(mode: Mode): void {
    this.mode = mode
    console.log(`[Assistant] Mode → ${mode}`)
    this.emit(EVENTS.MODE_CHANGED, mode)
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
    this.context.addChatUser(message)
    this.emit(EVENTS.RESPONSE_START)

    try {
      const priorContext = this.settings.getPriorContext()
      const screenContext = this.toggles.screen ? this.context.getLatestSeen() : null
      const messages = this.context.buildChatPrompt(message, screenContext ?? undefined, priorContext || undefined)
      const response = await this.llm.generateTextStream(messages, (chunk) => {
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

    try {
      // Analyze screenshot with Gemini vision
      const description = await this.llm.analyzeImages(
        [screenshotPath],
        "Describe what's visible on this screen in 1-2 concise sentences. Focus on the main content (code, document, application, website, etc)."
      )
      this.context.addSeen(description)
      console.log(`[Assistant] Screen context: "${description.substring(0, 80)}…"`)

      // In chat mode: if this was triggered manually (Ctrl+H), auto-analyze
      if (this.mode === "chat" && !this.isProcessing) {
        // Just add to context — user will ask about it if they want
      }
    } catch (error: any) {
      console.error("[Assistant] Screenshot analysis error:", error.message)
    }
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
        const screenContext = this.context.getLatestSeen()
        const messages = this.context.buildChatPrompt(
          "Analyze what's visible on my screen and help me with it.",
          screenContext ?? undefined,
          priorContext || undefined
        )
        const response = await this.llm.generateTextStream(messages, (chunk) => {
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
      this.isProcessing = true
      this.emit(EVENTS.RESPONSE_START)
      try {
        const recentHeard = this.context.getRecentByType("heard", 60_000) // last minute
        const latestHeard = recentHeard.length > 0
          ? recentHeard[recentHeard.length - 1].content
          : "No recent audio. Provide a general helpful response based on what's visible on screen."

        await this.generateAutopilotResponse(latestHeard)
      } catch (error: any) {
        this.emit(EVENTS.RESPONSE_ERROR, error.message)
      } finally {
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

  dispose(): void {}

  // ─── Private ────────────────────────────────────────────────────────────────

  private async generateAutopilotResponse(latestHeard: string): Promise<void> {
    if (this.isProcessing && this.mode === "autopilot") {
      // Allow autopilot to override — it's time-sensitive
    }

    this.isProcessing = true
    this.emit(EVENTS.RESPONSE_START)

    try {
      const priorContext = this.settings.getPriorContext()
      const screenContext = this.toggles.screen ? this.context.getLatestSeen() : null
      const messages = this.context.buildAutopilotPrompt(latestHeard, screenContext ?? undefined, priorContext || undefined)
      const response = await this.llm.generateTextStream(messages, (chunk) => {
        this.emit(EVENTS.RESPONSE_CHUNK, chunk)
      })

      this.context.addChatAI(response)
      this.emit(EVENTS.RESPONSE_COMPLETE, { content: response, role: "ai" })
    } catch (error: any) {
      console.error("[Assistant] Autopilot error:", error.message)
      this.emit(EVENTS.RESPONSE_ERROR, error.message)
    } finally {
      this.isProcessing = false
    }
  }

}
