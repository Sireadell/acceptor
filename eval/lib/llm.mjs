// One small OpenAI-style chat call, for the comparison's model arms and the
// outside job writer. Reads LLM_BASE_URL and LLM_API_KEY from the environment or
// the project .env; the key is never printed.
import { readEnvValue } from "../../agent/src/telegraph.js";

export const JUDGE_MODEL = process.env.EVAL_JUDGE_MODEL || "openai/gpt-oss-120b";
export const WRITER_MODEL = process.env.EVAL_WRITER_MODEL || "qwen/qwen3.8-27b";

const base = () => String(process.env.LLM_BASE_URL || readEnvValue("LLM_BASE_URL") || "").replace(/\/$/, "");
const key = () => process.env.LLM_API_KEY || readEnvValue("LLM_API_KEY");

export function llmReady() {
  return Boolean(base() && key());
}

export async function chat({ model, system, user, temperature = 0, maxTokens = 1800, retries = 5 }) {
  if (!llmReady()) throw new Error("Set LLM_BASE_URL and LLM_API_KEY (an OpenAI-compatible chat endpoint).");
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(`${base()}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key()}` },
      body: JSON.stringify({ model, temperature, max_tokens: maxTokens, ...(String(model).startsWith("openai/gpt-oss") ? { reasoning_effort: "low" } : {}), messages: [{ role: "system", content: system }, { role: "user", content: user }] }),
      signal: AbortSignal.timeout(120_000),
    }).catch((err) => ({ ok: false, status: 0, text: async () => err.message }));
    if (res.ok) {
      const body = await res.json();
      const text = body.choices?.[0]?.message?.content ?? "";
      return { text: text.replace(/<think>[\s\S]*?<\/think>/g, "").trim(), usage: body.usage || null };
    }
    if (attempt >= retries || (res.status && res.status < 429 && res.status !== 408)) throw new Error(`model call failed: HTTP ${res.status}`);
    const wait = Number(res.headers?.get?.("retry-after")) || 2 ** attempt;
    await new Promise((r) => setTimeout(r, wait * 1000));
  }
}
