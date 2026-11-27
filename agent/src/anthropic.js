// Small Anthropic Messages API client. Used only when ANTHROPIC_API_KEY is set.
// The key is read from the environment and never logged.

export const MODEL = process.env.ACCEPTOR_MODEL || "claude-sonnet-5-5";

export function modelReady() {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}

export async function askModel({ system, user, maxTokens = 2000, fetchFn = fetch }) {
  const res = await fetchFn("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": process.env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: maxTokens,
      system,
      messages: [{ role: "user", content: user }],
    }),
  });
  if (!res.ok) {
    throw new Error(`Anthropic API returned HTTP ${res.status}`);
  }
  const body = await res.json();
  const text = (body.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
  return { text, usage: body.usage || null };
}

// Pull the first JSON object or array out of a model reply.
export function parseJsonReply(text) {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const src = fenced ? fenced[1] : text;
  const start = src.search(/[[{]/);
  if (start < 0) throw new Error("no JSON in model reply");
  const open = src[start];
  const close = open === "{" ? "}" : "]";
  const end = src.lastIndexOf(close);
  return JSON.parse(src.slice(start, end + 1));
}
