// ─── Preload: contextBridge with factory pattern ──────────────────────────────

import { contextBridge, ipcRenderer } from "electron"

// Factory for event listeners (eliminates 5-line copy-paste per event)
function onEvent(channel: string) {
  return (callback: (...args: any[]) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, ...args: any[]) => callback(...args)
    ipcRenderer.on(channel, handler)
    return () => {
      ipcRenderer.removeListener(channel, handler)
    }
  }
}

contextBridge.exposeInMainWorld("electronAPI", {
  // ─── Screenshots ──────────────────────────────────────────────────────────
  takeScreenshot: () => ipcRenderer.invoke("take-screenshot"),
  getScreenshots: () => ipcRenderer.invoke("get-screenshots"),
  deleteScreenshot: (path: string) => ipcRenderer.invoke("delete-screenshot", path),

  // ─── Window ───────────────────────────────────────────────────────────────
  updateContentDimensions: (dims: { width: number; height: number }) =>
    ipcRenderer.invoke("update-content-dimensions", dims),
  moveWindow: (direction: string) => ipcRenderer.invoke("move-window", direction),
  toggleWindow: () => ipcRenderer.invoke("toggle-window"),
  quitApp: () => ipcRenderer.invoke("quit-app"),

  // ─── Mode & Toggles ──────────────────────────────────────────────────────
  setMode: (mode: string) => ipcRenderer.invoke("set-mode", mode),
  getMode: () => ipcRenderer.invoke("get-mode"),
  setToggle: (input: string, enabled: boolean) => ipcRenderer.invoke("set-toggle", input, enabled),
  getToggles: () => ipcRenderer.invoke("get-toggles"),

  // ─── Chat ─────────────────────────────────────────────────────────────────
  sendMessage: (message: string) => ipcRenderer.invoke("send-message", message),
  clearContext: () => ipcRenderer.invoke("clear-context"),

  // ─── Audio ────────────────────────────────────────────────────────────────
  speechDetected: (base64: string, mimeType: string, source: string) =>
    ipcRenderer.invoke("speech-detected", base64, mimeType, source),

  // ─── LLM ──────────────────────────────────────────────────────────────────
  testConnection: () => ipcRenderer.invoke("test-connection"),
  getLlmConfig: () => ipcRenderer.invoke("get-llm-config"),

  // ─── Focus (stealth: grant/revoke keyboard for WS_EX_NOACTIVATE) ──────────
  requestFocus: () => ipcRenderer.invoke("request-focus"),
  releaseFocus: () => ipcRenderer.invoke("release-focus"),

  // ─── Settings ─────────────────────────────────────────────────────────────────────
  getSettings: () => ipcRenderer.invoke("get-settings"),
  saveSettings: (settings: Record<string, unknown>) => ipcRenderer.invoke("save-settings", settings),

  // ─── Events (main → renderer) ────────────────────────────────────────────
  onScreenshotTaken: onEvent("screenshot-taken"),
  onModeChanged: onEvent("mode-changed"),
  onTogglesChanged: onEvent("toggles-changed"),
  onResponseStart: onEvent("response-start"),
  onResponseChunk: onEvent("response-chunk"),
  onResponseComplete: onEvent("response-complete"),
  onResponseError: onEvent("response-error"),
  onTranscription: onEvent("transcription"),
  onResetView: onEvent("reset-view"),
  onClickThroughChanged: onEvent("click-through-changed"),
  onPassthroughChanged: onEvent("passthrough-changed"),
})
