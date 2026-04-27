// ─── IPC Handler Registration ─────────────────────────────────────────────────

import { ipcMain, BrowserWindow } from "electron"
import { IPC } from "./config"
import type { AssistantService } from "./services/AssistantService"
import type { CaptureService } from "./services/CaptureService"
import type { LLMService } from "./services/LLMService"
import type { SettingsService } from "./services/SettingsService"

// ─── handle() wrapper — standard {success, data?, error?} response ────────────

type IpcResult<T = unknown> = { success: boolean; data?: T; error?: string }

function handle<T>(channel: string, handler: (...args: any[]) => Promise<T>): void {
  ipcMain.handle(channel, async (_event, ...args): Promise<IpcResult<T>> => {
    try {
      const data = await handler(...args)
      return { success: true, data }
    } catch (err: any) {
      console.error(`[IPC] ${channel} error:`, err.message)
      return { success: false, error: err.message || "Unknown error" }
    }
  })
}

// ─── Register All Handlers ────────────────────────────────────────────────────

export function initializeIpc(
  assistant: AssistantService,
  capture: CaptureService,
  llm: LLMService,
  settings: SettingsService
): void {
  // ─── Screenshots ──────────────────────────────────────────────────────────

  handle(IPC.TAKE_SCREENSHOT, async () => {
    const result = await capture.takeScreenshot()
    const win = capture.getWindow()
    if (win && !win.isDestroyed()) {
      const { EVENTS } = await import("./config")
      win.webContents.send(EVENTS.SCREENSHOT_TAKEN, result)
    }
    await assistant.onScreenshotTaken(result.path)
    return result
  })

  handle(IPC.GET_SCREENSHOTS, async () => {
    return capture.getScreenshots()
  })

  handle(IPC.DELETE_SCREENSHOT, async (filePath: string) => {
    return capture.deleteScreenshot(filePath)
  })

  // ─── Window ───────────────────────────────────────────────────────────────

  ipcMain.handle(IPC.UPDATE_DIMENSIONS, async (_event, dims: { width: number; height: number }) => {
    capture.setDimensions(dims.width, dims.height)
  })

  ipcMain.handle(IPC.MOVE_WINDOW, async (_event, direction: string) => {
    capture.moveWindow(direction as "left" | "right" | "up" | "down")
  })

  ipcMain.handle(IPC.TOGGLE_WINDOW, async () => {
    capture.toggleWindow()
  })

  ipcMain.handle(IPC.QUIT_APP, async () => {
    const { app } = await import("electron")
    app.quit()
  })

  // ─── Mode & Toggles ──────────────────────────────────────────────────────

  handle(IPC.SET_MODE, async (mode: string) => {
    assistant.setMode(mode as "autopilot" | "chat")
  })

  handle(IPC.GET_MODE, async () => {
    return assistant.getMode()
  })

  handle(IPC.SET_TOGGLE, async (input: string, enabled: boolean) => {
    return assistant.setToggle(input as "screen" | "systemAudio" | "mic", enabled)
  })

  handle(IPC.GET_TOGGLES, async () => {
    return assistant.getToggles()
  })

  // ─── Chat ─────────────────────────────────────────────────────────────────

  handle(IPC.SEND_MESSAGE, async (message: string) => {
    await assistant.onUserMessage(message)
  })

  handle(IPC.CLEAR_CONTEXT, async () => {
    assistant.clearContext()
  })

  // ─── Audio ────────────────────────────────────────────────────────────────

  ipcMain.handle(IPC.SPEECH_DETECTED, async (_event, base64: string, mimeType: string, source: string) => {
    await assistant.onSpeechDetected(base64, mimeType, source as "system_audio" | "mic")
  })

  // ─── LLM ──────────────────────────────────────────────────────────────────

  handle(IPC.TEST_CONNECTION, async () => {
    return llm.testConnection()
  })

  handle(IPC.GET_LLM_CONFIG, async () => {
    return llm.getConfig()
  })

  // ─── Focus (stealth) ─────────────────────────────────────────────────────

  ipcMain.handle(IPC.REQUEST_FOCUS, async () => {
    await capture.requestFocus()
  })

  ipcMain.handle(IPC.RELEASE_FOCUS, async () => {
    await capture.releaseFocus()
  })

  // ─── Settings ─────────────────────────────────────────────────────────────────────

  handle(IPC.GET_SETTINGS, async () => {
    return settings.get()
  })

  handle(IPC.SAVE_SETTINGS, async (partial: Record<string, unknown>) => {
    return settings.save(partial)
  })

  console.log(`[IPC] Registered ${Object.keys(IPC).length} handlers`)
}
