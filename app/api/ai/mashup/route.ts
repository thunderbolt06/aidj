import { NextRequest, NextResponse } from "next/server";
import { askJson, badRequest, readBody } from "@/lib/server/llm";
import { knownSongs, type CatalogRow } from "@/lib/server/library";
import { songsForPrompt } from "@/lib/server/promptSongs";
import { camelotDistance } from "@/lib/audio/analysis";

export const dynamic = "force-dynamic";

const SYSTEM = `You design multi-song mashups for an AI DJ app. The user gives an intent - a
prompt, a singer, a year/era, or a theme - and the numbered list of songs the app has, with
their BPM and Camelot key. Pick ONLY from that list, by number: songs that fit the intent and
mash well together - BPMs within ~10% of each other, compatible energy, recognizable hooks.

The first song is the BED (groove/instrumental body), the second is the first TOPPER
(melody/vocal hook). The rest are rotation candidates that will take turns layering in,
ordered for flow. If the intent names one artist (e.g. "Taylor Swift"), every song is by
that artist.

Also choose the structure:
- "layer": songs play simultaneously, layers rotating (default)
- "alternate": hooks ping-pong every 8 bars

Respond ONLY with JSON:
{"title": "catchy mashup name", "structure": "layer" | "alternate",
 "songs": [<number from the list> x6-8, bed first, first topper second],
 "reasoning": "one fun sentence"}`;

interface Body {
  prompt?: string;
  /** Songs already used, as the `id:` queries an earlier design returned. */
  exclude?: string[];
}

/** The intent without the words every mashup request carries. */
const essence = (prompt: string) =>
  prompt
    .replace(/\b(an?|the|endless|mash-?ups?|of|famous|songs?|from|around|about|all|by|nostalgia)\b/gi, " ")
    .replace(/[^\p{L}\p{N}' ]+/gu, " ")
    .split(/\s+/)
    // "Arijit Singh songs - all songs by Arijit Singh" names them once
    .filter((w, i, all) => w && all.findIndex((x) => x.toLowerCase() === w.toLowerCase()) === i)
    .join(" ");

/** The largest group of songs that share a tempo, bed first, ordered by key. */
function inTempo(rows: CatalogRow[], count: number): CatalogRow[] {
  const near = (bed: CatalogRow) =>
    rows.filter((r) => r !== bed && r.bpm > 0 && bed.bpm > 0 && Math.abs(r.bpm / bed.bpm - 1) <= 0.1);
  let bed = rows[0];
  for (const r of rows) if (near(r).length > near(bed).length) bed = r;
  if (!bed) return [];
  const group = near(bed).sort(
    (a, b) => camelotDistance(bed.camelot, a.camelot) - camelotDistance(bed.camelot, b.camelot)
  );
  // too few in one tempo: the rest still play, just stretched less neatly
  const rest = rows.filter((r) => r !== bed && !group.includes(r));
  return [bed, ...group, ...rest].slice(0, count);
}

export async function POST(req: NextRequest) {
  const body = await readBody<Body>(req);
  if (!body?.prompt) return badRequest();
  const { prompt } = body;
  const exclude = (body.exclude ?? []).map((s) => String(s).replace(/^id:/, ""));
  const wish = essence(prompt) || prompt;
  try {
    const fits = await songsForPrompt(wish, 60, { exclude, vocalsOnly: true });
    try {
      const seen = new Set([...exclude, ...fits.map((r) => r.id)]);
      const list = [...fits, ...(await knownSongs(300)).filter((r) => !seen.has(r.id))];
      const d = await askJson<{ title?: string; structure?: string; songs?: number[]; reasoning?: string }>({
        system: SYSTEM,
        maxTokens: 600,
        timeoutMs: 20_000,
        user:
          `Available songs:\n${list
            .map((r, i) => `${i + 1}. ${r.artist} - ${r.title} (${Math.round(r.bpm)} BPM, ${r.camelot ?? "?"})`)
            .join("\n")}\n\nIntent: ${prompt}`,
      });
      const songs = [...new Set(d.songs ?? [])].map((n) => list[n - 1]).filter(Boolean);
      if (songs.length >= 2)
        return NextResponse.json({
          title: d.title ?? wish,
          structure: d.structure ?? "layer",
          songs: songs.map((r) => `id:${r.id}`),
          reasoning: d.reasoning ?? "",
        });
    } catch {
      /* matched by tempo and key below */
    }
    return NextResponse.json({
      title: `${wish} mashup`,
      structure: "layer",
      songs: inTempo(fits, 7).map((r) => `id:${r.id}`),
      reasoning: "Picked to share a tempo, so every hook lands on the same beat.",
    });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "design failed" },
      { status: 503 }
    );
  }
}
