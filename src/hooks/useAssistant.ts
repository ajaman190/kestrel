// ─── useAssistant: central state hook ─────────────────────────────────────────

import { useState, useEffect, useCallback, useRef } from "react"
import type { Mode, InputToggles, Message, MessageRole, Screenshot } from "../types"

interface UseAssistantReturn {
  mode: Mode
  toggles: InputToggles
  messages: Message[]
  screenshots: Screenshot[]
  isLoading: boolean
  setMode: (mode: Mode) => void
  setToggle: (input: keyof InputToggles, enabled: boolean) => void
  sendMessage: (text: string) => void
  clearContext: () => void
  removeScreenshot: (path: string) => void
}

let msgCounter = 0
function newId(): string {
  return `msg-${Date.now()}-${++msgCounter}`
}

export function useAssistant(): UseAssistantReturn {
  const [mode, setModeState] = useState<Mode>("chat")
  const [toggles, setTogglesState] = useState<InputToggles>({ screen: true, systemAudio: false, mic: false })
  const [messages, setMessages] = useState<Message[]>([])
  const [screenshots, setScreenshots] = useState<Screenshot[]>([])
  const [isLoading, setIsLoading] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const streamingIdRef = useRef<string | null>(null)

  // ─── IPC event listeners ──────────────────────────────────────────────────

  useEffect(() => {
    const api = window.electronAPI

    // Fetch initial state
    api.getMode().then((res) => { if (res.success && res.data) setModeState(res.data) })
    api.getToggles().then((res) => { if (res.success && res.data) setTogglesState(res.data) })
    api.getScreenshots().then((res) => { if (res.success && res.data) setScreenshots(res.data) })

    const cleanups = [
      api.onModeChanged((m) => setModeState(m)),
      api.onTogglesChanged((t) => setTogglesState(t)),
      api.onScreenshotTaken((s) => {
        setScreenshots((prev) => [...prev.slice(-4), s])
      }),
      api.onResponseStart(() => {
        setIsLoading(true)
        // Create a streaming placeholder message
        const id = newId()
        streamingIdRef.current = id
        setMessages((prev) => [
          ...prev,
          { id, role: "ai" as MessageRole, content: "", timestamp: Date.now() },
        ])
      }),
      api.onResponseChunk((chunk: string) => {
        const sid = streamingIdRef.current
        if (!sid) return
        setMessages((prev) =>
          prev.map((m) => m.id === sid ? { ...m, content: m.content + chunk } : m)
        )
      }),
      api.onResponseComplete((_data) => {
        setIsLoading(false)
        streamingIdRef.current = null
      }),
      api.onResponseError((error) => {
        setIsLoading(false)
        // Remove empty ghost AI message from failed stream
        const sid = streamingIdRef.current
        if (sid) {
          setMessages((prev) => prev.filter((m) => !(m.id === sid && !m.content.trim())))
          streamingIdRef.current = null
        }
        setMessages((prev) => [
          ...prev,
          { id: newId(), role: "system", content: `Error: ${error}`, timestamp: Date.now() },
        ])
      }),
      api.onTranscription((data) => {
        setMessages((prev) => [
          ...prev,
          {
            id: newId(),
            role: "heard",
            content: `[${data.source === "mic" ? "You said" : "Heard"}] ${data.text}`,
            timestamp: Date.now(),
          },
        ])
      }),
      api.onResetView(() => {
        setMessages([])
        setScreenshots([])
        setIsLoading(false)
      }),
    ]

    return () => cleanups.forEach((fn) => fn())
  }, [])

  // ─── Actions ──────────────────────────────────────────────────────────────

  const setMode = useCallback((m: Mode) => {
    window.electronAPI.setMode(m)
  }, [])

  const setToggle = useCallback((input: keyof InputToggles, enabled: boolean) => {
    window.electronAPI.setToggle(input, enabled)
  }, [])

  const sendMessage = useCallback((text: string) => {
    if (!text.trim()) return
    setMessages((prev) => [
      ...prev,
      { id: newId(), role: "user", content: text, timestamp: Date.now() },
    ])
    window.electronAPI.sendMessage(text)
  }, [])

  const clearContext = useCallback(() => {
    window.electronAPI.clearContext()
    setMessages([])
    setScreenshots([])
  }, [])

  const removeScreenshot = useCallback((path: string) => {
    window.electronAPI.deleteScreenshot(path)
    setScreenshots((prev) => prev.filter((s) => s.path !== path))
  }, [])

  return { mode, toggles, messages, screenshots, isLoading, setMode, setToggle, sendMessage, clearContext, removeScreenshot }
}
