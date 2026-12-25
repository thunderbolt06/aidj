import { NextRequest, NextResponse } from "next/server";
import OpenAI, { toFile } from "openai";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** 30 s of 16 kHz mono PCM is about 1 MB. */
const MAX_BYTES = 2_500_000;

interface WordHit {
  word: string;
  start: number; // absolute seconds in the track
  end: number;
}

const memCache = new Map<string, WordHit[]>();

/**
 * Word-level audio alignment via Whisper. The page already has the song
 * decoded, so it sends the few seconds around a lyric line (body: 16 kHz mono
 * WAV; query: id, windowStart, word) and gets back every place the word is
 * really sung. This is what lets Lyric DJ cut on the word's actual transient
 * instead of guessing. `available: false` means there is no Whisper to ask -
 * the page then places words by their position in the line.
 */
export async function POST(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const id = q.get("id") ?? "";
  const word = (q.get("word") ?? "").toLowerCase();
  const windowStart = Number(q.get("windowStart"));
  if (!/^[\w-]+$/.test(id) || !word || !Number.isFinite(windowStart))
    return NextResponse.json({ error: "bad request" }, { status: 400 });

  const cacheKey = `${id}|${Math.round(windowStart)}|${word}`;
  const cached = memCache.get(cacheKey);
  if (cached) return NextResponse.json({ available: true, hits: cached });

  const wav = await req.arrayBuffer();
  if (!wav.byteLength || wav.byteLength > MAX_BYTES)
    return NextResponse.json({ error: "bad audio" }, { status: 400 });
  if (!process.env.OPENAI_API_KEY) return NextResponse.json({ available: false, hits: [] });

  try {
    const openai = new OpenAI({ maxRetries: 1, timeout: 30_000 });
    const tr = (await openai.audio.transcriptions.create({
      file: await toFile(wav, "clip.wav", { type: "audio/wav" }),
      model: "whisper-1",
      response_format: "verbose_json",
      timestamp_granularities: ["word"],
    })) as unknown as { words?: { word: string; start: number; end: number }[] };

    const hits: WordHit[] = (tr.words ?? [])
      .filter((w) => {
        const norm = w.word.toLowerCase().replace(/[^\p{L}\p{N}']+/gu, "");
        return !!norm && (norm.startsWith(word) || word.startsWith(norm));
      })
      .map((w) => ({
        word: w.word.trim(),
        start: windowStart + w.start,
        end: windowStart + w.end,
      }));

    memCache.set(cacheKey, hits);
    return NextResponse.json({ available: true, hits });
  } catch (e) {
    console.error("align:", e instanceof Error ? e.message : e);
    return NextResponse.json({ available: false, hits: [] });
  }
}
