import { NextRequest, NextResponse } from "next/server";
import { askJson, badRequest, readBody } from "@/lib/server/llm";
import Replicate from "replicate";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const MUSICGEN =
  "meta/musicgen:671ac645ce5e552cc63a54a2bbff63fcf798043055d2dac5fc9e36a837eedcfb";

const SYSTEM = `You write prompts for MusicGen (text-to-music) to create a short DJ bridge clip
that connects two songs. You get both songs' titles and BPMs. Describe instrumentation, genre
blend, energy, and tempo so the clip starts in song A's world and ends in song B's world.
One paragraph, concrete musical language, no song or artist names (MusicGen doesn't know them).
Respond ONLY with JSON: {"prompt": "...", "bpm": n}`;

export async function POST(req: NextRequest) {
  if (!process.env.REPLICATE_API_TOKEN) {
    return NextResponse.json(
      { error: "the bridge composer is not set up" },
      { status: 503 }
    );
  }
  const body = await readBody<{ a?: { bpm?: number }; b?: { bpm?: number }; duration?: number }>(req);
  if (!body) return badRequest();
  const { a, b, duration = 10 } = body;

  let bpm = a?.bpm ?? 120;
  let prompt = `energetic DJ transition bridge, ${bpm} bpm, builds tension and releases`;
  try {
    const j = await askJson<{ prompt?: string; bpm?: number }>({
      system: SYSTEM,
      maxTokens: 300,
      user: JSON.stringify({ songA: a, songB: b }),
    });
    if (j.prompt) prompt = j.prompt;
    bpm = j.bpm ?? bpm;
  } catch {
    /* the stock brief above still composes a usable bridge */
  }

  const replicate = new Replicate();
  let output: unknown;
  try {
    output = await replicate.run(MUSICGEN, {
      input: {
        prompt: `${prompt} ${bpm} bpm.`,
        duration: Math.min(Math.max(duration, 5), 20),
        model_version: "stereo-large",
        output_format: "mp3",
        normalization_strategy: "loudness",
      },
    });
  } catch (e) {
    // the real reason (e.g. "Insufficient credit") is for the logs
    console.error("bridge:", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "the bridge composer is unavailable right now" }, { status: 502 });
  }

  // replicate returns a URL (or FileOutput with .url())
  const url =
    typeof output === "string"
      ? output
      : (output as { url?: () => URL }).url?.().toString() ?? String(output);

  const audio = await fetch(url);
  if (!audio.ok) {
    return NextResponse.json({ error: "bridge fetch failed", url }, { status: 502 });
  }
  const buf = Buffer.from(await audio.arrayBuffer());
  return new NextResponse(new Uint8Array(buf), {
    headers: {
      "Content-Type": "audio/mpeg",
      "X-Bridge-Prompt": encodeURIComponent(prompt),
    },
  });
}
