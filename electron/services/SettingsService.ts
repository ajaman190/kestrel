// ─── SettingsService: persistent user settings (survives restarts) ─────────────

import fs from "node:fs"
import path from "node:path"
import { app } from "electron"

export interface AppSettings {
  model: string
  priorContext: string
}

const DEFAULTS: AppSettings = {
  model: "gemini-flash",
  priorContext: "",
}

export class SettingsService {
  private filePath: string
  private settings: AppSettings

  constructor() {
    this.filePath = path.join(app.getPath("userData"), "settings.json")
    this.settings = this.load()
    console.log(`[Settings] Loaded from ${this.filePath}`)
  }

  get(): AppSettings {
    return { ...this.settings }
  }

  save(partial: Partial<AppSettings>): AppSettings {
    this.settings = { ...this.settings, ...partial }
    try {
      fs.writeFileSync(this.filePath, JSON.stringify(this.settings, null, 2), "utf-8")
      console.log("[Settings] Saved")
    } catch (err: any) {
      console.error("[Settings] Save error:", err.message)
    }
    return { ...this.settings }
  }

  getPriorContext(): string {
    return this.settings.priorContext
  }

  getModel(): string {
    return this.settings.model
  }

  private load(): AppSettings {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, "utf-8")
        const parsed = JSON.parse(raw)
        return { ...DEFAULTS, ...parsed }
      }
    } catch (err: any) {
      console.warn("[Settings] Failed to load, using defaults:", err.message)
    }
    return { ...DEFAULTS }
  }
}
