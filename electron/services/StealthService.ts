// ─── StealthService: comprehensive anti-detection for proctoring evasion ──────
//
// ┌────────────────────────────────────────────────────────────────────────────┐
// │ Layer            │ Windows 11          │ macOS 14+       │ Linux          │
// ├────────────────────────────────────────────────────────────────────────────┤
// │ Screen capture   │ WDA_EXCLUDE (0x11)  │ sharingType=none│ best-effort    │
// │                  │ + setContentProtect │ + setContentProt│ setContentProt │
// │ Window enum      │ WS_EX_TOOLWINDOW    │ hiddenMissionCtl│ SKIP_TASKBAR   │
// │                  │ WS_EX_LAYERED       │                 │ SKIP_PAGER     │
// │ Active window    │ setFocusable(false) │ dock.hide()     │ NOTIFICATION   │
// │                  │ → WS_EX_NOACTIVATE  │ → accessory pol │ window type    │
// │ Process disguise │ empty title + name  │ dock.hide()     │ /proc/self/comm│
// │ DWM/Peek         │ DWMWA_PEEK (12)     │ n/a             │ n/a            │
// │ Always on top    │ HWND_TOPMOST + API  │ screen-saver lv │ screen-saver   │
// │ Watchdog (2s)    │ Electron-native     │ Electron-native │ Electron-native│
// └────────────────────────────────────────────────────────────────────────────┘
//
// Focus management (Windows):
//   setFocusable(false) prevents the window from becoming the foreground
//   window — proctoring's GetForegroundWindow() returns the exam window.
//   Mouse clicks still work. For keyboard input (Chat mode), the renderer
//   calls requestFocus() before typing and releaseFocus() after.
//
// macOS ScreenCaptureKit:
//   macOS 14+ (Sonoma): sharingType=none now blocks ScreenCaptureKit ✓
//   macOS 13 and earlier: ScreenCaptureKit CAN bypass sharingType=none.
//   dock.hide() sets NSApp.activationPolicy = .accessory, so the app is
//   NOT reported by NSWorkspace.frontmostApplication.
//
// Watchdog:
//   Uses ONLY Electron-native APIs (no PowerShell). This eliminates detectable
//   powershell.exe process spawning from the watchdog cycle. PowerShell is used
//   exactly ONCE at startup for Win32 layers with no Electron equivalent.

import { app, BrowserWindow } from "electron"
import { execFile } from "child_process"
import fs from "node:fs"

// ─── Process disguise names (blend with real system processes) ─────────────────

const DISGUISE: Record<string, string> = {
  win32: "Windows Shell Experience Host",
  darwin: "WindowServer",
  linux: "gnome-shell",
}

const DISGUISE_NAME = DISGUISE[process.platform] ?? "system"

// ─── C# interop (Windows only — compiled once, used once at startup) ──────────

const WIN32_TYPES = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class StealthAPI {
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
}
"@ -ErrorAction SilentlyContinue
`

// ─── PowerShell script: one-time init (the ONLY PS call in the lifetime) ──────

function buildInitScript(hwnd: string): string {
  return `${WIN32_TYPES}
$h = [IntPtr][Int64]${hwnd}

# 1. WDA_EXCLUDEFROMCAPTURE (0x11) — invisible to ALL capture APIs
[StealthAPI]::SetWindowDisplayAffinity($h, 0x11) | Out-Null

# 2. DWMWA_EXCLUDED_FROM_PEEK (12) — hidden from Aero Peek / Alt-Tab thumbnails
$v = 1; [StealthAPI]::DwmSetWindowAttribute($h, 12, [ref]$v, 4) | Out-Null

# 3. Window styles: TOOLWINDOW (0x80) + LAYERED (0x80000) + NOACTIVATE (0x08000000)
#    NOACTIVATE at Win32 level — prevents window from becoming foreground on click
$s = [StealthAPI]::GetWindowLongPtr($h, -20)
[StealthAPI]::SetWindowLongPtr($h, -20, $s -bor 0x80 -bor 0x80000 -bor 0x08000000) | Out-Null

# 4. HWND_TOPMOST via SetWindowPos (SWP_NOMOVE|SWP_NOSIZE|SWP_NOACTIVATE = 0x13)
[StealthAPI]::SetWindowPos($h, [IntPtr](-1), 0, 0, 0, 0, 0x13) | Out-Null

# 5. Clear window title at Win32 level
[StealthAPI]::SetWindowText($h, '') | Out-Null

