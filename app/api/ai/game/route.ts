import { NextRequest, NextResponse } from "next/server";
import { askJson, badRequest, readBody } from "@/lib/server/llm";
import { knownSongs } from "@/lib/server/library";
import { songsForPrompt } from "@/lib/server/promptSongs";

export const dynamic = "force-dynamic";

const SYSTEM = `You pick songs for a 2-team party game: the instrumental plays and a team must SING
the lyrics to prove they know the song. The user gives a vibe prompt (possibly Hinglish).

Rules for your picks:
- Singable, popular PARTY songs fitting the vibe - songs where a room full of people
  plausibly knows the chorus words.
- Order them EASY → HARD. Easy = mega-famous, everyone can sing the hook instantly.
  Hard = still known, but only real fans can produce the lyrics.
- You are given the numbered list of songs the app actually has. Pick ONLY from that list,
  by number - a song that is not on it cannot be played.

Respond with ONLY JSON:
{
  "gameName": "short playful name for this game round",
  "songs": [
    { "n": <number from the list>, "difficulty": 1 }
  ]
}
Return 14-18 songs, difficulty as integers 1 (easiest) to 10 (hardest), sorted ascending.`;

interface Body {
  prompt?: string;
  languages?: string[];
  songSource?: string;
}

/** A setlist without the model: known songs that fit the vibe, biggest hits first. */
async function plainSetlist({ prompt, languages, songSource }: Body) {
  const COUNT = 16;
  const fit = prompt?.trim()
    ? await songsForPrompt(prompt, 60, { languages, source: songSource, vocalsOnly: true })
    : [];
  // the best known of what fits - a room has to be able to sing it
  const picked = fit.sort((a, b) => b.popularity - a.popularity).slice(0, COUNT);
  if (picked.length < COUNT) {
    const have = new Set(picked.map((r) => r.id));
    const hits = (await knownSongs(120, languages, songSource)).filter(
      (r) => !r.instrumental && !have.has(r.id)
    );
    while (picked.length < COUNT && hits.length)
      picked.push(hits.splice(Math.floor(Math.random() * hits.length), 1)[0]);
    picked.sort((a, b) => b.popularity - a.popularity);
  }
  return {
    gameName: prompt?.trim().slice(0, 40) || "Songs everyone knows",
    songs: picked.map((r, i) => ({
      query: `id:${r.id}`,
      difficulty: 1 + Math.round((i / Math.max(1, picked.length - 1)) * 9),
    })),
  };
}

export async function POST(req: NextRequest) {
  const body = await readBody<Body>(req);
  if (!body) return badRequest();
  const { prompt, languages, songSource } = body;
  try {
    const songs = await knownSongs(500, languages, songSource);
    try {
      const plan = await askJson<{ gameName?: string; songs?: { n: number; difficulty: number }[] }>({
        system: SYSTEM,
        maxTokens: 1200,
        timeoutMs: 20_000,
        user:
          `Available songs:\n${songs.map((r, i) => `${i + 1}. ${r.artist} - ${r.title}`).join("\n")}` +
          `\n\nVibe: ${prompt || "singable party songs"}`,
      });
      const picks = (plan.songs ?? []).filter((p) => songs[p.n - 1]);
      if (picks.length >= 4)
        return NextResponse.json({
          gameName: plan.gameName ?? "Sing-It Showdown",
          // exact `id:` lookups - the page resolves each through search as before
          songs: picks.map((p) => ({ query: `id:${songs[p.n - 1].id}`, difficulty: p.difficulty })),
        });
    } catch {
      /* the plain setlist below */
    }
    return NextResponse.json(await plainSetlist(body));
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "could not build a game" },
      { status: 503 }
    );
  }
}
