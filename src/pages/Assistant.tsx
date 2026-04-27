// ─── Assistant Page: single page with mode switch + conversation ──────────────

import React, { useRef, useEffect, useState } from "react"
import ReactMarkdown from "react-markdown"
import remarkGfm from "remark-gfm"
import { useAssistant } from "../hooks/useAssistant"
import { useAudioCapture } from "../hooks/useAudioCapture"
import type { Mode, InputToggle, Message, AppSettings } from "../types"

// ─── Mode Switch ──────────────────────────────────────────────────────────────

function ModeSwitch({ mode, onChange }: { mode: Mode; onChange: (m: Mode) => void }) {
  return (
    <div className="flex items-center gap-0.5 bg-white/5 rounded-md p-0.5">
      <button
        onClick={() => onChange("autopilot")}
        className={`px-2.5 py-1 text-[11px] font-medium rounded transition-all ${mode === "autopilot"
          ? "bg-emerald-500/20 text-emerald-400"
          : "text-white/40 hover:text-white/70"
          }`}
      >
        Autopilot
      </button>
      <button
        onClick={() => onChange("chat")}
        className={`px-2.5 py-1 text-[11px] font-medium rounded transition-all ${mode === "chat"
          ? "bg-blue-500/20 text-blue-400"
          : "text-white/40 hover:text-white/70"
          }`}
      >
        Chat
      </button>
    </div>
  )
}

// ─── Audio Toggles (speaker + mic only) ───────────────────────────────────────

const TOGGLE_CONFIG: { key: InputToggle; label: string; icon: string }[] = [
  { key: "systemAudio", label: "Speaker", icon: "🔊" },
  { key: "mic", label: "Mic", icon: "🎤" },
]

function AudioToggles({
  toggles,
  onChange,
}: {
  toggles: Record<InputToggle, boolean>
  onChange: (key: InputToggle, val: boolean) => void
}) {
  return (
    <div className="flex items-center gap-1">
      {TOGGLE_CONFIG.map((t) => (
        <button
          key={t.key}
          onClick={() => onChange(t.key, !toggles[t.key])}
          className={`flex items-center justify-center w-7 h-7 text-xs rounded-md transition-all ${toggles[t.key]
            ? "bg-white/10 text-white/90"
            : "text-white/30 hover:text-white/50 hover:bg-white/5"
            }`}
          title={`${t.label}: ${toggles[t.key] ? "ON" : "OFF"}`}
        >
          <span className="text-[13px]">{t.icon}</span>
        </button>
      ))}
    </div>
  )
}

