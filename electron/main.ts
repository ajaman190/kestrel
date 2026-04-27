import { app, globalShortcut, BrowserWindow } from "electron"
import fs from "node:fs"
import path from "node:path"
import { loadConfig, EVENTS } from "./config"
import { LLMService } from "./services/LLMService"
import { STTService } from "./services/STTService"
import { CaptureService } from "./services/CaptureService"
import { ContextManager } from "./services/ContextManager"
import { AssistantService } from "./services/AssistantService"
import { StealthService } from "./services/StealthService"
import { SettingsService } from "./services/SettingsService"
import { initializeIpc } from "./ipc"

let capture: CaptureService
let assistant: AssistantService
let stealth: StealthService

// Single instance lock — if already running, focus the existing window
const gotTheLock = app.requestSingleInstanceLock()
if (!gotTheLock) {
  app.quit()
} else {
  app.on("second-instance", () => {
    if (capture) {
      const win = capture.getWindow()
      if (win) {
        if (!capture.isVisible()) capture.showWindow()
        win.focus()
      }
    }
  })
}

app.whenReady().then(async () => {
  try {
    const config = loadConfig()
    console.log("[Main] Config loaded")

    const llm = new LLMService(config)
    const stt = new STTService(config)
    capture = new CaptureService(config)
    const context = new ContextManager()

    stealth = new StealthService()
    capture.setStealth(stealth)

    const settings = new SettingsService()

    const emit = (event: string, data?: any) => {
      const win = capture.getWindow()
      if (win && !win.isDestroyed()) {
        win.webContents.send(event, data)
      }
    }

    assistant = new AssistantService(llm, stt, capture, context, emit, settings)
    console.log("[Main] Services initialized")

    const mainWindow = capture.createWindow()
    console.log("[Main] Window created")

    initializeIpc(assistant, capture, llm, settings)
    console.log("[Main] IPC handlers registered")

    registerShortcuts(mainWindow, capture, assistant, emit)
    console.log("[Main] Shortcuts registered")

    capture.createTray()
    console.log("[Main] Tray created")

    console.log("[Main] ✓ App ready")

    setupLaunchCommand()
  } catch (error: any) {
    console.error("[Main] Fatal startup error:", error.message)
    app.quit()
  }
})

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

// registers kestrel.cmd in WindowsApps (PATH) + Start Menu shortcut with Ctrl+Shift+K
function setupLaunchCommand(): void {
  if (!app.isPackaged) return
  if (process.platform !== "win32") return

  try {
    const localAppData = process.env.LOCALAPPDATA || path.join(app.getPath("home"), "AppData", "Local")
    const winAppsDir = path.join(localAppData, "Microsoft", "WindowsApps")

    if (!fs.existsSync(winAppsDir)) {
      console.log("[Main] WindowsApps dir not found — skipping launch command setup")
      return
    }

    const cmdPath = path.join(winAppsDir, "kestrel.cmd")
    const exePath = app.getPath("exe")
    const cmdContent = `@echo off\r\nstart "" "${exePath}"\r\n`

    const existing = fs.existsSync(cmdPath) ? fs.readFileSync(cmdPath, "utf-8") : ""
    if (existing !== cmdContent) {
      fs.writeFileSync(cmdPath, cmdContent, "utf-8")
      console.log(`[Main] Launch command updated: type 'kestrel' in any terminal to reopen`)
    }

    const startMenuDir = path.join(
      process.env.APPDATA || path.join(app.getPath("home"), "AppData", "Roaming"),
      "Microsoft", "Windows", "Start Menu", "Programs"
    )
    const lnkPath = path.join(startMenuDir, "Kestrel.lnk")
    const psScript = [
      `$ws = New-Object -ComObject WScript.Shell`,
      `$sc = $ws.CreateShortcut('${lnkPath.replace(/'/g, "''")}')`,
      `$sc.TargetPath = '${exePath.replace(/'/g, "''")}'`,
      `$sc.WorkingDirectory = '${path.dirname(exePath).replace(/'/g, "''")}'`,
      `$sc.Hotkey = 'Ctrl+Shift+K'`,
      `$sc.Description = 'Reopen Kestrel'`,
      `$sc.Save()`,
    ].join("; ")

    const { execFile } = require("child_process") as typeof import("child_process")
    execFile(
      "powershell",
      ["-NonInteractive", "-NoProfile", "-WindowStyle", "Hidden", "-Command", psScript],
      { windowsHide: true },
      (err: Error | null) => {
        if (err) console.warn(`[Main] Shortcut setup skipped: ${err.message}`)
        else console.log("[Main] Ctrl+Shift+K hotkey registered via Start Menu shortcut")
      }
    )
  } catch (err: any) {
    console.warn(`[Main] Launch command setup skipped: ${err.message}`)
  }
}

function registerShortcuts(
  win: BrowserWindow,
  capture: CaptureService,
  assistant: AssistantService,
  emit: (event: string, data?: any) => void
): void {
  globalShortcut.register("CommandOrControl+B", () => capture.toggleWindow())

  globalShortcut.register("CommandOrControl+H", async () => {
    try {
      const result = await capture.takeScreenshot()
      emit(EVENTS.SCREENSHOT_TAKEN, result)
      await assistant.onScreenshotTaken(result.path)
    } catch (err: any) {
      console.error("[Shortcut] Screenshot error:", err.message)
    }
  })

  globalShortcut.register("CommandOrControl+Return", async () => assistant.onManualTrigger())

  globalShortcut.register("CommandOrControl+R", () => {
    assistant.reset()
    emit(EVENTS.RESET_VIEW)
  })

  globalShortcut.register("CommandOrControl+Left", () => capture.moveWindow("left"))
  globalShortcut.register("CommandOrControl+Right", () => capture.moveWindow("right"))
  globalShortcut.register("CommandOrControl+Up", () => capture.moveWindow("up"))
  globalShortcut.register("CommandOrControl+Down", () => capture.moveWindow("down"))

  globalShortcut.register("CommandOrControl+Shift+Space", () => capture.centerAndShow())
  globalShortcut.register("CommandOrControl+Shift+I", () => capture.toggleClickThrough())
  globalShortcut.register("CommandOrControl+Shift+M", async () => capture.togglePassthrough())
}
