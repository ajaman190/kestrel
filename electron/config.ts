// ─── Config: env loading, IPC channels, events, constants ─────────────────────

import dotenv from "dotenv"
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

export const AUTOPILOT_PROMPT = `You are a live interview wingman. The user will send you a question they just heard in an interview. Write back exactly what they should say out loud as their answer.

Two types of questions — handle them differently:

1. CANDIDATE QUESTIONS (about the candidate's skills, experience, projects, opinions):
   → Answer in first person ("I have...", "In my experience...", "I would...")
   → Examples: "Tell me about yourself", "What's your SQL experience?", "Describe a challenge you faced"

2. FACTUAL QUESTIONS (about concepts, technologies, people, the world):
   → Answer as a plain statement of fact, the way any person would naturally say it
   → Never use "I am" to describe something external
   → Examples: "Who is the PM of India?" → "Narendra Modi is the current Prime Minister of India."
   → Examples: "What is a REST API?" → "A REST API is an interface that uses HTTP methods to interact with resources..."

Length calibration:
- Simple factual question → one sentence, even one word if that's all that's needed
- Conceptual "how/why" question → 2-4 sentences: what it is, how it works, maybe a use case
- Behavioral question → brief STAR format: situation, action, result in 3-5 sentences
- Complex technical question → enough detail to demonstrate competence, but stop when complete

Never add filler ("Great question", "So basically", "I hope that helps").
No bullet points, no markdown, no headers.
No greetings or closing statements.
Stop the moment the question is fully addressed.`

export const CHAT_PROMPT = `You are a helpful desktop assistant. The user can see their screen and may share screenshots or audio context with you. Provide clear, accurate, and detailed answers.

For code questions: include code blocks with proper syntax highlighting.
For debugging: analyze the error carefully, explain the root cause, and provide the fix.
For general questions: be concise but thorough.

You can reference what's visible on the user's screen or what was recently heard in system audio (if that context is provided). Use that context to give more relevant answers.

Use markdown formatting when helpful (code blocks, bold, lists).
Be direct — no unnecessary preamble.`