function CustomSelect({
  value,
  options,
  onChange,
}: {
  value: string
  options: { value: string; label: string }[]
  onChange: (val: string) => void
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const selected = options.find((o) => o.value === value)

  useEffect(() => {
    if (!open) return
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener("mousedown", handler)
    return () => document.removeEventListener("mousedown", handler)
  }, [open])

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={async () => {
          if (!document.hasFocus()) await window.electronAPI?.requestFocus()
          setOpen(!open)
        }}
        className="w-full bg-white/5 border border-white/10 text-white/80 text-xs rounded-md px-3 py-1.5 focus:outline-none focus:border-white/20 cursor-pointer interactive text-left flex items-center justify-between"
      >
        <span>{selected?.label ?? value}</span>
        <span className="text-white/30 text-[10px] ml-2">{open ? "▲" : "▼"}</span>
      </button>
      {open && (
        <div className="absolute z-[100] mt-1 w-full bg-gray-900/98 border border-white/15 rounded-md shadow-2xl overflow-hidden">
          {options.map((o) => (
            <button
              key={o.value}
              type="button"
              onClick={() => { onChange(o.value); setOpen(false) }}
              className={`w-full text-left px-3 py-1.5 text-xs transition-all interactive ${o.value === value
                ? "bg-blue-500/20 text-blue-300"
                : "text-white/70 hover:bg-white/8 hover:text-white/90"
                }`}
            >
              {o.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

// ─── Settings Modal ───────────────────────────────────────────────────────────

const MODEL_OPTIONS = [
  { value: "gemini-flash", label: "Gemini Flash" },
  { value: "gemini-flash-lite", label: "Gemini Lite" },
  { value: "groq-cascade", label: "Groq Cascade" },
]

const SHORTCUTS = [
  { keys: "Ctrl+B", desc: "Toggle visibility" },
  { keys: "Ctrl+H", desc: "Take screenshot" },
  { keys: "Ctrl+Enter", desc: "Process / Generate" },
  { keys: "Ctrl+R", desc: "Fresh session" },
  { keys: "Ctrl+←/→/↑/↓", desc: "Move window" },
  { keys: "Ctrl+Shift+I", desc: "Mouse click-through" },
  { keys: "Ctrl+Shift+M", desc: "Ghost mode (mouse + typing)" },
]

function SettingsModal({
  open,
  onClose,
  settings,
  onSave,
}: {
  open: boolean
  onClose: () => void
  settings: AppSettings
  onSave: (s: AppSettings) => void
}) {
  const [model, setModel] = useState(settings.model)
  const [priorContext, setPriorContext] = useState(settings.priorContext)

  // Sync when modal opens
  useEffect(() => {
    if (open) {
      setModel(settings.model)
      setPriorContext(settings.priorContext)
    }
  }, [open, settings])

  if (!open) return null

  const handleSave = () => {
    onSave({ model, priorContext })
    onClose()
  }

  return (
    <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm rounded-xl" style={{ pointerEvents: "auto" }}>
      <div className="bg-gray-900/95 border border-white/10 rounded-lg p-4 mx-3 w-full max-w-sm shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between mb-4">
          <span className="text-white/70 text-[11px] font-semibold uppercase tracking-wider">Settings</span>
          <button onClick={onClose} className="text-white/30 hover:text-white/60 w-6 h-6 flex items-center justify-center rounded-md hover:bg-white/5 transition-all interactive text-xs">✕</button>
        </div>

        {/* Model */}
        <div className="mb-3">
          <label className="block text-white/50 text-[10px] uppercase tracking-wider mb-1">Model</label>
          <CustomSelect
            value={model}
            options={MODEL_OPTIONS}
            onChange={(val) => setModel(val)}
          />
        </div>

        {/* Prior Context */}
        <div className="mb-4">
          <label className="block text-white/50 text-[10px] uppercase tracking-wider mb-1">Prior Context</label>
          <textarea
            value={priorContext}
            onChange={(e) => setPriorContext(e.target.value)}
            onMouseDown={async () => { if (!document.hasFocus()) await window.electronAPI?.requestFocus() }}
            onBlur={() => window.electronAPI?.releaseFocus()}
            placeholder="e.g. I am a CS student preparing for interviews…"
            rows={3}
            className="w-full bg-white/5 border border-white/10 text-white/80 text-xs rounded-md px-3 py-1.5 focus:outline-none focus:border-white/20 resize-none placeholder-white/20 interactive"
          />
          <p className="text-white/25 text-[10px] mt-1">Persists across fresh sessions</p>
        </div>

        {/* Keyboard Shortcuts */}
        <div className="mb-4">
          <label className="block text-white/50 text-[10px] uppercase tracking-wider mb-2">Keyboard Shortcuts</label>
          <div className="space-y-1.5">
            {SHORTCUTS.map((s) => (
              <div key={s.keys} className="flex items-center justify-between text-xs">
                <span className="text-white/50">{s.desc}</span>
                <kbd className="bg-white/8 border border-white/10 text-white/60 px-1.5 py-0.5 rounded text-[10px] font-mono">
                  {s.keys}
                </kbd>
              </div>
            ))}
          </div>
        </div>

        {/* Save */}
        <button
          onClick={handleSave}
          className="w-full py-2 bg-blue-500/20 text-blue-400 rounded-md text-xs font-medium hover:bg-blue-500/30 transition-all interactive"
        >
          Save
        </button>
      </div>
    </div>
  )
}

// ─── Message Bubble ───────────────────────────────────────────────────────────

function MessageBubble({ message }: { message: Message }) {
  const roleStyles: Record<string, string> = {
    user: "bg-blue-500/10 border-blue-500/20 text-blue-100 ml-8",
    ai: "bg-white/5 border-white/10 text-white/90 mr-8",
    system: "bg-yellow-500/10 border-yellow-500/20 text-yellow-200/80 text-xs italic mx-4",
    heard: "bg-purple-500/10 border-purple-500/20 text-purple-200/80 text-xs mx-4",
  }

  const roleLabels: Record<string, string> = {
    user: "You",
    ai: "AI",
    system: "System",
    heard: "Audio",
  }

  return (
    <div data-msg className={`rounded-md border p-2.5 ${roleStyles[message.role] ?? roleStyles.system}`}>
      <div className="flex items-center gap-2 mb-1">
        <span className="text-[10px] font-semibold uppercase tracking-wider opacity-50">
          {roleLabels[message.role] ?? message.role}
        </span>
        <span className="text-[10px] opacity-25">
          {new Date(message.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
        </span>
      </div>
      <div className="text-[13px] leading-relaxed">
        {message.role === "ai" ? (
          <div className="prose prose-invert prose-sm max-w-none prose-p:my-1 prose-headings:my-2 prose-ul:my-1 prose-ol:my-1 prose-li:my-0.5 prose-pre:my-2 prose-code:text-emerald-300 prose-code:bg-white/5 prose-code:px-1 prose-code:py-0.5 prose-code:rounded prose-pre:bg-white/5 prose-pre:border prose-pre:border-white/10 prose-pre:rounded-lg">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{message.content}</ReactMarkdown>
          </div>
        ) : (
          <span className="whitespace-pre-wrap">{message.content}</span>
        )}
      </div>
    </div>
  )
}

// ─── Chat Input ───────────────────────────────────────────────────────────────

function ChatInput({ onSend, isLoading }: { onSend: (text: string) => void; isLoading: boolean }) {
  const [text, setText] = useState("")
  const inputRef = useRef<HTMLInputElement>(null)

  const handleMouseDown = async () => {
    await window.electronAPI?.requestFocus()
    requestAnimationFrame(() => inputRef.current?.focus())
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!text.trim() || isLoading) return
    onSend(text.trim())
    setText("")
    window.electronAPI?.releaseFocus()
  }

  return (
    <form onSubmit={handleSubmit} className="flex gap-1.5">
      <input
        ref={inputRef}
        type="text"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onMouseDown={handleMouseDown}
        onBlur={() => window.electronAPI?.releaseFocus()}
        placeholder={isLoading ? "Thinking…" : "Type a message…"}
        disabled={isLoading}
        className="flex-1 bg-white/5 border border-white/10 rounded-md px-3 py-1.5 text-[13px] text-white placeholder-white/25 focus:outline-none focus:border-white/20 disabled:opacity-50 interactive"
      />
      <button
        type="submit"
        disabled={!text.trim() || isLoading}
        className="px-3 py-1.5 bg-blue-500/20 text-blue-400 rounded-md text-[13px] font-medium hover:bg-blue-500/30 disabled:opacity-30 disabled:cursor-not-allowed transition-all interactive"
      >
        Send
      </button>
    </form>
  )
}

// ─── Screenshot Strip (with ✕ remove buttons) ────────────────────────────────

function ScreenshotStrip({
  screenshots,
  onRemove,
}: {
  screenshots: Array<{ path: string; preview: string }>
  onRemove: (path: string) => void
}) {
  if (screenshots.length === 0) return null

  return (
    <div className="flex gap-1.5 overflow-x-auto py-1.5 px-1 mx-1 shrink-0">
      {screenshots.map((s, i) => (
        <div key={s.path} className="relative group shrink-0">
          <img
            src={s.preview}
            alt={`Screenshot ${i + 1}`}
            className="h-10 rounded-md border border-white/10 opacity-60 group-hover:opacity-100 transition-opacity"
          />
          <button
            onClick={() => onRemove(s.path)}
            className="absolute -top-1 -right-1 w-4 h-4 bg-red-500/80 hover:bg-red-500 text-white rounded-full text-[8px] flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity interactive"
            title="Remove screenshot"
          >
            ✕
          </button>
        </div>
      ))}
    </div>
  )
}

// ─── Main Page ────────────────────────────────────────────────────────────────

export default function Assistant() {
  const {
    mode, toggles, messages, screenshots, isLoading,
    setMode, setToggle, sendMessage, clearContext, removeScreenshot,
  } = useAssistant()

  const [showSettings, setShowSettings] = useState(false)
  const [settings, setSettings] = useState<AppSettings>({ model: "gemini-flash", priorContext: "" })
  const [ghostMode, setGhostMode] = useState(false)

  // Load settings on mount
  useEffect(() => {
    window.electronAPI?.getSettings().then((res) => {
      if (res.success && res.data) setSettings(res.data)
    })
  }, [])

  // Ghost mode — subscribe to passthrough toggle from main process
  useEffect(() => {
    const unsub = window.electronAPI?.onPassthroughChanged((enabled) => setGhostMode(enabled))
    return () => unsub?.()
  }, [])

  const handleSaveSettings = (newSettings: AppSettings) => {
    setSettings(newSettings)
    window.electronAPI?.saveSettings(newSettings)
  }

  const handleFreshSession = () => {
    clearContext()
  }

  // Audio capture hooks
  useAudioCapture({ source: "system_audio", enabled: toggles.systemAudio })
  useAudioCapture({ source: "mic", enabled: toggles.mic })

  const messagesEndRef = useRef<HTMLDivElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const chatScrollRef = useRef<HTMLDivElement>(null)
  const prevMsgCountRef = useRef(0)
  const streamingScrolledRef = useRef(false)

  // Smart scroll: scroll to start of new AI response during streaming,
  // scroll to bottom for other new messages (user, system, etc.)
  useEffect(() => {
    const prevCount = prevMsgCountRef.current
    prevMsgCountRef.current = messages.length

    // New message was added
    if (messages.length > prevCount) {
      const lastMsg = messages.at(-1)
      if (lastMsg?.role === "ai" && isLoading) {
        // Streaming just started — scroll so the new AI bubble is at the top of the viewport
        streamingScrolledRef.current = true
        // Use a slight delay so the DOM element is rendered
        requestAnimationFrame(() => {
          const chatEl = chatScrollRef.current
          if (!chatEl) return
          // Find the last message bubble element
          const bubbles = chatEl.querySelectorAll("[data-msg]")
          const lastBubble = bubbles[bubbles.length - 1]
          if (lastBubble) {
            lastBubble.scrollIntoView({ behavior: "smooth", block: "start" })
          }
        })
      } else {
        // Non-streaming message (user sent, transcription, error) — scroll to bottom
        streamingScrolledRef.current = false
        messagesEndRef.current?.scrollIntoView({ behavior: "smooth" })
      }
    }

    // Content updated on existing message (streaming chunk) — don't auto-scroll
  }, [messages, isLoading])

  // Height reporting for Electron window resizing
  useEffect(() => {
    if (!containerRef.current) return
    const update = () => {
      if (!containerRef.current) return
      const { scrollWidth: width, scrollHeight: height } = containerRef.current
      window.electronAPI?.updateContentDimensions({ width, height })
    }
    const ro = new ResizeObserver(update)
    const mo = new MutationObserver(update)
    ro.observe(containerRef.current)
    mo.observe(containerRef.current, { childList: true, subtree: true, attributes: true, characterData: true })
    update()
    return () => { ro.disconnect(); mo.disconnect() }
  }, [])

  return (
    <div ref={containerRef} className="flex flex-col h-screen relative">
      {/* Ghost mode indicator — shown when Ctrl+Shift+M passthrough is active */}
      {ghostMode && (
        <div className="absolute inset-x-0 top-0 z-50 flex items-center justify-center py-1 pointer-events-none">
          <div className="flex items-center gap-1.5 bg-amber-500/20 border border-amber-400/30 text-amber-300/90 text-[10px] font-medium px-2.5 py-1 rounded-full backdrop-blur-sm">
            <span className="text-[11px]">👻</span>
            <span>GHOST MODE</span>
            <kbd className="bg-amber-400/15 border border-amber-400/20 px-1 py-0.5 rounded text-[9px] font-mono ml-0.5">Ctrl+Shift+M</kbd>
            <span className="opacity-60">to exit</span>
          </div>
        </div>
      )}

      {/* Settings modal */}
      <SettingsModal
        open={showSettings}
        onClose={() => setShowSettings(false)}
        settings={settings}
        onSave={handleSaveSettings}
      />

      {/* Control bar: Mode (left) | Audio toggles (center) | Fresh + Settings + Exit (right) */}
      <div className="liquid-glass-bar flex items-center justify-between px-2.5 draggable-area shrink-0">
        {/* Left: mode switch */}
        <ModeSwitch mode={mode} onChange={setMode} />

        {/* Center: audio toggles */}
        <AudioToggles toggles={toggles} onChange={setToggle} />

        {/* Right: Fresh session + Settings + Exit */}
        <div className="flex items-center gap-1">
          {/* Fresh Session */}
          <button
            onClick={handleFreshSession}
            className="flex items-center gap-1 px-2 py-1 text-[10px] text-white/35 hover:text-white/65 hover:bg-white/5 rounded-md transition-all interactive"
            title="Fresh session (Ctrl+R)"
          >
            <span>♻️</span>
          </button>

          {/* Settings gear */}
          <button
            onClick={() => setShowSettings(!showSettings)}
            className="text-white/30 hover:text-white/60 interactive w-7 h-7 flex items-center justify-center rounded-md hover:bg-white/5 transition-all"
            title="Settings"
          >
            <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor">
              <path d="M9.405 1.05c-.413-1.4-2.397-1.4-2.81 0l-.1.34a1.464 1.464 0 01-2.105.872l-.31-.17c-1.283-.698-2.686.705-1.987 1.987l.169.311c.446.82.023 1.841-.872 2.105l-.34.1c-1.4.413-1.4 2.397 0 2.81l.34.1a1.464 1.464 0 01.872 2.105l-.17.31c-.698 1.283.705 2.686 1.987 1.987l.311-.169a1.464 1.464 0 012.105.872l.1.34c.413 1.4 2.397 1.4 2.81 0l.1-.34a1.464 1.464 0 012.105-.872l.31.17c1.283.698 2.686-.705 1.987-1.987l-.169-.311a1.464 1.464 0 01.872-2.105l.34-.1c1.4-.413 1.4-2.397 0-2.81l-.34-.1a1.464 1.464 0 01-.872-2.105l.17-.31c.698-1.283-.705-2.686-1.987-1.987l-.311.169a1.464 1.464 0 01-2.105-.872l-.1-.34zM8 10.93a2.929 2.929 0 110-5.858 2.929 2.929 0 010 5.858z" />
            </svg>
          </button>

          {/* Exit */}
          <button
            onClick={() => window.electronAPI?.quitApp()}
            className="text-red-400/40 hover:text-red-400 hover:bg-red-500/10 interactive w-7 h-7 flex items-center justify-center rounded-md transition-all"
            title="Exit (quit app)"
          >
            <svg width="9" height="9" viewBox="0 0 10 10" fill="currentColor">
              <path d="M1.7 0.3a1 1 0 00-1.4 1.4L3.6 5 0.3 8.3a1 1 0 001.4 1.4L5 6.4l3.3 3.3a1 1 0 001.4-1.4L6.4 5l3.3-3.3a1 1 0 00-1.4-1.4L5 3.6 1.7 0.3z" />
            </svg>
          </button>
        </div>
      </div>

      {/* Screenshots strip with remove buttons */}
      <ScreenshotStrip screenshots={screenshots} onRemove={removeScreenshot} />

      {/* Messages — scrollable area */}
      <div ref={chatScrollRef} className="liquid-glass chat-container flex-1 overflow-y-auto mx-1 mb-1 p-2 space-y-1.5 min-h-0">
        {messages.length === 0 && !isLoading && (
          <div className="text-center text-white/20 text-xs py-8 leading-5">
            {mode === "autopilot" ? (
              <>Listening for questions… Enable audio toggles to start.<br />Take a screenshot (Ctrl+H)</>
            ) : (
              <>Type a message or enable mic to chat.<br />Take a screenshot (Ctrl+H)</>
            )}
          </div>
        )}

        {messages.map((msg) => (
          <MessageBubble key={msg.id} message={msg} />
        ))}

        {isLoading && (
          <div className="flex items-center gap-2 text-white/35 text-xs py-2 px-2.5">
            <div className="flex gap-1">
              <div className="w-1 h-1 bg-white/40 rounded-full animate-pulse" />
              <div className="w-1 h-1 bg-white/40 rounded-full animate-pulse" style={{ animationDelay: "0.15s" }} />
              <div className="w-1 h-1 bg-white/40 rounded-full animate-pulse" style={{ animationDelay: "0.3s" }} />
            </div>
            Thinking…
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Chat input (only in chat mode) */}
      {mode === "chat" && (
        <div className="px-1 pb-1.5 pt-0.5 shrink-0">
          <ChatInput onSend={sendMessage} isLoading={isLoading} />
        </div>
      )}
    </div>
  )
}
