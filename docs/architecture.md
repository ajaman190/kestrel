# Kestrel Architecture

Electron desktop AI assistant with Multi-layer stealth system hides from screen capture and proctoring.
Two modes:

- **Autopilot** (listens to system audio, auto-generates interview answers)
- **Chat** (general assistant with screen/audio context).

## Tech Stack

| Layer   | Tech                                                                    |
| ------- | ----------------------------------------------------------------------- |
| Runtime | Electron (main + renderer)                                              |
| UI      | React 18, TypeScript, Tailwind CSS                                      |
| Bundler | Vite (renderer), tsc (main)                                             |
| LLM     | Gemini REST (primary, Google Search grounding), Groq (fallback cascade) |
| STT     | Deepgram Nova-3 (primary), AssemblyAI Universal-2 (fallback)            |
| Vision  | Gemini Vision (screenshots), Gemini Audio                               |
| Storage | JSON in userData, markdown prompts in `electron/app-prompts/`           |

## Architecture Diagram

```mermaid
flowchart TB
  subgraph Renderer["Renderer — React + Vite"]
    UI["Assistant.tsx — UI + settings"]
    UA["useAssistant — state + IPC listeners"]
    VAD["useAudioCapture — VAD engine"]
    UI --> UA
    UI --> VAD
  end

  subgraph Bridge["Electron IPC Bridge"]
    PL["preload.ts — contextBridge"]
    IH["ipc.ts — ipcMain handlers"]
  end

  subgraph Services["Service Layer"]
    AS["AssistantService — orchestrator"]
    CM["ContextManager — rolling context + prompt builder"]
    LLM["LLMService — Gemini/Groq waterfall"]
    STT["STTService — Deepgram/AssemblyAI waterfall"]
    CS["CaptureService — window + screenshots"]
    SS["SettingsService — persistent config"]
    ST["StealthService — anti-detection"]
  end

  subgraph APIs["External APIs"]
    Gemini["Gemini REST API"]
    Groq["Groq API"]
    DG["Deepgram"]
    AAI["AssemblyAI"]
  end

  %% Renderer → IPC
  UA -- "send-message, set-mode, set-toggle" --> PL
  VAD -- "speech-detected (base64 audio)" --> PL
  PL -- "ipcRenderer.invoke" --> IH

  %% IPC → Services
  IH -- "onUserMessage / onSpeechDetected" --> AS
  IH -- "takeScreenshot" --> CS
  IH -- "get/save" --> SS

  %% AssistantService orchestration
  AS -- "transcribeBase64()" --> STT
  AS -- "buildAutopilotPrompt() / buildChatPrompt()" --> CM
  AS -- "generateTextStream()" --> LLM
  AS -- "analyzeImages()" --> LLM
  AS -- "addHeard / addSeen / addChatAI" --> CM
  AS -- "getPriorContext()" --> SS

  %% Stealth
  CS -- "applyToWindow / requestFocus / releaseFocus" --> ST

  %% External calls
  LLM -- "Gemini grounded → Groq cascade → Gemini plain" --> Gemini & Groq
  STT -- "Deepgram (3 retries) → AssemblyAI (2 retries)" --> DG & AAI

  %% Events back to renderer (dashed = push via webContents.send)
  AS -. "response-start / chunk / complete, transcription" .-> UA
  CS -. "screenshot-taken" .-> UA
```

Data flows down via `ipcRenderer.invoke()`. Events flow up via `webContents.send()` (dashed lines). AssistantService is the central orchestrator.

## Project Structure

```
electron/
├── main.ts                    # Bootstrap, shortcuts, lifecycle
├── config.ts                  # Env, IPC/event constants, prompt loader
├── ipc.ts                     # IPC handler registration
├── preload.ts                 # contextBridge (electronAPI)
├── app-prompts/
│   ├── autopilot.md           # Interview wingman prompt
│   ├── chat.md                # Desktop assistant prompt
│   └── screenshot-analysis.md # Vision analysis prompt
└── services/
    ├── AssistantService.ts    # Orchestrator
    ├── LLMService.ts          # Gemini → Groq waterfall
    ├── STTService.ts          # Deepgram → AssemblyAI waterfall
    ├── CaptureService.ts      # Window + screenshots + tray
    ├── ContextManager.ts      # Rolling context + prompt assembly
    ├── SettingsService.ts     # Persistent settings
    └── StealthService.ts      # Anti-detection

src/
├── App.tsx
├── main.tsx
├── pages/Assistant.tsx        # Main UI
├── hooks/
│   ├── useAssistant.ts        # State + IPC listeners
│   └── useAudioCapture.ts     # VAD audio capture
└── types/index.ts
```

## Sequence Diagrams

### Autopilot — System Audio → Auto Response

```mermaid
sequenceDiagram
  participant VAD as useAudioCapture
  participant IPC as IPC Bridge
  participant AS as AssistantService
  participant STT as STTService
  participant CM as ContextManager
  participant LLM as LLMService
  participant UI as Renderer

  VAD->>IPC: speechDetected(base64, wav, system_audio)
  IPC->>AS: onSpeechDetected()
  AS->>STT: transcribeBase64()
  Note over STT: Deepgram (3 retries) → AssemblyAI (2 retries)
  STT-->>AS: transcription
  AS->>CM: addHeard(transcription)
  AS-->>UI: emit transcription
  Note over AS: mode=autopilot → auto-respond
  AS-->>UI: emit response-start
  AS->>CM: buildAutopilotPrompt(heard, screenCtx, priorCtx)
  CM-->>AS: ChatMessage[]
  AS->>LLM: generateTextStream(messages)
  Note over LLM: Gemini+Search → Groq cascade → Gemini plain
  loop streaming
    LLM-->>AS: chunk
    AS-->>UI: emit response-chunk
  end
  AS->>CM: addChatAI(response)
  AS-->>UI: emit response-complete
```

