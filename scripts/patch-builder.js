/**
 * scripts/patch-builder.js
 *
 * Patches app-builder-lib's addWinAsarIntegrity to retry the writeFile call
 * when Windows Defender holds a read lock on the freshly-created Kestrel.exe.
 *
 * Root cause:
 *   electron-builder copies electron.exe → Kestrel.exe, then calls
 *   addWinAsarIntegrity which does:
 *     1. readFile(executablePath)   ← Defender opens file for scanning (shared read)
 *     2. <PE manipulation>
 *     3. writeFile(executablePath)  ← EBUSY — Defender still holds read handle,
 *                                     writeFile needs exclusive write access
 *
 *   The patch wraps step 3 in a retry loop (up to 10 × 1s = 10 seconds).
 *   Defender typically finishes scanning in 1-3s, so attempt 2 or 3 succeeds.
 *
 * This script is idempotent — running it multiple times is safe.
 * Runs automatically via the "postinstall" hook in package.json.
 */

const fs = require("fs")
const path = require("path")

// ─── Locate electronWin.js ────────────────────────────────────────────────────

function findFile(startDir, filename) {
    const entries = fs.readdirSync(startDir, { withFileTypes: true })
    for (const entry of entries) {
        const full = path.join(startDir, entry.name)
        if (entry.isDirectory()) {
            // Skip non-relevant dirs for speed
            if (
                entry.name === ".git" ||
                entry.name === "dist" ||
                entry.name === "dist-electron" ||
                entry.name === "release"
            ) continue
            try {
                const found = findFile(full, filename)
                if (found) return found
            } catch { /* skip inaccessible dirs */ }
        } else if (entry.name === filename) {
            return full
        }
    }
    return null
}

const root = path.join(__dirname, "..")
const target = findFile(path.join(root, "node_modules"), "electronWin.js")

if (!target) {
    console.log("[patch-builder] electronWin.js not found — skipping patch (run after pnpm install)")
    process.exit(0)
}

// ─── Apply patch ──────────────────────────────────────────────────────────────

const SENTINEL = "// patched: ebusy-retry"

const original = `    await (0, promises_1.writeFile)(executablePath, Buffer.from(executable.generate()));`

const patched = `    // ${SENTINEL}
    // Retry writeFile up to 10 times to survive Windows Defender AV scan lock.
    // Defender holds a read handle on the exe between readFile and writeFile.
    const _outBuf = Buffer.from(executable.generate());
    for (let _attempt = 1; _attempt <= 10; _attempt++) {
        try {
            await (0, promises_1.writeFile)(executablePath, _outBuf);
            break;
        } catch (_err) {
            if (_err.code !== "EBUSY" || _attempt === 10) throw _err;
            await new Promise(_r => setTimeout(_r, 1000));
            console.log(\`[patch-builder] EBUSY retry \${_attempt}/10 on \${executablePath}\`);
        }
    }`

let content = fs.readFileSync(target, "utf-8")

if (content.includes(SENTINEL)) {
    console.log("[patch-builder] electronWin.js already patched — OK")
    process.exit(0)
}

if (!content.includes(original.trim())) {
    console.warn("[patch-builder] WARNING: Could not find target line in electronWin.js — upstream may have changed. Skipping.")
    console.warn("[patch-builder] File:", target)
    process.exit(0)
}

content = content.replace(original, patched)
fs.writeFileSync(target, content, "utf-8")
console.log("[patch-builder] ✓ Patched electronWin.js — EBUSY retry logic added")
console.log("[patch-builder] File:", target)