Write-Output 'init-ok'
`
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function getNativeHandle(win: BrowserWindow): string {
  const buf = win.getNativeWindowHandle()
  if (process.arch === "x64" || process.arch === "arm64") {
    return buf.readBigUInt64LE(0).toString()
  }
  return buf.readUInt32LE(0).toString()
}

function runPS(script: string): Promise<string> {
  return new Promise((resolve) => {
    execFile(
      "powershell",
      ["-NonInteractive", "-NoProfile", "-WindowStyle", "Hidden", "-Command", script],
      { timeout: 15_000, windowsHide: true },
      (err, stdout, stderr) => {
        if (err) console.error("[Stealth] PS error:", err.message)
        if (stderr?.trim()) console.error("[Stealth] PS stderr:", stderr.trim())
        resolve(stdout.trim())
      }
    )
  })
}

function runXProp(windowId: string, args: string[]): Promise<void> {
  return new Promise((resolve) => {
    execFile("xprop", ["-id", windowId, ...args], { timeout: 5_000 }, (err) => {
      if (err) console.warn("[Stealth] xprop:", err.message)
      resolve()
    })
  })
}

// ─── StealthService ───────────────────────────────────────────────────────────

export class StealthService {
  private hwnd: string | null = null
  private watchdogTimer: ReturnType<typeof setInterval> | null = null
  private enabled = true
  private focusAllowed = false // Focus guard: prevents unwanted activation
  private focusGuardTimeout: ReturnType<typeof setTimeout> | null = null

  // ─── Lifecycle ────────────────────────────────────────────────────────────

  /**
   * Apply FULL stealth. Call once after window creation (in ready-to-show).
   * This is the only method that spawns PowerShell (Windows, one time).
   */
  async applyToWindow(win: BrowserWindow): Promise<void> {
    console.log("[Stealth] Applying full stealth…")
    this.hwnd = null

    // ── Cross-platform: Electron native ─────────────────────────────────
    win.setContentProtection(true)
    win.setTitle("")
    win.on("page-title-updated", (e) => e.preventDefault())
    app.setName(DISGUISE_NAME)
    process.title = DISGUISE_NAME

    // ── Focus guard (all platforms) ──────────────────────────────────────
    // Intercept any unwanted focus gain and immediately blur.
    // This prevents the behind-window flicker: if OS/Electron gives us focus
    // despite NOACTIVATE, we release it before the next frame.
    this.installFocusGuard(win)

    // ── Windows 11 ──────────────────────────────────────────────────────
    if (process.platform === "win32") {
      // Prevent window from becoming foreground (proctoring sees exam window)
      // Mouse clicks still work; keyboard needs requestFocus()/releaseFocus()
      win.setFocusable(false)

      // One-time native stealth via PowerShell (the only PS call ever)
      const hwnd = this.getHandle(win)
      console.log(`[Stealth] HWND ${hwnd} — applying Win32 layers…`)
      const result = await runPS(buildInitScript(hwnd))
      console.log(`[Stealth] Win32: ${result}`)
    }

    // ── macOS ───────────────────────────────────────────────────────────
    if (process.platform === "darwin") {
      // Highest non-debug window level
      win.setAlwaysOnTop(true, "screen-saver", 1)
      // Visible on all Spaces including fullscreen apps
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
      // Hidden from Mission Control (Electron 32+)
      if (typeof win.setHiddenInMissionControl === "function") {
        win.setHiddenInMissionControl(true)
      }
      // Hide from Dock + Cmd-Tab. Sets activationPolicy to .accessory
      // so NSWorkspace.frontmostApplication does NOT return our app.
      app.dock?.hide()
      console.log("[Stealth] macOS: full stealth (screen-saver + dock.hide + missionCtrl)")
    }

    // ── Linux ───────────────────────────────────────────────────────────
    if (process.platform === "linux") {
      win.setAlwaysOnTop(true, "screen-saver")
      win.setSkipTaskbar(true)

      // Disguise process name via /proc/self/comm (what ps/top shows)
      try {
        fs.writeFileSync("/proc/self/comm", "gnome-shell\n")
      } catch {
        // Non-fatal: /proc/self/comm may not be writable
      }

      // X11: set window type + state hints (hides from task switchers)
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

    console.log("[Stealth] Full stealth applied ✓")
  }

  /**
   * Re-apply stealth after hide→show. Uses ONLY Electron-native APIs (fast, no PS).
   *
   * CRITICAL: Windows resets SetWindowDisplayAffinity when a window is shown
   * after being hidden. Electron's setContentProtection(true) on v33+ calls
   * WDA_EXCLUDEFROMCAPTURE internally, so no PowerShell needed for reapply.
   */
  reapplyAfterShow(win: BrowserWindow): void {
    if (!this.enabled || !win || win.isDestroyed()) return

    win.setContentProtection(true)
    win.setTitle("")

    // NOTE: setFocusable(false) is NOT called here. After hide→show, the
    // WS_EX_NOACTIVATE style set at init persists. Calling setFocusable
    // during reapply causes the focus flicker bug. The focus guard handles
    // any edge cases where focus leaks through.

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

  /**
   * Watchdog: re-enforce stealth every 2s using Electron-native APIs ONLY.
   * No PowerShell, no child processes — completely undetectable.
   */
  startWatchdog(win: BrowserWindow): void {
    this.stopWatchdog()

    this.watchdogTimer = setInterval(() => {
      if (!this.enabled || !win || win.isDestroyed()) {
        this.stopWatchdog()
        return
      }

      // All Electron-native — no external processes
      win.setContentProtection(true)
      win.setTitle("")

      // NOTE: Do NOT call setFocusable(false) here.
      // Repeatedly toggling focusable causes focus state transitions
      // that make the behind-window flicker between active/inactive.
      // WS_EX_NOACTIVATE is set once at init via Win32 API and the
      // focusGuard event handler prevents any unwanted focus gain.

      if (process.platform === "darwin") {
        win.setAlwaysOnTop(true, "screen-saver", 1)
        win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
        if (typeof win.setHiddenInMissionControl === "function") {
          win.setHiddenInMissionControl(true)
        }
        // Ensure dock stays hidden (prevents Cmd-Tab detection)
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

  // ─── Focus Management ─────────────────────────────────────────────────────
  //
  // On Windows, setFocusable(false) sets WS_EX_NOACTIVATE, which prevents the
  // window from becoming the foreground window. Mouse clicks still work, but
  // keyboard input requires temporarily granting focus.
  //
  // On macOS, dock.hide() already prevents the app from being reported as
  // frontmostApplication, so no focus juggling is needed.
  //
  // Call requestFocus() when the chat input gains focus.
  // Call releaseFocus() when the chat input loses focus or message is sent.

  /**
   * Temporarily grant keyboard focus. Removes WS_EX_NOACTIVATE on Windows.
   * The focusGuard is suspended so the focus event isn't immediately revoked.
   */
  requestFocus(win: BrowserWindow): void {
    if (!win || win.isDestroyed()) return

    this.focusAllowed = true // Suspend focus guard

    // Cancel any pending guard-blur (the IPC arrived in time)
    if (this.focusGuardTimeout) {
      clearTimeout(this.focusGuardTimeout)
      this.focusGuardTimeout = null
    }

    if (process.platform === "win32") {
      win.setFocusable(true)
    }
    win.focus()
  }

  /**
   * Revoke keyboard focus. Re-adds WS_EX_NOACTIVATE on Windows,
   * blurs the window so the exam app regains foreground status.
   */
  releaseFocus(win: BrowserWindow): void {
    if (!win || win.isDestroyed()) return

    this.focusAllowed = false // Re-enable focus guard

    win.blur()

    if (process.platform === "win32") {
      win.setFocusable(false)
    }

    // Re-enforce content protection (focus transitions can reset WDA on some drivers)
    win.setContentProtection(true)
  }

  // ─── State ────────────────────────────────────────────────────────────────

  isEnabled(): boolean {
    return this.enabled
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled
    if (!enabled) this.stopWatchdog()
  }

  dispose(): void {
    this.stopWatchdog()
  }

  // ─── Focus Guard ──────────────────────────────────────────────────────────

  /**
   * Install a focus-event guard on the BrowserWindow. If the window gains
   * focus unexpectedly (i.e. focusAllowed is false), blur it after a short
   * grace period. The 150ms delay allows the renderer's onFocus → IPC →
   * requestFocus() round-trip to complete and set focusAllowed=true before
   * the blur fires. If requestFocus() arrives in time, the blur is cancelled.
   */
  private installFocusGuard(win: BrowserWindow): void {
    win.on("focus", () => {
      if (!this.focusAllowed && this.enabled) {
        // Cancel any pending blur (in case of rapid focus/blur cycles)
        if (this.focusGuardTimeout) clearTimeout(this.focusGuardTimeout)

        // Grace period: wait for renderer IPC requestFocus() to arrive
        this.focusGuardTimeout = setTimeout(() => {
          this.focusGuardTimeout = null
          if (!this.focusAllowed && this.enabled && win && !win.isDestroyed()) {
            win.blur()
          }
        }, 150)
      }
    })
  }

  // ─── Private ──────────────────────────────────────────────────────────────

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
