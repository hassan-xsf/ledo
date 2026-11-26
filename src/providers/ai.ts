import type { z } from "zod";
import { env } from "@/lib/env";

/**
 * Client for the in-house, self-hosted model.
 *
 * Two transports:
 *   - TheFreeLLM worker (AI_ENDPOINT + FREE_LLM_TOKEN): single-turn
 *     `POST {AI_ENDPOINT} { query, system, max_tokens, temperature }` ->
 *     `{ success, response }`; it rotates free Groq/Gemini/Mistral/... models.
 *   - Otherwise the OpenAI-compatible `POST {AI_BASE_URL}/chat/completions` API that
 * vLLM, Ollama, llama.cpp and LM Studio all expose. While AI_MOCK=true (the
 * default) no request is made: each task supplies its own `mock()` so the
 * pipeline runs end to end without a model.
 *
 * Every call is best effort. `askJson` / `askText` return null on any failure
 * and callers fall back to their rule-based path, so the AI can make results
 * better but can never stop a job.
 */

/** What the AI is used for. Shows up in logs. */
export type AiTask =
  | "label_form_fields"
  | "choose_contact_form"
  | "pick_contact_pages"
  | "write_outreach"
  | "qualify_social"
  | "write_social"
  | "write_viewer_follow_up"
  | "suggest_campaigns";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

interface AskOptions<T> {
  task: AiTask;
  system: string;
  user: string;
  /** Used instead of the model while AI_MOCK=true. */
  mock: () => T | null;
  maxTokens?: number;
  temperature?: number;
}

export function aiMode(): "mock" | "live" | "off" {
  if (env.AI_MOCK) return "mock";
  return env.AI_ENDPOINT || env.AI_BASE_URL ? "live" : "off";
}

export function aiAvailable(): boolean {
  return aiMode() !== "off";
}

/**
 * Ask for JSON and validate it against `schema`. One retry, with the
 * validation error fed back to the model. Returns null if both attempts fail.
 */
export async function askJson<T>(opts: AskOptions<T> & { schema: z.ZodType<T> }): Promise<T | null> {
  const mode = aiMode();
  if (mode === "off") return null;
  if (mode === "mock") return runMock(opts);

  const messages: ChatMessage[] = [
    { role: "system", content: `${opts.system}\n\nReply with a single JSON object only. No prose, no code fences.` },
    { role: "user", content: opts.user },
  ];
  for (let attempt = 1; attempt <= 2; attempt++) {
    const raw = await chat(opts.task, messages, { ...opts, json: true });
    if (raw === null) return null;
    const parsed = opts.schema.safeParse(extractJson(raw));
    if (parsed.success) return parsed.data;
    messages.push(
      { role: "assistant", content: raw },
      { role: "user", content: `That didn't match the required shape: ${parsed.error.message.slice(0, 500)}. Reply again with corrected JSON only.` },
    );
  }
  console.warn(`[ai] ${opts.task}: invalid JSON after retry`);
  return null;
}

/** Ask for plain text. Returns null on failure. */
export async function askText(opts: AskOptions<string>): Promise<string | null> {
  const mode = aiMode();
  if (mode === "off") return null;
  if (mode === "mock") return runMock(opts);
  const raw = await chat(opts.task, [
    { role: "system", content: opts.system },
    { role: "user", content: opts.user },
  ], opts);
  return raw?.trim() || null;
}