### Chat — User Sends a Message

```mermaid
sequenceDiagram
  participant User
  participant UI as Assistant.tsx
  participant IPC as IPC Bridge
  participant AS as AssistantService
  participant CM as ContextManager
  participant LLM as LLMService

  User->>UI: type + send
  UI->>IPC: invoke(send-message, text)
  IPC->>AS: onUserMessage(text)
  AS->>CM: addChatUser(text)
  AS-->>UI: emit response-start
  AS->>CM: buildChatPrompt(message, screenCtx, priorCtx)
  Note over CM: system prompt + prior context + audio/screen context + last 20 messages
  CM-->>AS: ChatMessage[]
  AS->>LLM: generateTextStream(messages)
  loop streaming
    LLM-->>AS: chunk
    AS-->>UI: emit response-chunk
  end
  AS->>CM: addChatAI(response)
  AS-->>UI: emit response-complete
```

### Screenshot Capture

```mermaid
sequenceDiagram
  participant User
  participant Main as main.ts
  participant CS as CaptureService
  participant AS as AssistantService
  participant LLM as LLMService
  participant CM as ContextManager
  participant UI as Renderer

  User->>Main: Ctrl+H
  Main->>CS: takeScreenshot()
  CS->>CS: capture PNG, save to FIFO queue (max 5)
  CS-->>Main: {path, preview}
  Main-->>UI: emit screenshot-taken
  Main->>AS: onScreenshotTaken(path)
  AS->>LLM: analyzeImages([path]) via Gemini Vision
  LLM-->>AS: description
  AS->>CM: addSeen(description)
```

## Services

### AssistantService

Orchestrator. All inputs route through here, dispatched by mode.

- Modes: `autopilot` (auto-respond to heard speech), `chat` (respond to typed/spoken messages)
- Toggles: `screen`, `systemAudio`, `mic`
- Speech routing: system_audio in autopilot → auto-respond; mic in chat → user message
- Manual trigger (Ctrl+Enter): force-generate from current context
- Reset: clears context, screenshots, processing state

### LLMService

Multi-provider waterfall with streaming.

Text waterfall (tries in order):

1. Gemini `gemini-2.5-flash-lite` + Google Search grounding
2. Groq cascade: `gpt-oss-120b` → `llama-3.3-70b` → `llama-4-scout-17b` → `llama-3.1-8b`
3. Gemini `gemini-2.5-flash` plain (last resort)

Multimodal (always Gemini): `analyzeImages()`, `analyzeAudio()`

All calls uses exponential backoff with jitter, retry-after headers, configurable timeouts.

### STTService

1. Deepgram Nova-3 — 3 retries with backoff
2. AssemblyAI Universal-2 — 2 retries (upload → submit → poll)

### ContextManager

Rolling window of 50 entries: `heard`, `seen`, `said`, `chat_user`, `chat_ai`.

- `buildAutopilotPrompt()` — system prompt + prior context + last 5min context + screen + latest heard
- `buildChatPrompt()` — system prompt + prior context + last 3min audio + screen + last 20 messages + current

### CaptureService

- Frameless, transparent, always-on-top `BrowserWindow` with position persistence
- Screenshots via `screenshot-desktop` → FIFO queue (max 5) → base64 previews
- System tray (show/hide, screenshot, quit)
- Delegates stealth to StealthService

### StealthService

Platform-specific anti-detection:

| Layer            | Windows                  | macOS                       | Linux                |
| ---------------- | ------------------------ | --------------------------- | -------------------- |
| Screen capture   | `WDA_EXCLUDEFROMCAPTURE` | `sharingType=none`          | content protection   |
| Window enum      | `WS_EX_TOOLWINDOW`       | Hidden from Mission Control | `SKIP_TASKBAR/PAGER` |
| Active window    | `WS_EX_NOACTIVATE`       | `dock.hide()`               | Notification type    |
| Process disguise | Empty title              | `dock.hide()`               | `/proc/self/comm`    |

- Focus guard: blurs after 150ms grace period to prevent foreground detection
- Watchdog: re-enforces stealth every 2s (Electron-native, no PowerShell)
- Focus API: `requestFocus()` / `releaseFocus()` for keyboard input

### SettingsService

JSON at `userData/settings.json`: `model` (selected LLM) and `priorContext` (user background info).

## Keyboard Shortcuts

| Shortcut         | Action               |
| ---------------- | -------------------- |
| Ctrl+B           | Toggle visibility    |
| Ctrl+H           | Screenshot           |
| Ctrl+Enter       | Force-generate       |
| Ctrl+R           | Reset session        |
| Ctrl+Arrow       | Move window          |
| Ctrl+Shift+Space | Center + show        |
| Ctrl+Shift+I     | Toggle click-through |
