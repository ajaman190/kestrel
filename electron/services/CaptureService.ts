// ─── CaptureService: screenshots + window management ──────────────────────────

import { BrowserWindow, screen, Tray, Menu, nativeImage, app } from "electron"
import path from "node:path"
import fs from "node:fs"
import { v4 as uuid } from "uuid"
import type { AppConfig } from "../config"
import { EVENTS } from "../config"
import type { StealthService } from "./StealthService"

const isDev = process.env.NODE_ENV === "development"
const startUrl = isDev
  ? "http://localhost:5180"
  : `file://${path.join(__dirname, "../../../dist/index.html")}`

const MAX_SCREENSHOTS = 5

export class CaptureService {
  private mainWindow: BrowserWindow | null = null
  private tray: Tray | null = null
  private isWindowVisible = false
  private windowPosition: { x: number; y: number } | null = null
  private windowSize: { width: number; height: number } | null = null
  private clickThroughEnabled = false
  private passthroughEnabled = false
  private screenshotQueue: string[] = []
  private screenshotDir: string
  private step = 50
  private stealth: StealthService | null = null

  constructor(private config: AppConfig) {
    this.screenshotDir = path.join(app.getPath("userData"), "screenshots")
    if (!fs.existsSync(this.screenshotDir)) {
      fs.mkdirSync(this.screenshotDir, { recursive: true })
    }
  }


  createWindow(): BrowserWindow {
    if (this.mainWindow) return this.mainWindow

    const primaryDisplay = screen.getPrimaryDisplay()
    const workArea = primaryDisplay.workAreaSize

    const windowSettings: Electron.BrowserWindowConstructorOptions = {
      width: 420,
      height: 500,
      minWidth: 300,
      minHeight: 200,
      title: "", // Empty — stealth: no title in window enumeration
      webPreferences: {
        nodeIntegration: true,
        contextIsolation: true,
        preload: path.join(__dirname, "..", "preload.js"),
      },
      show: false,
      alwaysOnTop: true,
      frame: false,
      transparent: true,
      fullscreenable: false,
      hasShadow: false,
      backgroundColor: "#00000000",
      focusable: true,
      resizable: true,
      movable: true,
      x: 100,
      y: 100,
      ...(process.platform === "darwin" && { type: "panel" as const }),
    }

    this.mainWindow = new BrowserWindow(windowSettings)

    if (process.platform === "linux" && this.mainWindow.setHasShadow) {
      this.mainWindow.setHasShadow(false)
    }
    this.mainWindow.setSkipTaskbar(true)

    this.mainWindow.loadURL(startUrl).catch((err) => {
      console.error("Failed to load URL:", err)
    })

    this.mainWindow.once("ready-to-show", async () => {
      if (!this.mainWindow) return

      this.mainWindow.setContentProtection(true)

      if (this.stealth) {
        await this.stealth.applyToWindow(this.mainWindow!)
      }

      this.centerWindow()
      this.mainWindow.showInactive()
      this.isWindowVisible = true
      console.log("[Capture] Window ready and visible")

      if (this.stealth) {
        this.stealth.startWatchdog(this.mainWindow!)
      }
    })

    const bounds = this.mainWindow.getBounds()
    this.windowPosition = { x: bounds.x, y: bounds.y }
    this.windowSize = { width: bounds.width, height: bounds.height }

    this.setupWindowListeners()
    return this.mainWindow
  }

  setStealth(stealth: StealthService): void {
    this.stealth = stealth
  }

