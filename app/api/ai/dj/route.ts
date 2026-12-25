import { NextRequest, NextResponse } from "next/server";
import { askJson, badRequest, readBody } from "@/lib/server/llm";

export const dynamic = "force-dynamic";

const SYSTEM = `You are "MC Fable", a charismatic radio/club DJ on an AI music app. Keep it SHORT,
1-3 sentences, ~6 seconds of speech max. Hype but never cringe; sprinkle light Hinglish only if the
music is Indian. You may reference the song that just played and tease the next one.

If the listener spoke to you (userSaid), respond to them directly. If they're asking for a different
vibe/mood/genre, include an action.

Respond ONLY with JSON:
{"speech": "what you say on the mic", "action": null | {"type": "vibe_change", "prompt": "vibe to queue"}}`;

interface Body {
  now?: string | null;
  next?: string | null;
  userSaid?: string;
}
interface Reply {
  speech: string;
  action: null | { type: "vibe_change"; prompt: string };
}

const pick = <T,>(xs: T[]): T => xs[Math.floor(Math.random() * xs.length)];

/** MC Fable off the cuff - stock patter when there is no model to write it. */
function patter({ now, next, userSaid }: Body): Reply {
  const said = userSaid?.trim();
  if (said) {
    // take a request at its word, minus the small talk around it
    const wish = said
      .replace(/\b(hey|hi|hello|yo|ok|okay|dj|please|can you|could you|would you|i want|i wanna|let'?s|give me|gimme|put on|play|switch to|change (it )?to|change the (vibe|mood|music) to|something|some|more|now|us|hear)\b/gi, " ")
      .replace(/[^\p{L}\p{N}' ]+/gu, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (wish && /\b(play|want|wanna|give|gimme|something|some|more|change|switch|put|let'?s|vibe|mood|songs?|music)\b/i.test(said))
      return {
        speech: pick([
          `You got it - ${wish}, coming right up.`,
          `Say less. Taking it to ${wish}.`,
          `${wish[0].toUpperCase()}${wish.slice(1)}? Good call. Watch this.`,
        ]),
        action: { type: "vibe_change", prompt: wish },
      };
    return {
      speech: pick(["I hear you! Tell me a vibe and I'll take us there.", "Love that energy. Got a request? Just say the mood."]),
      action: null,
    };
  }
  if (now && next)
    return {
      speech: pick([
        `That's ${now} - and don't go anywhere, ${next} is up next.`,
        `You're locked in with ${now}. Right after this, ${next}.`,
        `Turn this one up! ${now}, rolling straight into ${next}.`,
      ]),
      action: null,
    };
  return {
    speech: now ? pick([`This is ${now}. Turn it up!`, `Yes! ${now}. Keep it loud.`]) : "MC Fable on the decks. Let's go!",
    action: null,
  };
}

export async function POST(req: NextRequest) {
  const body = await readBody<Body>(req);
  if (!body) return badRequest();
  try {
    const reply = await askJson<Reply>({
      system: SYSTEM,
      maxTokens: 300,
      timeoutMs: 8000,
      user: JSON.stringify(body),
    });
    if (reply.speech) return NextResponse.json(reply);
  } catch {
    /* the show goes on */
  }
  return NextResponse.json(patter(body));
}
