// ─── Config: env loading, IPC channels, events, constants ─────────────────────

import dotenv from "dotenv"
import fs from "node:fs"
import path from "node:path"
import { app } from "electron"

// ─── App Config ───────────────────────────────────────────────────────────────

export interface AppConfig {
  geminiApiKey: string
  groqApiKey: string | null
  deepgramApiKey: string | null
  assemblyAiApiKey: string | null
  isDev: boolean
}

export function loadConfig(): AppConfig {
  // Load .env from multiple possible locations (packaged app vs dev)
  const possiblePaths = [
    path.join(process.cwd(), ".env"),
    path.join(__dirname, "..", ".env"),
    path.join(__dirname, "..", "..", ".env"),
    app?.isPackaged ? path.join(process.resourcesPath, ".env") : "",
  ].filter(Boolean)

  for (const envPath of possiblePaths) {
    const result = dotenv.config({ path: envPath })
    if (!result.error) {
      console.log(`[Config] Loaded .env from: ${envPath}`)
      break
    }
  }

  const geminiApiKey = process.env.GEMINI_API_KEY
  if (!geminiApiKey) {
    throw new Error(
      "GEMINI_API_KEY not found in .env — this is required for the assistant to work."
    )
  }

  const config: AppConfig = {
    geminiApiKey,
    groqApiKey: process.env.GROQ_API_KEY || null,
    deepgramApiKey: process.env.DEEPGRAM_API_KEY || null,
    assemblyAiApiKey: process.env.ASSEMBLYAI_API_KEY || null,
    isDev: process.env.NODE_ENV === "development",
  }

  console.log("[Config] Providers:", {
    gemini: "✓",
    groq: config.groqApiKey ? "✓" : "✗",
    deepgram: config.deepgramApiKey ? "✓" : "✗",
    assemblyAi: config.assemblyAiApiKey ? "✓" : "✗",
  })

  return config
}

// ─── IPC Channel Names (renderer → main) ─────────────────────────────────────

export const IPC = {
  // Screenshots
  TAKE_SCREENSHOT: "take-screenshot",
  GET_SCREENSHOTS: "get-screenshots",
  DELETE_SCREENSHOT: "delete-screenshot",

  // Window
  UPDATE_DIMENSIONS: "update-content-dimensions",
  MOVE_WINDOW: "move-window",
  TOGGLE_WINDOW: "toggle-window",
  QUIT_APP: "quit-app",

  // Assistant
  SET_MODE: "set-mode",
  GET_MODE: "get-mode",
  SET_TOGGLE: "set-toggle",
  GET_TOGGLES: "get-toggles",
  SEND_MESSAGE: "send-message",
  CLEAR_CONTEXT: "clear-context",

  // Audio
  SPEECH_DETECTED: "speech-detected",

  // LLM
  TEST_CONNECTION: "test-connection",
  GET_LLM_CONFIG: "get-llm-config",

  // Settings
  GET_SETTINGS: "get-settings",
  SAVE_SETTINGS: "save-settings",

  // Focus (stealth: WS_EX_NOACTIVATE toggle for keyboard input)
  REQUEST_FOCUS: "request-focus",
  RELEASE_FOCUS: "release-focus",
} as const

// ─── Events (main → renderer) ────────────────────────────────────────────────

export const EVENTS = {
  SCREENSHOT_TAKEN: "screenshot-taken",
  MODE_CHANGED: "mode-changed",
  TOGGLES_CHANGED: "toggles-changed",

  // AI Response lifecycle
  RESPONSE_START: "response-start",
  RESPONSE_CHUNK: "response-chunk",
  RESPONSE_COMPLETE: "response-complete",
  RESPONSE_ERROR: "response-error",

  // Audio
  TRANSCRIPTION: "transcription",

  RESET_VIEW: "reset-view",
  CLICK_THROUGH_CHANGED: "click-through-changed",
} as const

// ─── System Prompts ───────────────────────────────────────────────────────────
// Prompts are loaded from electron/app-prompts/*.md at runtime.

function loadPrompt(filename: string): string {
  const promptPath = path.join(__dirname, "..", "app-prompts", filename)
  return fs.readFileSync(promptPath, "utf-8").trim()
}

export const AUTOPILOT_PROMPT = loadPrompt("autopilot.md")
export const CHAT_PROMPT = loadPrompt("chat.md")
export const SCREENSHOT_ANALYSIS_PROMPT = loadPrompt("screenshot-analysis.md")