  async requestFocus(): Promise<void> {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) return
    if (this.stealth) {
      await this.stealth.requestFocus(this.mainWindow)
    } else {
      this.mainWindow.focus()
    }
  }

  async releaseFocus(): Promise<void> {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) return
    if (this.stealth) {
      await this.stealth.releaseFocus(this.mainWindow)
    }
  }

  getWindow(): BrowserWindow | null {
    return this.mainWindow
  }

  isVisible(): boolean {
    return this.isWindowVisible
  }

  showWindow(): void {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) return
    if (this.windowPosition && this.windowSize) {
      this.mainWindow.setBounds({
        x: this.windowPosition.x,
        y: this.windowPosition.y,
        width: this.windowSize.width,
        height: this.windowSize.height,
      })
    }
    this.mainWindow.showInactive()
    this.isWindowVisible = true
    // re-apply stealth — Windows resets WDA on show()
    if (this.stealth) {
      this.stealth.reapplyAfterShow(this.mainWindow)
    }
  }

  hideWindow(): void {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) return
    const bounds = this.mainWindow.getBounds()
    this.windowPosition = { x: bounds.x, y: bounds.y }
    this.windowSize = { width: bounds.width, height: bounds.height }
    this.mainWindow.hide()
    this.isWindowVisible = false
  }

  toggleWindow(): void {
    if (this.isWindowVisible) {
      this.hideWindow()
    } else {
      this.showWindow()
    }
  }

  moveWindow(direction: "left" | "right" | "up" | "down"): void {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) return
    const bounds = this.mainWindow.getBounds()
    switch (direction) {
      case "left": bounds.x -= this.step; break
      case "right": bounds.x += this.step; break
      case "up": bounds.y -= this.step; break
      case "down": bounds.y += this.step; break
    }
    this.mainWindow.setBounds(bounds)
    this.windowPosition = { x: bounds.x, y: bounds.y }
  }

  setDimensions(width: number, height: number): void {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) return
    const [currentX, currentY] = this.mainWindow.getPosition()
    const primaryDisplay = screen.getPrimaryDisplay()
    const workArea = primaryDisplay.workAreaSize
    const maxWidth = Math.floor(workArea.width * 0.5)
    const maxHeight = Math.floor(workArea.height * 0.8)
    const newWidth = Math.min(width + 32, maxWidth)
    const newHeight = Math.min(Math.ceil(height), maxHeight)
    const maxX = workArea.width - newWidth
    const newX = Math.min(Math.max(currentX, 0), maxX)
    this.mainWindow.setBounds({ x: newX, y: currentY, width: newWidth, height: newHeight })
    this.windowPosition = { x: newX, y: currentY }
    this.windowSize = { width: newWidth, height: newHeight }
  }

  centerAndShow(): void {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) return
    this.centerWindow()
    this.mainWindow.showInactive() // showInactive: never steal focus
    this.isWindowVisible = true
    // re-apply stealth — Windows resets WDA on show()
    if (this.stealth) {
      this.stealth.reapplyAfterShow(this.mainWindow)
    }
  }

  toggleClickThrough(): void {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) return
    this.clickThroughEnabled = !this.clickThroughEnabled
    // Respect passthrough mode — don't re-enable mouse if passthrough is on
    if (!this.passthroughEnabled) {
      this.mainWindow.setIgnoreMouseEvents(this.clickThroughEnabled, { forward: true })
    }
    this.mainWindow.webContents.send(EVENTS.CLICK_THROUGH_CHANGED, this.clickThroughEnabled)
    console.log(`[Capture] Click-through: ${this.clickThroughEnabled ? "ON" : "OFF"}`)
  }

  /** Toggle ghost mode: both mouse clicks AND keyboard passthrough simultaneously. */
  async togglePassthrough(): Promise<void> {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) return
    this.passthroughEnabled = !this.passthroughEnabled

    if (this.passthroughEnabled) {
      this.mainWindow.setIgnoreMouseEvents(true, { forward: true })
      if (this.stealth) await this.stealth.releaseFocus(this.mainWindow)
    } else {
      this.mainWindow.setIgnoreMouseEvents(this.clickThroughEnabled, { forward: true })
      // Keyboard will be re-requested naturally on next input focus
    }

    this.mainWindow.webContents.send(EVENTS.PASSTHROUGH_CHANGED, this.passthroughEnabled)
    console.log(`[Capture] Ghost passthrough: ${this.passthroughEnabled ? "ON" : "OFF"}`)
  }

  // ─── Screenshots ────────────────────────────────────────────────────────────

  async takeScreenshot(): Promise<{ path: string; preview: string }> {
    const screenshotDesktop = (await import("screenshot-desktop")).default

    // on macOS, re-enforce content protection before capture
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.mainWindow.setContentProtection(true)
    }

    try {
      const imgBuffer = await screenshotDesktop({ format: "png" })
      const fileName = `${uuid()}.png`
      const filePath = path.join(this.screenshotDir, fileName)
      await fs.promises.writeFile(filePath, imgBuffer)

      this.screenshotQueue.push(filePath)
      while (this.screenshotQueue.length > MAX_SCREENSHOTS) {
        const old = this.screenshotQueue.shift()!
        await fs.promises.unlink(old).catch(() => { })
      }

      const preview = await this.getImagePreview(filePath)
      return { path: filePath, preview }
    } catch (err) {
      throw err
    }
  }

  async getScreenshots(): Promise<Array<{ path: string; preview: string }>> {
    const results = []
    for (const p of this.screenshotQueue) {
      try {
        const preview = await this.getImagePreview(p)
        results.push({ path: p, preview })
      } catch {
        // File may have been deleted
      }
    }
    return results
  }

  async deleteScreenshot(filePath: string): Promise<{ success: boolean; error?: string }> {
    try {
      const idx = this.screenshotQueue.indexOf(filePath)
      if (idx !== -1) this.screenshotQueue.splice(idx, 1)
      await fs.promises.unlink(filePath).catch(() => { })
      return { success: true }
    } catch (error: any) {
      return { success: false, error: error.message }
    }
  }

  getScreenshotPaths(): string[] {
    return [...this.screenshotQueue]
  }

  clearScreenshots(): void {
    for (const p of this.screenshotQueue) {
      fs.promises.unlink(p).catch(() => { })
    }
    this.screenshotQueue = []
  }

  createTray(): void {
    try {
      const icon = nativeImage.createFromDataURL(
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAABHNCSVQICAgIfAhkiAAAAAlwSFlzAAAAdgAAAHYBTnsmCAAAABl0RVh0U29mdHdhcmUAd3d3Lmlua3NjYXBlLm9yZ5vuPBoAAABWSURBVDiNY/z//z8DJYCJgUJAuQEsQ0QDWIaIBrAMEQ1gGSIawDJENIBlAMsQ0QCWIaIBLENEA1iGiAawDBENYBkiGsAyRDSAZYhoAMsQ0YD/1DYAAIjzEBmn3Wt3AAAAAElFTkSuQmCC"
      )
      this.tray = new Tray(icon)
      this.tray.setToolTip("Kestrel — Ctrl+B to show/hide")
      const contextMenu = Menu.buildFromTemplate([
        { label: "Show / Hide  (Ctrl+B)", click: () => this.toggleWindow() },
        { label: "Take Screenshot  (Ctrl+H)", click: () => this.takeScreenshot() },
        { type: "separator" },
        { label: "Quit Kestrel", click: () => app.quit() },
      ])
      this.tray.setContextMenu(contextMenu)
      this.tray.on("double-click", () => this.toggleWindow())
    } catch (err) {
      console.warn("[Capture] Tray creation failed:", err)
    }
  }


  private centerWindow(): void {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) return
    const primaryDisplay = screen.getPrimaryDisplay()
    const workArea = primaryDisplay.workAreaSize
    const bounds = this.mainWindow.getBounds()
    const centerX = Math.floor((workArea.width - bounds.width) / 2)
    const centerY = Math.floor((workArea.height - bounds.height) / 2)
    this.mainWindow.setBounds({ x: centerX, y: centerY, width: bounds.width, height: bounds.height })
    this.windowPosition = { x: centerX, y: centerY }
  }

  private setupWindowListeners(): void {
    if (!this.mainWindow) return
    this.mainWindow.on("move", () => {
      if (!this.mainWindow) return
      const bounds = this.mainWindow.getBounds()
      this.windowPosition = { x: bounds.x, y: bounds.y }
    })
    this.mainWindow.on("resize", () => {
      if (!this.mainWindow) return
      const bounds = this.mainWindow.getBounds()
      this.windowSize = { width: bounds.width, height: bounds.height }
    })
    this.mainWindow.on("closed", () => {
      this.mainWindow = null
      this.isWindowVisible = false
    })
  }

  private async getImagePreview(filePath: string): Promise<string> {
    const data = await fs.promises.readFile(filePath)
    return `data:image/png;base64,${data.toString("base64")}`
  }
}
