import { spawn, execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import Anthropic from "@anthropic-ai/sdk";
import { env } from "../env.ts";
import type { ChatMessage, ModelInfo, ProviderAdapter, ProviderStatus } from "./types.ts";
import { ProviderError, SYSTEM_PROMPT } from "./types.ts";

const TIMEOUT_MS = 180_000;

// Flags verified against Claude Code 2.1.x `claude --help`:
// print mode with stream-json output needs --verbose; --include-partial-messages gives text deltas;
// --tools "" disables every built-in tool; --setting-sources "" + --strict-mcp-config +
// --disable-slash-commands keep the owner's personal settings, hooks, MCP servers and skills out.
export function claudeCliArgs(model: string): string[] {
  return [
    "-p",
    "--verbose",
    "--output-format", "stream-json",
    "--include-partial-messages",
    "--model", model,
    "--tools", "",
    "--system-prompt", SYSTEM_PROMPT,
    "--no-session-persistence",
    "--setting-sources", "",
    "--strict-mcp-config",
    "--disable-slash-commands",
  ];
}

// The CLI takes one prompt, so earlier turns go in as a delimited transcript.
// We never use the CLI's own session/resume state: the previous turn may have been another provider.
export function renderTranscript(history: ChatMessage[]): string {
  const last = history[history.length - 1];
  const earlier = history.slice(0, -1);
  if (!earlier.length) return last.content;
  const turns = earlier
    .map((m) => `<turn role="${m.role}">\n${m.content.replaceAll("</turn>", "&lt;/turn>")}\n</turn>`)
    .join("\n");
  return (
    "Below is the conversation so far, possibly with replies from other assistants. " +
    "Continue it by answering the final user message. Do not mention the transcript format.\n\n" +
    `<transcript>\n${turns}\n</transcript>\n\nFinal user message:\n${last.content}`
  );
}

let authCache: { at: number; status: ProviderStatus; plan: string | null; detail: string | null } | null = null;

export async function claudeCliAuth(fresh = false) {
  if (!fresh && authCache && Date.now() - authCache.at < 60_000) return authCache;
  const result = await new Promise<{ status: ProviderStatus; plan: string | null; detail: string | null }>((resolve) => {
    execFile(env.claudeBin, ["auth", "status", "--json"], { timeout: 15_000, cwd: tmpdir() }, (err, stdout) => {
      if (err && (err as NodeJS.ErrnoException).code === "ENOENT")
        return resolve({ status: "error", plan: null, detail: "not_installed" });
      try {
        const j = JSON.parse(stdout);
        if (!j.loggedIn) return resolve({ status: "signed_out", plan: null, detail: null });
        const plan = j.subscriptionType || j.planTier || (j.authMethod === "claude.ai" ? null : j.authMethod);
        resolve({ status: "ready", plan: plan ? String(plan) : null, detail: null });
      } catch {
        resolve({ status: err ? "signed_out" : "error", plan: null, detail: err ? null : "unreadable_status" });
      }
    });
  });
  authCache = { at: Date.now(), ...result };
  return authCache;
}

export function claudeAdapter(opts: { mode: "cli" | "api_key"; apiKey: string | null; models: ModelInfo[] }): ProviderAdapter {
  const listModels = async () => opts.models;

  if (opts.mode === "api_key") {
    const client = opts.apiKey ? new Anthropic({ apiKey: opts.apiKey }) : null;
    return {
      id: "claude",
      listModels,
      async status() {
        if (!client) return "signed_out";
        try {
          await client.models.list({ limit: 1 });
          return "ready";
        } catch (e) {
          return e instanceof Anthropic.AuthenticationError ? "signed_out" : "error";
        }
      },
      async *send({ history, model, signal, report }) {
        if (!client) throw new ProviderError("No Anthropic API key configured.", false);
        // Server-side fallback re-runs a refused request on another model; Haiku has no fallback.
        const fallback = model.includes("haiku") ? {} : { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" };
        const stream = client.beta.messages.stream(
          {
            model,
            max_tokens: 64000,
            system: SYSTEM_PROMPT,
            messages: history.filter((m) => m.role !== "system").map((m) => ({ role: m.role as "user" | "assistant", content: m.content })),
            ...(fallback as object),
          },
          { signal },
        );
        try {
          for await (const ev of stream) {
            if (ev.type === "content_block_delta" && ev.delta.type === "text_delta") yield ev.delta.text;
          }
          const final = await stream.finalMessage();
          report?.({ outputTokens: final.usage.output_tokens });
          if (final.stop_reason === "refusal") throw new ProviderError("Claude declined to answer this message.", false);
        } catch (e) {
          if (signal.aborted) return;
          if (e instanceof ProviderError) throw e;
          if (e instanceof Anthropic.AuthenticationError) throw new ProviderError("The Anthropic API key was rejected.", false);
          if (e instanceof Anthropic.RateLimitError) throw new ProviderError("Anthropic rate limit hit. Try again shortly.");
          if (e instanceof Anthropic.APIError) throw new ProviderError(`Anthropic API error ${e.status ?? ""}: ${e.message}`);
          throw new ProviderError(`Anthropic API request failed: ${(e as Error).message}`);
        }
      },
    };
  }

  return {
    id: "claude",
    listModels,
    status: async () => (await claudeCliAuth()).status,
    async *send({ history, model, signal, report }) {
      const cwd = await mkdtemp(join(tmpdir(), "switchboard-claude-"));
      const child = spawn(env.claudeBin, claudeCliArgs(model), { cwd, stdio: ["pipe", "pipe", "pipe"] });
      let stderr = "";
      child.stderr.on("data", (d) => (stderr = (stderr + d).slice(-2000)));
      const kill = () => child.kill("SIGTERM");
      let timedOut = false;
      const timer = setTimeout(() => ((timedOut = true), kill()), TIMEOUT_MS);
      signal.addEventListener("abort", kill, { once: true });
      const exited = new Promise<number | null>((res) => child.on("close", res));
      const spawnError = new Promise<Error>((res) => child.on("error", res));
      child.stdin.end(renderTranscript(history));

      let resultError: string | null = null;
      let gotText = false;
      try {
        const lines = createInterface({ input: child.stdout });
        for await (const line of lines) {
          let ev: any;
          try { ev = JSON.parse(line); } catch { continue; }
          if (ev.type === "stream_event" && ev.event?.type === "content_block_delta" && ev.event.delta?.type === "text_delta") {
            gotText = true;
            yield ev.event.delta.text as string;
          } else if (ev.type === "result") {
            if (ev.usage?.output_tokens) report?.({ outputTokens: ev.usage.output_tokens });
            if (ev.is_error || (ev.subtype && ev.subtype !== "success")) resultError = String(ev.result || ev.subtype || "Claude CLI error");
          }
        }
        const code = await Promise.race([exited, spawnError.then((e) => { throw e; })]);
        if (signal.aborted) return;
        if (timedOut) throw new ProviderError("Claude took longer than 180 s and was stopped.");
        if (resultError) throw new ProviderError(resultError.slice(0, 500));
        if (code !== 0 && !gotText) throw new ProviderError(`Claude CLI exited with code ${code}: ${stderr.trim().slice(0, 400)}`);
      } catch (e) {
        if (signal.aborted) return;
        if ((e as NodeJS.ErrnoException).code === "ENOENT") throw new ProviderError("Claude Code CLI isn't installed on this machine.", false);
        throw e instanceof ProviderError ? e : new ProviderError((e as Error).message);
      } finally {
        clearTimeout(timer);
        signal.removeEventListener("abort", kill);
        if (child.exitCode === null) kill();
        rm(cwd, { recursive: true, force: true }).catch(() => {});
      }
    },
  };
}
