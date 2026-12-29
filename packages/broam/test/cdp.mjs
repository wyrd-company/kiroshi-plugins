// Minimal zero-dependency Chrome DevTools Protocol (CDP) client using Node.js 26 built-in WebSocket.
// Used by browser tests to run the real built plugin bundle inside Chromium.
import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function findChromeBinary() {
  if (process.env.CHROME_BIN && existsSync(process.env.CHROME_BIN)) return process.env.CHROME_BIN;

  const candidates = [
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/snap/bin/chromium",
  ];
  for (const path of candidates) {
    if (existsSync(path)) return path;
  }

  // Check Playwright's cached Chromium / headless shell installations.
  const cacheRoots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    join(homedir(), ".cache", "ms-playwright"),
    "/ms-playwright",
  ].filter(Boolean);
  for (const root of cacheRoots) {
    if (!existsSync(root)) continue;
    const entries = readdirSync(root).sort().reverse();
    for (const entry of entries) {
      if (!entry.startsWith("chromium")) continue;
      for (const rel of [
        join(entry, "chrome-linux", "chrome"),
        join(entry, "chrome-linux64", "chrome"),
        join(entry, "chrome-headless-shell-linux64", "chrome-headless-shell"),
        join(entry, "chrome-linux", "headless_shell"),
      ]) {
        const full = join(root, rel);
        if (existsSync(full)) return full;
      }
    }
  }
  throw new Error("No Chrome/Chromium binary found. Set CHROME_BIN or install Chromium.");
}

export async function launchBrowser() {
  const binary = findChromeBinary();
  const isHeadlessShell = binary.includes("headless-shell") || binary.includes("headless_shell");
  const args = [
    ...(isHeadlessShell ? [] : ["--headless=new"]),
    "--remote-debugging-port=0",
    "--no-sandbox",
    "--disable-gpu",
    "--disable-dev-shm-usage",
    "--disable-background-networking",
    "--disable-extensions",
    "--no-first-run",
    "about:blank",
  ];

  const proc = spawn("nice", ["-n", "10", binary, ...args], {
    stdio: ["ignore", "pipe", "pipe"],
  });

  const wsUrl = await new Promise((resolve, reject) => {
    let stderr = "";
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for Chrome DevTools URL.\n${stderr}`)), 15_000);
    const onData = (chunk) => {
      stderr += chunk.toString();
      const match = /DevTools listening on (ws:\/\/\S+)/u.exec(stderr);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    };
    proc.stderr.on("data", onData);
    proc.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited early (${code}).\n${stderr}`));
    });
  });

  const browser = await connectCdp(wsUrl);
  return {
    browser,
    async newPage({ width = 1280, height = 900 } = {}) {
      const { targetId } = await browser.send("Target.createTarget", { url: "about:blank" });
      const { sessionId } = await browser.send("Target.attachToTarget", { targetId, flatten: true });
      const send = (method, params = {}) => browser.send(method, params, sessionId);
      await send("Page.enable");
      await send("Runtime.enable");
      await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width <= 480 });
      return {
        targetId,
        sessionId,
        send,
        async setViewport(w, h) {
          await send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: w <= 480 });
        },
        async goto(url) {
          const loaded = new Promise((resolve) => {
            const off = browser.onEvent(sessionId, "Page.loadEventFired", () => {
              off();
              resolve();
            });
          });
          await send("Page.navigate", { url });
          await loaded;
        },
        async evaluate(expression) {
          const res = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
          if (res.exceptionDetails) {
            const msg = res.exceptionDetails.exception?.description ?? res.exceptionDetails.text ?? "Evaluation error";
            throw new Error(msg);
          }
          return res.result?.value;
        },
        async mouse(type, x, y, options = {}) {
          await send("Input.dispatchMouseEvent", { type, x, y, button: options.button ?? "left", buttons: options.buttons ?? (type === "mouseReleased" ? 0 : 1), clickCount: options.clickCount ?? 1 });
        },
        async screenshot() {
          const { data } = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
          return Buffer.from(data, "base64");
        },
        async close() {
          await browser.send("Target.closeTarget", { targetId }).catch(() => {});
        },
      };
    },
    async close() {
      browser.close();
      if (!proc.killed) {
        proc.kill("SIGTERM");
        await new Promise((resolve) => {
          const t = setTimeout(() => {
            proc.kill("SIGKILL");
            resolve();
          }, 3000);
          proc.once("exit", () => {
            clearTimeout(t);
            resolve();
          });
        });
      }
    },
  };
}

async function connectCdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });

  let nextId = 1;
  const pending = new Map();
  const listeners = new Set();

  ws.addEventListener("message", (event) => {
    const msg = JSON.parse(String(event.data));
    if (msg.id !== undefined) {
      const entry = pending.get(msg.id);
      if (!entry) return;
      pending.delete(msg.id);
      if (msg.error) entry.reject(new Error(`CDP ${entry.method}: ${msg.error.message}`));
      else entry.resolve(msg.result);
    } else if (msg.method) {
      for (const listener of [...listeners]) listener(msg);
    }
  });

  ws.addEventListener("close", () => {
    for (const entry of pending.values()) entry.reject(new Error(`CDP ${entry.method}: connection closed`));
    pending.clear();
  });

  return {
    send(method, params = {}, sessionId = undefined) {
      if (ws.readyState !== WebSocket.OPEN) {
        return Promise.reject(new Error(`CDP ${method}: connection is not open`));
      }
      const id = nextId++;
      const payload = { id, method, params, ...(sessionId ? { sessionId } : {}) };
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject, method });
        ws.send(JSON.stringify(payload));
      });
    },
    onEvent(sessionId, method, handler) {
      const wrapped = (msg) => {
        if (msg.sessionId === sessionId && msg.method === method) handler(msg.params);
      };
      listeners.add(wrapped);
      return () => listeners.delete(wrapped);
    },
    close() {
      ws.close();
    },
  };
}
