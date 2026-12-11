export type Role = "user" | "assistant" | "system";
export interface ChatMessage { role: Role; content: string }

export type ProviderStatus = "ready" | "loading" | "offline" | "signed_out" | "error";

export interface ModelInfo { id: string; label: string; state?: "loaded" | "unloaded" | "loading" }

export interface SendStats { tokensPerSec?: number; outputTokens?: number }

export interface ProviderAdapter {
  id: string; // 'claude' | 'chatgpt' | 'llama:<uuid>'
  listModels(): Promise<ModelInfo[]>;
  status(): Promise<ProviderStatus>;
  send(opts: {
    history: ChatMessage[];
    model: string;
    signal: AbortSignal;
    report?: (s: SendStats) => void; // timing the backend reports, if any
  }): AsyncIterable<string>;
}

// Thrown by adapters; `retryable` tells the UI whether to offer Retry.
export class ProviderError extends Error {
  retryable: boolean;
  constructor(message: string, retryable = true) {
    super(message);
    this.retryable = retryable;
  }
}

export const SYSTEM_PROMPT =
  "You are a helpful assistant in a plain text chat. Answer clearly and concisely. Use Markdown when it helps.";

// Reads a text/event-stream body and yields each event's data payload.
export async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<{ event: string; data: string }> {
  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    buf += decoder.decode(chunk, { stream: true });
    let i;
    while ((i = buf.search(/\r?\n\r?\n/)) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i).replace(/^\r?\n\r?\n/, "");
      let event = "message";
      const data: string[] = [];
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
      }
      if (data.length) yield { event, data: data.join("\n") };
    }
  }
}
