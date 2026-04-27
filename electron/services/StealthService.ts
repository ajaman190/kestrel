// StealthService: Win32 stealth + keyboard routing bridge

import { app, BrowserWindow } from "electron"
import { spawn, execFile } from "child_process"
import type { ChildProcessWithoutNullStreams } from "child_process"
import fs from "node:fs"

const DISGUISE: Record<string, string> = {
  win32: "Windows Shell Experience Host",
  darwin: "WindowServer",
  linux: "gnome-shell",
}

const DISGUISE_NAME = DISGUISE[process.platform] ?? "system"

const WIN32_TYPES = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class Win32Interop {
    [DllImport("user32.dll", SetLastError=true)]
    public static extern bool SetWindowDisplayAffinity(IntPtr hWnd, uint dwAffinity);

    [DllImport("dwmapi.dll")]
    public static extern int DwmSetWindowAttribute(IntPtr hwnd, uint attr, ref int val, uint size);

    [DllImport("user32.dll", EntryPoint="GetWindowLongPtrW")]
    public static extern long GetWindowLongPtr(IntPtr hWnd, int nIndex);

    [DllImport("user32.dll", EntryPoint="SetWindowLongPtrW")]
    public static extern long SetWindowLongPtr(IntPtr hWnd, int nIndex, long dwNewLong);

    [DllImport("user32.dll")]
    public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);

    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    public static extern bool SetWindowText(IntPtr hWnd, string text);

    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, IntPtr lpdwProcessId);

    [DllImport("user32.dll")]
    public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);

    [DllImport("user32.dll")]
    public static extern IntPtr SetFocus(IntPtr hWnd);
}
"@ -ErrorAction SilentlyContinue
`

//
// PS bridge stdin commands: focus:<hwnd> | release:<hwnd>:<prevH>:<threadId> | exit
function buildCombinedScript(hwnd: string): string {
  return `${WIN32_TYPES}
$h = [IntPtr][Int64]${hwnd}

# Phase 1: Apply stealth layers
[Win32Interop]::SetWindowDisplayAffinity($h, 0x11) | Out-Null
$v = 1; [Win32Interop]::DwmSetWindowAttribute($h, 12, [ref]$v, 4) | Out-Null
$s = [Win32Interop]::GetWindowLongPtr($h, -20)
[Win32Interop]::SetWindowLongPtr($h, -20, $s -bor 0x80 -bor 0x80000 -bor 0x08000000) | Out-Null
[Win32Interop]::SetWindowPos($h, [IntPtr](-1), 0, 0, 0, 0, 0x13) | Out-Null
[Win32Interop]::SetWindowText($h, '') | Out-Null
Write-Host "init-ok"
[Console]::Out.Flush()

