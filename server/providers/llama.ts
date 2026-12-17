import type { ModelInfo, ProviderAdapter, ProviderStatus } from "./types.ts";
import { ProviderError, SYSTEM_PROMPT, sseData } from "./types.ts";

export interface LlamaConfig { host: string; port: number }

export interface LlamaProbe { status: ProviderStatus; models: ModelInfo[] }

export function llamaAdapter(id: string, cfg: LlamaConfig, apiKey: string | null): ProviderAdapter & { probe(): Promise<LlamaProbe> } {
  const base = `http://${cfg.host}:${cfg.port}`;
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;

  async function status(): Promise<ProviderStatus> {
    try {
      const r = await fetch(`${base}/health`, { signal: AbortSignal.timeout(4000) });
      if (r.status === 200) return "ready";
      if (r.status === 503) return "loading";
      return "error";
    } catch {
      return "offline";
    }
  }

  async function listModels(): Promise<ModelInfo[]> {
    const r = await fetch(`${base}/v1/models`, { headers, signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw new ProviderError(`llama.cpp /v1/models returned ${r.status}`);
    const body = (await r.json()) as { data?: { id: string; status?: { value?: string } }[] };
    return (body.data || []).map((m) => {
      // Router mode reports a status per model; single-model mode has none and is always loaded.
      const v = m.status?.value;
      const state = !v || v === "loaded" ? "loaded" : v === "loading" ? "loading" : "unloaded";
      return { id: m.id, label: m.id.split(/[\\/]/).pop()!.replace(/\.gguf$/i, ""), state };
    });
  }

  return {
    id,
    status,
    listModels,
    async probe() {
      const s = await status();
      if (s !== "ready") return { status: s, models: [] };
      try {
        return { status: s, models: await listModels() };
      } catch {
        return { status: "error", models: [] };
      }
    },
    async *send({ history, model, signal, report }) {
      let r: Response;
      try {
        r = await fetch(`${base}/v1/chat/completions`, {
          method: "POST",
          headers,
          signal,
          body: JSON.stringify({
            model,
            stream: true,
            max_tokens: 16384, // llama-server's default is unlimited; a looping model would never stop
            messages: [{ role: "system", content: SYSTEM_PROMPT }, ...history],
          }),
        });
      } catch (e) {
        if (signal.aborted) return;
        throw new ProviderError(`Can't reach llama.cpp at ${cfg.host}:${cfg.port}`);
      }
      if (r.status === 503) throw new ProviderError("The server is loading a model. Try again when it is ready.");
      if (!r.ok || !r.body) {
        const text = await r.text().catch(() => "");
        throw new ProviderError(`llama.cpp error ${r.status}: ${text.slice(0, 300)}`);
      }
      for await (const { data } of sseData(r.body)) {
        if (data === "[DONE]") break;
        const chunk = JSON.parse(data);
        if (chunk.error) throw new ProviderError(chunk.error.message || "llama.cpp error");
        const text = chunk.choices?.[0]?.delta?.content;
        if (text) yield text;
        if (chunk.timings?.predicted_per_second) report?.({ tokensPerSec: chunk.timings.predicted_per_second });
      }
    },
  };
}
