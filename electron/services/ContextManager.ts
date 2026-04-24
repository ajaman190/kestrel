// ─── ContextManager: unified rolling context from all inputs ──────────────────

import { v4 as uuid } from "uuid"
import type { ChatMessage } from "../../src/types"
import { AUTOPILOT_PROMPT, CHAT_PROMPT } from "../config"

// ─── Types ────────────────────────────────────────────────────────────────────

export type ContextEntryType = "heard" | "seen" | "said" | "chat_user" | "chat_ai"

export interface ContextEntry {
  id: string
  timestamp: number
  type: ContextEntryType
  content: string
  source: "system_audio" | "mic" | "screen" | "keyboard"
}

// ─── Class ────────────────────────────────────────────────────────────────────

export class ContextManager {
  private entries: ContextEntry[] = []
  private readonly maxEntries = 50

  // ─── Add Context ────────────────────────────────────────────────────────────

  addHeard(transcription: string): void {
    if (!transcription.trim()) return
    this.push({ type: "heard", content: transcription, source: "system_audio" })
  }

  addSeen(description: string): void {
    if (!description.trim()) return
    this.push({ type: "seen", content: description, source: "screen" })
  }

  addSaid(transcription: string): void {
    if (!transcription.trim()) return
    this.push({ type: "said", content: transcription, source: "mic" })
  }

  addChatUser(message: string): void {
    if (!message.trim()) return
    this.push({ type: "chat_user", content: message, source: "keyboard" })
  }

  addChatAI(response: string): void {
    if (!response.trim()) return
    this.push({ type: "chat_ai", content: response, source: "keyboard" })
  }

  // ─── Build Prompts ─────────────────────────────────────────────────────────

  /**
   * Build messages array for Autopilot mode.
   * Includes system prompt, recent context, latest heard speech, and instruction.
   */
  buildAutopilotPrompt(latestHeard: string, screenContext?: string, priorContext?: string): ChatMessage[] {
    const recentContext = this.formatRecentContext(5 * 60 * 1000) // last 5 min
    
    let userContent = ""

    if (priorContext) {
      userContent += `User background context:\n${priorContext}\n\n`
    }
    
    if (recentContext) {
      userContent += `Recent conversation context:\n${recentContext}\n\n`
    }
    
    if (screenContext) {
      userContent += `Currently visible on screen: ${screenContext}\n\n`
    }
    
    userContent += `Latest question/statement just heard:\n"${latestHeard}"\n\n`
    userContent += `Generate the response the user should say out loud. First person.`

    return [
      { role: "system", content: AUTOPILOT_PROMPT },
      { role: "user", content: userContent },
    ]
  }

  /**
   * Build messages array for Chat mode.
   * Includes system prompt, screen/audio context, chat history, and current message.
   */
  buildChatPrompt(userMessage: string, screenContext?: string, priorContext?: string): ChatMessage[] {
    const messages: ChatMessage[] = [
      { role: "system", content: CHAT_PROMPT },
    ]

    // Add prior context if set
    if (priorContext) {
      messages.push({
        role: "user",
        content: `[User background context]\n${priorContext}`,
      })
      messages.push({
        role: "assistant",
        content: "I'll keep your background context in mind.",
      })
    }

    // Add recent audio context if any
    const recentHeard = this.getRecentByType("heard", 3 * 60 * 1000) // last 3 min
    if (recentHeard.length > 0) {
      const audioContext = recentHeard.map((e) => e.content).join("\n")
      messages.push({
        role: "user",
        content: `[Audio context — recently heard on system audio]\n${audioContext}`,
      })
      messages.push({
        role: "assistant",
        content: "I'll keep that audio context in mind.",
      })
    }

    // Add screen context if available
    if (screenContext) {
      messages.push({
        role: "user",
        content: `[Screen context — currently visible]\n${screenContext}`,
      })
      messages.push({
        role: "assistant",
        content: "I can see what's on your screen. How can I help?",
      })
    }

    // Add chat history (last 10 exchanges)
    const chatEntries = this.entries.filter(
      (e) => e.type === "chat_user" || e.type === "chat_ai"
    )
    const recentChat = chatEntries.slice(-20) // last 10 exchanges = 20 messages
    for (const entry of recentChat) {
      messages.push({
        role: entry.type === "chat_user" ? "user" : "assistant",
        content: entry.content,
      })
    }

    // Add current message
    messages.push({ role: "user", content: userMessage })

    return messages
  }

  // ─── Retrieve ───────────────────────────────────────────────────────────────

  getRecent(windowMs?: number): ContextEntry[] {
    const cutoff = windowMs ? Date.now() - windowMs : 0
    return this.entries.filter((e) => e.timestamp >= cutoff)
  }

  getRecentByType(type: ContextEntryType, windowMs?: number): ContextEntry[] {
    return this.getRecent(windowMs).filter((e) => e.type === type)
  }

  getLatestSeen(): string | null {
    const seen = this.entries.filter((e) => e.type === "seen")
    return seen.length > 0 ? seen[seen.length - 1].content : null
  }

  getEntryCount(): number {
    return this.entries.length
  }

  // ─── Manage ─────────────────────────────────────────────────────────────────

  clear(): void {
    this.entries = []
    console.log("[Context] Cleared all context")
  }

  // ─── Private ────────────────────────────────────────────────────────────────

  private push(entry: Omit<ContextEntry, "id" | "timestamp">): void {
    this.entries.push({
      ...entry,
      id: uuid(),
      timestamp: Date.now(),
    })
    this.prune()
  }

  private prune(): void {
    if (this.entries.length > this.maxEntries) {
      this.entries = this.entries.slice(-this.maxEntries)
    }
  }

  private formatRecentContext(windowMs: number): string {
    const recent = this.getRecent(windowMs)
    if (recent.length === 0) return ""

    return recent
      .map((e) => {
        const ago = Math.round((Date.now() - e.timestamp) / 1000)
        const agoStr = ago < 60 ? `${ago}s ago` : `${Math.round(ago / 60)}m ago`
        switch (e.type) {
          case "heard":     return `[HEARD ${agoStr}] "${e.content}"`
          case "seen":      return `[SCREEN ${agoStr}] ${e.content}`
          case "said":      return `[YOU SAID ${agoStr}] "${e.content}"`
          case "chat_user": return `[YOU TYPED ${agoStr}] "${e.content}"`
          case "chat_ai":   return `[AI REPLIED ${agoStr}] "${e.content}"`
        }
      })
      .join("\n")
  }
}
