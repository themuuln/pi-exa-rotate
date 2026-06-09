/**
 * pi-exa-rotate - Exa API key rotation and usage tracking for Pi
 *
 * Automatically rotates between multiple Exa API keys when quotas are exhausted.
 * Tracks usage per key and provides commands to manage keys.
 *
 * @packageDocumentation
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

// ── Constants ──────────────────────────────────────────────────────────────

const MONTHLY_LIMIT = 1000;
const WARNING_THRESHOLD = 800;
const DEFAULT_CONFIG_DIR = join(process.env.HOME ?? "~", ".pi");

// ── Types ──────────────────────────────────────────────────────────────────

interface KeysConfig {
  /** Array of Exa API keys (format: exa-...) */
  keys: string[];
  /** Currently active key index */
  currentIndex: number;
}

interface UsageRecord {
  /** Month in YYYY-MM format */
  month: string;
  /** Number of requests made this month */
  count: number;
}

interface WebSearchConfig {
  exaApiKey?: string;
  [key: string]: unknown;
}

// ── Helpers ────────────────────────────────────────────────────────────────

function getConfigDir(): string {
  return DEFAULT_CONFIG_DIR;
}

function getKeysPath(): string {
  return join(getConfigDir(), "exa-keys.json");
}

function getConfigPath(): string {
  return join(getConfigDir(), "web-search.json");
}

function getUsagePath(): string {
  return join(getConfigDir(), "exa-usage.json");
}

function getCurrentMonth(): string {
  return new Date().toISOString().slice(0, 7);
}

function ensureConfigDir(): void {
  const dir = getConfigDir();
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
}

function loadKeys(): KeysConfig {
  const path = getKeysPath();
  if (!existsSync(path)) {
    return { keys: [], currentIndex: 0 };
  }

  try {
    const raw = readFileSync(path, "utf-8");
    const parsed = JSON.parse(raw) as Partial<KeysConfig>;

    return {
      keys: Array.isArray(parsed.keys) ? parsed.keys : [],
      currentIndex: typeof parsed.currentIndex === "number" ? parsed.currentIndex : 0,
    };
  } catch {
    return { keys: [], currentIndex: 0 };
  }
}

function saveKeys(config: KeysConfig): void {
  ensureConfigDir();
  writeFileSync(getKeysPath(), JSON.stringify(config, null, 2) + "\n");
}

function loadUsage(): UsageRecord {
  const path = getUsagePath();
  if (!existsSync(path)) {
    return { month: getCurrentMonth(), count: 0 };
  }

  try {
    const raw = readFileSync(path, "utf-8");
    const parsed = JSON.parse(raw) as Partial<UsageRecord>;
    const month = typeof parsed.month === "string" ? parsed.month : getCurrentMonth();
    const count = typeof parsed.count === "number" ? parsed.count : 0;

    // Reset if month changed
    if (month !== getCurrentMonth()) {
      return { month: getCurrentMonth(), count: 0 };
    }

    return { month, count };
  } catch {
    return { month: getCurrentMonth(), count: 0 };
  }
}

function saveUsage(usage: UsageRecord): void {
  ensureConfigDir();
  writeFileSync(getUsagePath(), JSON.stringify(usage, null, 2) + "\n");
}

function loadWebSearchConfig(): WebSearchConfig {
  const path = getConfigPath();
  if (!existsSync(path)) {
    return {};
  }

  try {
    return JSON.parse(readFileSync(path, "utf-8")) as WebSearchConfig;
  } catch {
    return {};
  }
}

function saveWebSearchConfig(config: WebSearchConfig): void {
  ensureConfigDir();
  writeFileSync(getConfigPath(), JSON.stringify(config, null, 2) + "\n");
}

function getCurrentKey(): string {
  return loadWebSearchConfig().exaApiKey ?? "";
}

function setCurrentKey(key: string): void {
  const config = loadWebSearchConfig();
  config.exaApiKey = key;
  saveWebSearchConfig(config);
}

function isValidExaKey(key: string): boolean {
  return typeof key === "string" && key.length > 0;
}

function maskKey(key: string): string {
  if (key.length <= 12) return key;
  return key.slice(0, 8) + "..." + key.slice(-4);
}

// ── Extension ──────────────────────────────────────────────────────────────

/**
 * Pi extension for Exa API key rotation.
 *
 * Features:
 * - Automatic key rotation when quota is exhausted
 * - Usage tracking per key
 * - Commands to list and add keys
 * - Status display in footer
 */
