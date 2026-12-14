// The ONLY file that talks to AI providers. Everything else calls generate().
// Switch provider with AI_PROVIDER=ollama | cloudflare | vertex.
//
// Docs checked 2026-12-14:
//   Ollama      POST /api/chat (format = JSON schema, options.num_predict, NDJSON streaming)
//   Cloudflare  POST /client/v4/accounts/{id}/ai/run/{model}; JSON mode via response_format,
//               which does NOT support streaming, so JSON calls are not streamed there.
//   Vertex      @google/genai 3.9.0, GoogleGenAI({ vertexai, project, location }), auth = ADC.

import { config } from "./config.js";

export interface Message {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface GenerateOptions {
  /** A JSON Schema the output must follow (or omit for plain text). */
  json?: object;
  maxTokens?: number;
  temperature?: number;
  /** Stream tokens as they arrive (lets us stop a looping model early). */
  stream?: boolean;
}

export interface GenerateResult {
  text: string;
  /** true if the model hit maxTokens, so the output is probably cut off. */
  truncated: boolean;
  provider: string;
  model: string;
}

export function currentModel(): { provider: string; model: string } {
  const p = config.aiProvider;
  return { provider: p, model: config[p].model };
}

export async function generate(messages: Message[], options: GenerateOptions = {}): Promise<GenerateResult> {
  const opts = {
    maxTokens: options.maxTokens ?? config.generation.maxOutputTokens,
    temperature: options.temperature ?? config.generation.temperature,
    stream: options.stream ?? true,
    json: options.json,
  };
  const call = { ollama, cloudflare, vertex }[config.aiProvider];
  const { text, truncated } = await call(messages, opts);
  return { text, truncated, ...currentModel() };
}

type Opts = { maxTokens: number; temperature: number; stream: boolean; json?: object };
type Raw = { text: string; truncated: boolean };

// ---------- Ollama (local) ----------
async function ollama(messages: Message[], o: Opts): Promise<Raw> {
  const response = await post(`${config.ollama.host}/api/chat`, {}, {
    model: config.ollama.model,
    messages,
    stream: o.stream,
    format: o.json,
    options: { temperature: o.temperature, num_predict: o.maxTokens },
  });
  if (!o.stream) {
    const body = await response.json();
    return { text: body.message?.content ?? "", truncated: body.done_reason === "length" };
  }
  // Streaming: one JSON object per line.
  let text = "";
  let truncated = false;
  for await (const line of lines(response)) {
    const event = JSON.parse(line);
    text += event.message?.content ?? "";
    if (event.done) truncated = event.done_reason === "length";
  }
  return { text, truncated };
}

// ---------- Cloudflare Workers AI (REST) ----------
async function cloudflare(messages: Message[], o: Opts): Promise<Raw> {
  const { accountId, apiToken, model } = config.cloudflare;
  if (!accountId || !apiToken) throw new Error("Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN");
  const stream = o.stream && !o.json; // JSON mode can't stream on Cloudflare
  const response = await post(
    `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${model}`,
    { Authorization: `Bearer ${apiToken}` },
    {
      messages,
      max_tokens: o.maxTokens,
      temperature: o.temperature,
      stream,
      ...(o.json ? { response_format: { type: "json_schema", json_schema: o.json } } : {}),
    },
  );
  if (!stream) {
    const body = await response.json();
    const r = body.result?.response;
    // In JSON mode the docs show an object, not a string.
    const text = typeof r === "string" ? r : JSON.stringify(r ?? "");
    const used = body.result?.usage?.completion_tokens;
    return { text, truncated: typeof used === "number" && used >= o.maxTokens };
  }
  // Server-sent events: lines like `data: {"response":"..."}`, ending with `data: [DONE]`.
  let text = "";
  for await (const line of lines(response)) {
    if (!line.startsWith("data:")) continue;
    const data = line.slice(5).trim();
    if (data === "[DONE]") break;
    text += JSON.parse(data).response ?? "";
  }
  return { text, truncated: false };
}

// ---------- Vertex AI (Gemini) ----------
async function vertex(messages: Message[], o: Opts): Promise<Raw> {
  const { projectId, location, model } = config.vertex;
  if (!projectId || !model) throw new Error("Set VERTEX_PROJECT_ID and VERTEX_MODEL (and run: gcloud auth application-default login)");
  const { GoogleGenAI } = await import("@google/genai"); // loaded only when used
  const ai = new GoogleGenAI({ vertexai: true, project: projectId, location });

  // Gemini takes the system prompt separately, and calls the assistant role "model".
  const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
  const contents = messages
    .filter((m) => m.role !== "system")
    .map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] }));
  const request = {
    model,
    contents,
    config: {
      systemInstruction: system || undefined,
      temperature: o.temperature,
      maxOutputTokens: o.maxTokens,
      ...(o.json ? { responseMimeType: "application/json", responseJsonSchema: o.json } : {}),
    },
  };

  if (!o.stream) {
    const r = await ai.models.generateContent(request);
    return { text: r.text ?? "", truncated: r.candidates?.[0]?.finishReason === "MAX_TOKENS" };
  }
  let text = "";
  let truncated = false;
  for await (const chunk of await ai.models.generateContentStream(request)) {
    text += chunk.text ?? "";
    if (chunk.candidates?.[0]?.finishReason === "MAX_TOKENS") truncated = true;
  }
  return { text, truncated };
}

// ---------- helpers ----------
async function post(url: string, headers: Record<string, string>, body: unknown): Promise<Response> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(config.generation.timeoutMs),
  });
  if (!response.ok) {
    // Only the status and the provider's error text; never echo our prompt (it holds transcripts).
    const detail = (await response.text()).slice(0, 300);
    throw new Error(`${config.aiProvider} returned HTTP ${response.status}: ${detail}`);
  }
  return response;
}

/** Read a streamed response body line by line. */
async function* lines(response: Response): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const piece of response.body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(piece, { stream: true });
    let newline;
    while ((newline = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) yield line;
    }
  }
  if (buffer.trim()) yield buffer.trim();
}
