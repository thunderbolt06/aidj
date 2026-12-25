import Anthropic from "@anthropic-ai/sdk";
import { extractJson } from "@/lib/server/extractJson";

/**
 * The one door to Claude for every AI route.
 *
 * The app has to keep playing when Claude can't answer (no key, a revoked key,
 * no credit, an outage), so callers always pair this with a deterministic
 * answer of their own. That only feels seamless if failing is FAST: a set asks
 * for a plan every song, so a key that was just refused is not tried again for
 * a while, and a slow reply is cut off instead of retried for minutes.
 */
const MODEL = "claude-haiku-4-5";
const REFUSED_PAUSE_MS = 5 * 60_000;

let refusedUntil = 0;
let client: Anthropic | null = null;

/** The key itself is the problem - asking again right away can't help. */
function isRefusal(e: unknown): boolean {
  if (!(e instanceof Anthropic.APIError)) return false;
  return (
    e.status === 401 || e.status === 403 || (e.status === 400 && /credit balance/i.test(e.message))
  );
}

/** Ask Claude for a JSON object. Throws whenever there is no usable answer. */
export async function askJson<T>(opts: {
  system: string;
  user: string;
  maxTokens: number;
  timeoutMs?: number;
}): Promise<T> {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error("AI is not configured");
  if (Date.now() < refusedUntil) throw new Error("AI is unavailable");
  client ??= new Anthropic({ maxRetries: 1 });
  try {
    const msg = await client.messages.create(
      {
        model: MODEL,
        max_tokens: opts.maxTokens,
        system: opts.system,
        messages: [{ role: "user", content: opts.user }],
      },
      { timeout: opts.timeoutMs ?? 15_000 }
    );
    const block = msg.content.find((b) => b.type === "text");
    return extractJson<T>(block?.type === "text" ? block.text : "");
  } catch (e) {
    if (isRefusal(e)) {
      refusedUntil = Date.now() + REFUSED_PAUSE_MS;
      console.error("claude refused the key:", e instanceof Error ? e.message : e);
    }
    throw e;
  }
}

/** The request's JSON object, or null when the body isn't one. */
export async function readBody<T = Record<string, unknown>>(req: Request): Promise<T | null> {
  const body = await req.json().catch(() => null);
  return body && typeof body === "object" && !Array.isArray(body) ? (body as T) : null;
}

export const badRequest = () => Response.json({ error: "bad request" }, { status: 400 });
