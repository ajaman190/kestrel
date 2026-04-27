// ─── Shared Types ─────────────────────────────────────────────────────────────

export type Mode = "autopilot" | "chat"
export type InputToggle = "screen" | "systemAudio" | "mic"
export type InputToggles = Record<InputToggle, boolean>

export type ContextEntryType = "heard" | "seen" | "said" | "chat_user" | "chat_ai"

export interface ContextEntry {
  id: string
  timestamp: number
  type: ContextEntryType
  content: string
  source: "system_audio" | "mic" | "screen" | "keyboard"
}

export type MessageRole = "user" | "ai" | "system" | "heard"

export interface Message {
  id: string
  role: MessageRole
  content: string
  timestamp: number
  speakable?: boolean
  screenshots?: string[]
}

export interface Screenshot {
  path: string
  preview: string
}

export interface LLMConfig {
  provider: string
  model: string
}

// ─── ChatMessage for LLM calls ───────────────────────────────────────────────

export interface ChatMessage {
  role: "system" | "user" | "assistant"
  content: string
}
export interface AppSettings {
  model: string
  priorContext: string
}
// ─── ElectronAPI (exposed via preload) ────────────────────────────────────────

export interface ElectronAPI {
  // Screenshots
  takeScreenshot: () => Promise<{ success: boolean; data?: Screenshot; error?: string }>
  getScreenshots: () => Promise<{ success: boolean; data?: Screenshot[]; error?: string }>
  deleteScreenshot: (path: string) => Promise<{ success: boolean; error?: string }>

  // Window
  updateContentDimensions: (dims: { width: number; height: number }) => Promise<void>
  moveWindow: (direction: "left" | "right" | "up" | "down") => Promise<void>
  toggleWindow: () => Promise<void>
  quitApp: () => Promise<void>

  // Mode & Toggles
  setMode: (mode: Mode) => Promise<{ success: boolean; data?: void; error?: string }>
  getMode: () => Promise<{ success: boolean; data?: Mode; error?: string }>
  setToggle: (input: InputToggle, enabled: boolean) => Promise<{ success: boolean; data?: InputToggles; error?: string }>
  getToggles: () => Promise<{ success: boolean; data?: InputToggles; error?: string }>

  // Chat / Messages
  sendMessage: (message: string) => Promise<{ success: boolean; error?: string }>
  clearContext: () => Promise<{ success: boolean; error?: string }>

  // Audio
  speechDetected: (base64: string, mimeType: string, source: "system_audio" | "mic") => Promise<void>

  // LLM
  testConnection: () => Promise<{ success: boolean; data?: { success: boolean; error?: string }; error?: string }>
  getLlmConfig: () => Promise<{ success: boolean; data?: LLMConfig; error?: string }>

  // Focus (stealth: grant/revoke keyboard for WS_EX_NOACTIVATE)
  requestFocus: () => Promise<void>
  releaseFocus: () => Promise<void>

  // Settings
  getSettings: () => Promise<{ success: boolean; data?: AppSettings; error?: string }>
  saveSettings: (settings: Partial<AppSettings>) => Promise<{ success: boolean; data?: AppSettings; error?: string }>

  // Event listeners (main → renderer)
  onScreenshotTaken: (cb: (data: Screenshot) => void) => () => void
  onModeChanged: (cb: (mode: Mode) => void) => () => void
  onTogglesChanged: (cb: (toggles: InputToggles) => void) => () => void
  onResponseStart: (cb: () => void) => () => void
  onResponseChunk: (cb: (chunk: string) => void) => () => void
  onResponseComplete: (cb: (data: { content: string; role: MessageRole }) => void) => () => void
  onResponseError: (cb: (error: string) => void) => () => void
  onTranscription: (cb: (data: { text: string; source: "system_audio" | "mic" }) => void) => () => void
  onResetView: (cb: () => void) => () => void
  onClickThroughChanged: (cb: (enabled: boolean) => void) => () => void
  onPassthroughChanged: (cb: (enabled: boolean) => void) => () => void
}

declare global {
  interface Window {
    electronAPI: ElectronAPI
  }
}
