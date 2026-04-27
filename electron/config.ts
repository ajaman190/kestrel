// ─── Config: env loading, IPC channels, events, constants ─────────────────────

import dotenv from "dotenv"
import fs from "node:fs"
import path from "node:path"
import { app } from "electron"

// ─── App Config ───────────────────────────────────────────────────────────────

export interface AppConfig {
  geminiApiKeys: string[]           // Support multiple Gemini keys for rotation
  geminiRotationRequests: number    // Rotate after N requests
  groqApiKey: string | null
  nvidiaApiKey: string | null       // NVIDIA NIM fallback for images
  deepgramApiKey: string | null
  assemblyAiApiKey: string | null
  isDev: boolean
}

export function loadConfig(): AppConfig {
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

  const geminiApiKeys: string[] = []
  const numKeys = parseInt(process.env.NUM_API_KEYS || "1", 10)

  for (let i = 1; i <= numKeys; i++) {
    const key = process.env[`GEMINI_API_KEY_${i}`]
    if (key && key.trim() && !key.includes("your_")) {
      geminiApiKeys.push(key.trim())
    }
  }

  if (geminiApiKeys.length === 0) {
    const singleKey = process.env.GEMINI_API_KEY
    if (singleKey && singleKey.trim() && !singleKey.includes("your_")) {
      geminiApiKeys.push(singleKey.trim())
      console.log("[Config] Using GEMINI_API_KEY (single key mode)")
    }
  } else {
    console.log(`[Config] Loaded ${geminiApiKeys.length}/${numKeys} Gemini key(s)`)
  }

  if (geminiApiKeys.length === 0) {
    throw new Error(
      "No Gemini API keys found. Set GEMINI_API_KEY or GEMINI_API_KEY_1..N with NUM_API_KEYS=N in .env"
    )
  }

  const geminiRotationRequests = parseInt(process.env.GEMINI_ROTATION_REQUESTS || "5", 10)

  const config: AppConfig = {
    geminiApiKeys,
    geminiRotationRequests,
    groqApiKey: process.env.GROQ_API_KEY || null,
    nvidiaApiKey: process.env.NVIDIA_API_KEY || null,
    deepgramApiKey: process.env.DEEPGRAM_API_KEY || null,
    assemblyAiApiKey: process.env.ASSEMBLYAI_API_KEY || null,
    isDev: process.env.NODE_ENV === "development",
  }

  console.log("[Config] Providers:", {
    gemini: `✓ (${geminiApiKeys.length} key${geminiApiKeys.length > 1 ? "s" : ""}, rotate every ${geminiRotationRequests} requests)`,
    groq: config.groqApiKey ? "✓" : "✗",
    nvidia: config.nvidiaApiKey ? "✓" : "✗",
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
  PASSTHROUGH_CHANGED: "passthrough-changed",
} as const

// ─── System Prompts ───────────────────────────────────────────────────────────

function loadPrompt(filename: string): string {
  const promptPath = path.join(__dirname, "..", "app-prompts", filename)
  return fs.readFileSync(promptPath, "utf-8").trim()
}

export const AUTOPILOT_PROMPT = loadPrompt("autopilot.md")
export const CHAT_PROMPT = loadPrompt("chat.md")
export const SCREENSHOT_ANALYSIS_PROMPT = loadPrompt("screenshot-analysis.md")