# Phase 2: Bridge loop â€” AttachThreadInput keyboard routing
Write-Host "ready"
[Console]::Out.Flush()
while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line -or $line -eq 'exit') { break }
    $parts = $line.Split(':')
    if ($parts.Count -lt 2) { Write-Host 'err'; [Console]::Out.Flush(); continue }
    $cmd  = $parts[0]
    $ourH = [IntPtr][Int64]$parts[1]
    $ourT = [Win32Interop]::GetWindowThreadProcessId($ourH, [IntPtr]::Zero)
    if ($cmd -eq 'focus') {
        $fgH  = [Win32Interop]::GetForegroundWindow()
        $fgT  = [Win32Interop]::GetWindowThreadProcessId($fgH, [IntPtr]::Zero)
        [Win32Interop]::AttachThreadInput($ourT, $fgT, $true)  | Out-Null
        [Win32Interop]::SetFocus($ourH) | Out-Null
        Write-Host "ok:$([Int64]$fgH):$fgT"
        [Console]::Out.Flush()
    } elseif ($cmd -eq 'release' -and $parts.Count -ge 4) {
        $prevH = [IntPtr][Int64]$parts[2]
        $fgT   = [uint32]$parts[3]
        [Win32Interop]::SetFocus($prevH)  | Out-Null
        [Win32Interop]::AttachThreadInput($ourT, $fgT, $false) | Out-Null
        Write-Host 'ok'
        [Console]::Out.Flush()
    } else {
        Write-Host 'err'
        [Console]::Out.Flush()
    }
}
`
}

function getNativeHandle(win: BrowserWindow): string {
  const buf = win.getNativeWindowHandle()
  if (process.arch === "x64" || process.arch === "arm64") {
    return buf.readBigUInt64LE(0).toString()
  }
  return buf.readUInt32LE(0).toString()
}

function runXProp(windowId: string, args: string[]): Promise<void> {
  return new Promise((resolve) => {
    execFile("xprop", ["-id", windowId, ...args], { timeout: 5_000 }, (err) => {
      if (err) console.warn("[Stealth] xprop:", err.message)
      resolve()
    })
  })
}

export class StealthService {
  private hwnd: string | null = null
  private watchdogTimer: ReturnType<typeof setInterval> | null = null
  private enabled = true
  private focusAllowed = false
  private focusGuardTimeout: ReturnType<typeof setTimeout> | null = null

  private psBridge: ChildProcessWithoutNullStreams | null = null
  private bridgeReady = false
  private bridgeBuffer = ""
  private bridgeQueue: Array<(response: string) => void> = []
  // Saved fg thread ID for release (set per requestFocus call)
  private savedFgHwnd: string | null = null
  private savedFgThreadId: string | null = null

  async applyToWindow(win: BrowserWindow): Promise<void> {
    console.log("[Stealth] Applying full stealthâ€¦")
    this.hwnd = null

    win.setContentProtection(true)
    win.setTitle("")
    win.on("page-title-updated", (e) => e.preventDefault())
    app.setName(DISGUISE_NAME)
    process.title = DISGUISE_NAME

    this.installFocusGuard(win)

    if (process.platform === "win32") {
      // WS_EX_NOACTIVATE set ONCE here and NEVER removed â€” not even during
      // typing. Keyboard routing is handled by AttachThreadInput in bridge.
      win.setFocusable(false)

      const hwnd = this.getHandle(win)
      console.log(`[Stealth] HWND ${hwnd} â€” spawning combined stealth+bridgeâ€¦`)
      await this.spawnBridge(hwnd)
    }

    if (process.platform === "darwin") {
      win.setAlwaysOnTop(true, "screen-saver", 1)
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
      if (typeof win.setHiddenInMissionControl === "function") {
        win.setHiddenInMissionControl(true)
      }
      app.dock?.hide()
      console.log("[Stealth] macOS: full stealth (screen-saver + dock.hide + missionCtrl)")
    }

    if (process.platform === "linux") {
      win.setAlwaysOnTop(true, "screen-saver")
      win.setSkipTaskbar(true)

      try {
        fs.writeFileSync("/proc/self/comm", "gnome-shell\n")
      } catch {
        // Non-fatal
      }

      if (process.env.XDG_SESSION_TYPE !== "wayland") {
        const xid = this.getLinuxWindowId(win)
        if (xid) {
          await runXProp(xid, [
            "-f", "_NET_WM_WINDOW_TYPE", "32a",
            "-set", "_NET_WM_WINDOW_TYPE", "_NET_WM_WINDOW_TYPE_NOTIFICATION",
          ])
          await runXProp(xid, [
            "-f", "_NET_WM_STATE", "32a",
            "-set", "_NET_WM_STATE",
            "_NET_WM_STATE_SKIP_TASKBAR,_NET_WM_STATE_SKIP_PAGER,_NET_WM_STATE_ABOVE",
          ])
          console.log("[Stealth] Linux/X11: window type NOTIFICATION + state hints set")
        }
      }
      console.log("[Stealth] Linux: stealth applied (best-effort)")
    }

    console.log("[Stealth] Full stealth applied âœ“")
  }
  private spawnBridge(hwnd: string): Promise<void> {
    return new Promise((resolve) => {
      const ps = spawn(
        "powershell",
        ["-NonInteractive", "-NoProfile", "-WindowStyle", "Hidden",
          "-Command", buildCombinedScript(hwnd)],
        { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] }
      ) as ChildProcessWithoutNullStreams

      this.psBridge = ps
      let initOk = false
      let resolved = false

      ps.stdout.on("data", (chunk: Buffer) => {
        this.bridgeBuffer += chunk.toString()
        const lines = this.bridgeBuffer.split("\n")
        this.bridgeBuffer = lines.pop() ?? ""

        for (const line of lines) {
          const t = line.trim()
          if (!t) continue

          if (!initOk && t === "init-ok") {
            initOk = true
            console.log("[Stealth] Win32 stealth applied")
            continue
          }
          if (!this.bridgeReady && t === "ready") {
            this.bridgeReady = true
            console.log("[Stealth] PS bridge ready â€” AttachThreadInput routing active")
            if (!resolved) { resolved = true; resolve() }
            continue
          }
          // Bridge command responses (ok:... or err)
          if (this.bridgeQueue.length > 0) {
            const cb = this.bridgeQueue.shift()!
            cb(t)
          }
        }
      })

      ps.stderr.on("data", (d: Buffer) => {
        const msg = d.toString().trim()
        if (msg) console.error("[Stealth] PS stderr:", msg)
      })

      ps.on("error", (err) => {
        console.error("[Stealth] PS bridge error:", err.message)
        this.psBridge = null
        this.bridgeReady = false
        if (!resolved) { resolved = true; resolve() } // don't hang app
      })

      ps.on("exit", (code) => {
        console.warn("[Stealth] PS bridge exited:", code)
        this.psBridge = null
        this.bridgeReady = false
      })

      // Safety timeout â€” if PS takes > 8s, unblock anyway
      setTimeout(() => {
        if (!resolved) { resolved = true; resolve() }
      }, 8_000)
    })
  }

  private bridgeCommand(cmd: string): Promise<string> {
    return new Promise((resolve) => {
      if (!this.psBridge || !this.bridgeReady) {
        resolve("err")
        return
      }
      this.bridgeQueue.push(resolve)
      this.psBridge.stdin.write(cmd + "\n")
    })
  }

  reapplyAfterShow(win: BrowserWindow): void {
    if (!this.enabled || !win || win.isDestroyed()) return

    win.setContentProtection(true)
    win.setTitle("")

    if (process.platform === "darwin") {
      win.setAlwaysOnTop(true, "screen-saver", 1)
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
      if (typeof win.setHiddenInMissionControl === "function") {
        win.setHiddenInMissionControl(true)
      }
    } else {
      win.setAlwaysOnTop(true, "screen-saver")
    }
  }

  startWatchdog(win: BrowserWindow): void {
    this.stopWatchdog()

    this.watchdogTimer = setInterval(() => {
      if (!this.enabled || !win || win.isDestroyed()) {
        this.stopWatchdog()
        return
      }

      win.setContentProtection(true)
      win.setTitle("")

      if (process.platform === "darwin") {
        win.setAlwaysOnTop(true, "screen-saver", 1)
        win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
        if (typeof win.setHiddenInMissionControl === "function") {
          win.setHiddenInMissionControl(true)
        }
        app.dock?.hide()
      } else {
        win.setAlwaysOnTop(true, "screen-saver")
      }
    }, 2_000)

    console.log("[Stealth] Watchdog started (2s, Electron-native only)")
  }

  stopWatchdog(): void {
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer)
      this.watchdogTimer = null
    }
  }


  async requestFocus(win: BrowserWindow): Promise<void> {
    if (!win || win.isDestroyed()) return

    this.focusAllowed = true
    if (this.focusGuardTimeout) {
      clearTimeout(this.focusGuardTimeout)
      this.focusGuardTimeout = null
    }

    if (process.platform === "win32") {
      if (this.psBridge && this.bridgeReady) {
        // AttachThreadInput path â€” WS_EX_NOACTIVATE never changes
        const hwnd = this.getHandle(win)
        const resp = await this.bridgeCommand(`focus:${hwnd}`)
        // resp = "ok:<fgHwnd>:<fgThreadId>"
        if (resp.startsWith("ok:")) {
          const parts = resp.split(":")
          this.savedFgHwnd = parts[1] ?? null
          this.savedFgThreadId = parts[2] ?? null
        }
      } else {
        // Bridge not ready â€” fallback (less ideal: briefly becomes foreground)
        console.warn("[Stealth] Bridge unavailable, using fallback focus")
        win.setFocusable(true)
        win.focus()
      }
    } else {
      win.focus()
    }
  }
  async releaseFocus(win: BrowserWindow): Promise<void> {
    if (!win || win.isDestroyed()) return

    this.focusAllowed = false

    if (process.platform === "win32") {
      if (this.psBridge && this.bridgeReady && this.savedFgHwnd && this.savedFgThreadId) {
        // Detach: restore keyboard to exam window, no SetForegroundWindow
        const hwnd = this.getHandle(win)
        await this.bridgeCommand(`release:${hwnd}:${this.savedFgHwnd}:${this.savedFgThreadId}`)
        this.savedFgHwnd = null
        this.savedFgThreadId = null
      } else if (!this.psBridge || !this.bridgeReady) {
        // Fallback path cleanup
        win.blur()
        win.setFocusable(false)
      }
    } else {
      win.blur()
    }

    win.setContentProtection(true)
  }

  isEnabled(): boolean {
    return this.enabled
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled
    if (!enabled) this.stopWatchdog()
  }

  dispose(): void {
    this.stopWatchdog()
    if (this.psBridge) {
      try { this.psBridge.stdin.write("exit\n") } catch { }
      this.psBridge.kill()
      this.psBridge = null
    }
  }

  private installFocusGuard(win: BrowserWindow): void {
    win.on("focus", () => {
      if (!this.focusAllowed && this.enabled) {
        if (this.focusGuardTimeout) clearTimeout(this.focusGuardTimeout)

        this.focusGuardTimeout = setTimeout(() => {
          this.focusGuardTimeout = null
          if (!this.focusAllowed && this.enabled && win && !win.isDestroyed()) {
            win.blur()
          }
        }, 150)
      }
    })
  }

  private getHandle(win: BrowserWindow): string {
    if (!this.hwnd) {
      this.hwnd = getNativeHandle(win)
    }
    return this.hwnd
  }

  private getLinuxWindowId(win: BrowserWindow): string | null {
    try {
      const buf = win.getNativeWindowHandle()
      const id = buf.readUInt32LE(0)
      return `0x${id.toString(16)}`
    } catch {
      return null
    }
  }
}