function runMock<T>(opts: AskOptions<T>): T | null {
  try {
    return opts.mock();
  } catch (err) {
    console.warn(`[ai] mock ${opts.task} threw: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

// ── Transport ────────────────────────────────────────────────────────────────

/** Caps parallel requests so a big batch doesn't swamp the model server. */
let inFlight = 0;
const waiting: (() => void)[] = [];

async function withSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (inFlight >= env.AI_MAX_CONCURRENCY) await new Promise<void>((resolve) => waiting.push(resolve));
  inFlight++;
  try {
    return await fn();
  } finally {
    inFlight--;
    waiting.shift()?.();
  }
}

function messageContent(body: unknown): string | null {
  const content = (body as { choices?: { message?: { content?: unknown } }[] })?.choices?.[0]?.message?.content;
  return typeof content === "string" ? content : null;
}

async function chat(
  task: AiTask,
  messages: ChatMessage[],
  opts: { maxTokens?: number; temperature?: number; json?: boolean },
): Promise<string | null> {
  return withSlot(async () => {
    const started = Date.now();
    try {
      if (env.AI_ENDPOINT) {
        // Out of quota or down: the second worker has its own free quotas.
        const content = await freeLlm(env.AI_ENDPOINT, env.FREE_LLM_TOKEN, messages, opts).catch((err) => {
          if (!env.AI_FALLBACK_ENDPOINT) throw err;
          console.warn(`[ai] ${task} primary failed, trying fallback: ${err instanceof Error ? err.message : String(err)}`);
          return freeLlm(env.AI_FALLBACK_ENDPOINT, env.AI_FALLBACK_TOKEN, messages, opts);
        });
        console.log(`[ai] ${task} ok in ${Date.now() - started}ms`);
        return content;
      }
      const res = await fetch(`${env.AI_BASE_URL.replace(/\/+$/, "")}/chat/completions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(env.AI_API_KEY ? { authorization: `Bearer ${env.AI_API_KEY}` } : {}),
        },
        body: JSON.stringify({
          model: env.AI_MODEL,
          messages,
          max_tokens: opts.maxTokens ?? 800,
          temperature: opts.temperature ?? 0.2,
          ...(opts.json ? { response_format: { type: "json_object" } } : {}),
        }),
        signal: AbortSignal.timeout(env.AI_TIMEOUT_MS),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
      }
      const content = messageContent(await res.json());
      if (content === null) throw new Error("Response had no choices[0].message.content");
      console.log(`[ai] ${task} ok in ${Date.now() - started}ms`);
      return content;
    } catch (err) {
      console.warn(`[ai] ${task} failed after ${Date.now() - started}ms: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  });
}

/**
 * TheFreeLLM is single-turn, so a retry conversation (assistant reply +
 * correction) is folded into one query under the same system prompt.
 */
async function freeLlm(endpoint: string, token: string, messages: ChatMessage[], opts: { maxTokens?: number; temperature?: number }): Promise<string> {
  const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
  const turns = messages.filter((m) => m.role !== "system");
  const query =
    turns.length === 1
      ? turns[0].content
      : turns.map((m) => `${m.role === "user" ? "User" : "Your previous reply"}:\n${m.content}`).join("\n\n");
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ query, system, max_tokens: opts.maxTokens ?? 800, temperature: opts.temperature ?? 0.2 }),
    signal: AbortSignal.timeout(env.AI_TIMEOUT_MS),
  });
  const body = (await res.json().catch(() => ({}))) as { success?: boolean; response?: unknown; error?: string };
  if (!res.ok || !body.success || typeof body.response !== "string") {
    throw new Error(`TheFreeLLM HTTP ${res.status}: ${body.error ?? "no response"}`);
  }
  return body.response;
}

/** Pull the first JSON object out of a reply, tolerating code fences and chatter. */
export function extractJson(raw: string): unknown {
  const unfenced = raw.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, "");
  try {
    return JSON.parse(unfenced);
  } catch {
    const start = unfenced.indexOf("{");
    const end = unfenced.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    try {
      return JSON.parse(escapeRawNewlines(unfenced.slice(start, end + 1)));
    } catch {
      return null;
    }
  }
}

/** Models often put real line breaks inside JSON strings, which JSON.parse rejects; escape them. */
export function escapeRawNewlines(json: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (const c of json) {
    if (inString && !escaped && (c === "\n" || c === "\r" || c === "\t")) {
      out += c === "\n" ? "\\n" : c === "\t" ? "\\t" : "";
      continue;
    }
    if (inString && !escaped && c === '"') inString = false;
    else if (!inString && c === '"') inString = true;
    escaped = inString && !escaped && c === "\\";
    out += c;
  }
  return out;
}
