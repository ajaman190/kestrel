// ─── Main Process Entry Point ─────────────────────────────────────────────────

import { app, globalShortcut, BrowserWindow } from "electron"
import { loadConfig, EVENTS } from "./config"
import { LLMService } from "./services/LLMService"
import { STTService } from "./services/STTService"
import { CaptureService } from "./services/CaptureService"
import { ContextManager } from "./services/ContextManager"
import { AssistantService } from "./services/AssistantService"
import { StealthService } from "./services/StealthService"
import { SettingsService } from "./services/SettingsService"
import { initializeIpc } from "./ipc"

// ─── Bootstrap ────────────────────────────────────────────────────────────────

let capture: CaptureService
let assistant: AssistantService
let stealth: StealthService

app.whenReady().then(async () => {
  try {
    // 1. Load config
    const config = loadConfig()
    console.log("[Main] Config loaded")

    // 2. Create services
    const llm = new LLMService(config)
    const stt = new STTService(config)
    capture = new CaptureService(config)
    const context = new ContextManager()

    // Stealth (opt-in — inject into capture service)
    stealth = new StealthService()
    capture.setStealth(stealth)

    // Settings (persists across restarts)
    const settings = new SettingsService()

    // emit helper — sends events to renderer
    const emit = (event: string, data?: any) => {
      const win = capture.getWindow()
      if (win && !win.isDestroyed()) {
        win.webContents.send(event, data)
      }
    }

    assistant = new AssistantService(llm, stt, capture, context, emit, settings)
    console.log("[Main] Services initialized")

    // 3. Create window
    const mainWindow = capture.createWindow()
    console.log("[Main] Window created")

    // 4. Register IPC handlers
    initializeIpc(assistant, capture, llm, settings)
    console.log("[Main] IPC handlers registered")

    // 5. Register keyboard shortcuts
    registerShortcuts(mainWindow, capture, assistant, emit)
    console.log("[Main] Shortcuts registered")

    // 6. Create tray
    capture.createTray()
    console.log("[Main] Tray created")

    console.log("[Main] ✓ App ready")
  } catch (error: any) {
    console.error("[Main] Fatal startup error:", error.message)
    app.quit()
  }
})

// ─── App Lifecycle ────────────────────────────────────────────────────────────

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit()
})

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0 && capture) {
    capture.createWindow()
  }
})

app.on("will-quit", () => {
  globalShortcut.unregisterAll()
  assistant?.dispose()
  stealth?.dispose()
})

// ─── Shortcuts ────────────────────────────────────────────────────────────────

function registerShortcuts(
  win: BrowserWindow,
  capture: CaptureService,
  assistant: AssistantService,
  emit: (event: string, data?: any) => void
): void {
  // Ctrl+B — toggle visibility
  globalShortcut.register("CommandOrControl+B", () => {
    capture.toggleWindow()
  })

  // Ctrl+H — take screenshot
  globalShortcut.register("CommandOrControl+H", async () => {
    try {
      const result = await capture.takeScreenshot()
      emit(EVENTS.SCREENSHOT_TAKEN, result)
      await assistant.onScreenshotTaken(result.path)
    } catch (err: any) {
      console.error("[Shortcut] Screenshot error:", err.message)
    }
  })

  // Ctrl+Enter — manual trigger (process/generate)
  globalShortcut.register("CommandOrControl+Return", async () => {
    await assistant.onManualTrigger()
  })

  // Ctrl+R — reset (clear context + screenshots + view)
  globalShortcut.register("CommandOrControl+R", () => {
    assistant.reset()
    emit(EVENTS.RESET_VIEW)
  })

  // Ctrl+Arrow — move window
  globalShortcut.register("CommandOrControl+Left", () => capture.moveWindow("left"))
  globalShortcut.register("CommandOrControl+Right", () => capture.moveWindow("right"))
  globalShortcut.register("CommandOrControl+Up", () => capture.moveWindow("up"))
  globalShortcut.register("CommandOrControl+Down", () => capture.moveWindow("down"))

  // Ctrl+Shift+Space — center and show
  globalShortcut.register("CommandOrControl+Shift+Space", () => {
    capture.centerAndShow()
  })

  // Ctrl+Shift+I — toggle click-through
  globalShortcut.register("CommandOrControl+Shift+I", () => {
    capture.toggleClickThrough()
  })
}