export default function exaRotateExtension(pi: ExtensionAPI): void {
  const keysConfig = loadKeys();

  // Skip if no keys configured
  if (keysConfig.keys.length === 0) {
    return;
  }

  // ── Event: Tool Call ────────────────────────────────────────────────────

  pi.on("tool_call", async (event, ctx) => {
    // Only handle search tools
    if (event.toolName !== "web_search" && event.toolName !== "code_search") {
      return;
    }

    const usage = loadUsage();
    const currentKey = getCurrentKey();
    const keys = keysConfig.keys;

    // Show status in footer
    const remaining = MONTHLY_LIMIT - usage.count;
    ctx.ui.setStatus("exa", `Exa: ${usage.count}/${MONTHLY_LIMIT} (${remaining} left)`);

    // Check if current key is exhausted
    if (usage.count >= MONTHLY_LIMIT) {
      const currentIdx = keys.indexOf(currentKey);

      // Find next key
      let nextIdx = (currentIdx + 1) % keys.length;
      let nextKey = keys[nextIdx];
      let attempts = 0;

      // Find a different key
      while (nextKey === currentKey && attempts < keys.length) {
        nextIdx = (nextIdx + 1) % keys.length;
        nextKey = keys[nextIdx];
        attempts++;
      }

      if (nextKey !== currentKey) {
        setCurrentKey(nextKey);
        saveUsage({ month: getCurrentMonth(), count: 0 });
        ctx.ui.notify(
          `Exa key rotated: ${maskKey(currentKey)} → ${maskKey(nextKey)}`,
          "info",
        );
      }
    }
  });

  // ── Event: Tool Result ──────────────────────────────────────────────────

  pi.on("tool_result", async (event, ctx) => {
    // Track successful search requests
    if (event.toolName === "web_search" || event.toolName === "code_search") {
      if (!event.isError) {
        const usage = loadUsage();
        usage.count++;
        saveUsage(usage);

        // Warning at threshold
        if (usage.count >= WARNING_THRESHOLD && usage.count < MONTHLY_LIMIT) {
          const remaining = MONTHLY_LIMIT - usage.count;
          ctx.ui.setStatus("exa", `Exa: ${usage.count}/${MONTHLY_LIMIT} ⚠️ ${remaining} left`);
        }
      }
    }
  });

  // ── Command: exa-keys ───────────────────────────────────────────────────

  pi.registerCommand("exa-keys", {
    description: "Manage Exa API keys (list, add, remove, current)",
    getArgumentCompletions: (prefix) => {
      const commands = ["list", "add", "remove", "current"];
      const filtered = commands.filter((c) => c.startsWith(prefix));
      return filtered.length > 0 ? filtered.map((c) => ({ value: c, label: c })) : null;
    },
    handler: async (args, ctx) => {
      const parts = args.trim().split(/\s+/);
      const action = parts[0] ?? "list";

      switch (action) {
        case "list": {
          const config = loadKeys();
          const current = getCurrentKey();

          if (config.keys.length === 0) {
            ctx.ui.notify("No Exa keys configured.", "info");
            return;
          }

          const list = config.keys
            .map((key, i) => {
              const isCurrent = key === current;
              return `${i + 1}. ${maskKey(key)}${isCurrent ? " (active)" : ""}`;
            })
            .join("\n");

          ctx.ui.notify(`Exa keys (${config.keys.length}):\n${list}`, "info");
          break;
        }

        case "add": {
          const newKey = parts[1];
          if (!newKey || !isValidExaKey(newKey)) {
            ctx.ui.notify("Usage: /exa-keys add <exa-api-key>", "error");
            return;
          }

          const config = loadKeys();

          // Check for duplicates
          if (config.keys.includes(newKey)) {
            ctx.ui.notify("Key already exists.", "error");
            return;
          }

          config.keys.push(newKey);
          saveKeys(config);

          ctx.ui.notify(`Key added: ${maskKey(newKey)} (${config.keys.length} total)`, "info");
          break;
        }

        case "remove": {
          const keyOrIndex = parts[1];
          if (!keyOrIndex) {
            ctx.ui.notify("Usage: /exa-keys remove <index|key>", "error");
            return;
          }

          const config = loadKeys();
          const idx = parseInt(keyOrIndex, 10);

          let removedIdx = -1;
          if (!isNaN(idx) && idx >= 1 && idx <= config.keys.length) {
            removedIdx = idx - 1;
          } else {
            removedIdx = config.keys.findIndex((k) => k === keyOrIndex);
          }

          if (removedIdx === -1) {
            ctx.ui.notify("Key not found.", "error");
            return;
          }

          const removed = config.keys.splice(removedIdx, 1)[0];
          if (config.currentIndex >= config.keys.length) {
            config.currentIndex = Math.max(0, config.keys.length - 1);
          }
          saveKeys(config);

          ctx.ui.notify(`Removed: ${maskKey(removed)} (${config.keys.length} remaining)`, "info");
          break;
        }

        case "current": {
          const current = getCurrentKey();
          if (!current) {
            ctx.ui.notify("No active Exa key.", "info");
            return;
          }

          const usage = loadUsage();
          ctx.ui.notify(
            `Active: ${maskKey(current)}\nUsage: ${usage.count}/${MONTHLY_LIMIT}`,
            "info",
          );
          break;
        }

        default:
          ctx.ui.notify(
            "Usage: /exa-keys [list|add|remove|current]",
            "info",
          );
      }
    },
  });

  // ── Command: exa-status ─────────────────────────────────────────────────

  pi.registerCommand("exa-status", {
    description: "Show Exa usage status and reset if needed",
    handler: async (_args, ctx) => {
      const usage = loadUsage();
      const currentKey = getCurrentKey();
      const keysConfig = loadKeys();
      const remaining = MONTHLY_LIMIT - usage.count;

      const status = [
        `Provider: Exa API`,
        `Active Key: ${currentKey ? maskKey(currentKey) : "none"}`,
        `Total Keys: ${keysConfig.keys.length}`,
        `Usage: ${usage.count}/${MONTHLY_LIMIT}`,
        `Remaining: ${remaining}`,
        `Month: ${usage.month}`,
      ].join("\n");

      ctx.ui.notify(status, "info");
    },
  });
}
