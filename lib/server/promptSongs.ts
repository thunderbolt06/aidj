import {
  libraryStats,
  loadCatalog,
  pickForIntent,
  type CatalogRow,
  type IntentFilter,
} from "@/lib/server/library";
import { loadVibeIndex, resolveVibes } from "@/lib/server/vibes";

/**
 * Reading a request without a model: what every feature falls back to when
 * Claude can't answer, so a typed vibe always ends in songs.
 */

/** "90s" / "1990s" -> the decade, "2014" -> the years around it. */
function eraOf(p: string): [number, number] | null {
  const year = /\b(19[5-9]\d|20[0-4]\d)\b(?!s)/.exec(p);
  if (year) return [Number(year[1]) - 1, Number(year[1]) + 1];
  const decade = /\b((?:19|20)?\d0)'?s\b/.exec(p);
  if (!decade) return null;
  const d = Number(decade[1]);
  const from = d >= 1900 ? d : d >= 50 ? 1900 + d : 2000 + d;
  return [from, from + 9];
}

export function heuristicFilter(
  prompt: string,
  genres: string[],
  moods: string[]
): IntentFilter & { vibe: string; transitionStyleHint: string } {
  const p = prompt.toLowerCase();
  // from the start of a word: "rain" is weather in "rainy", not in "train"
  const has = (...w: string[]) => w.some((x) => new RegExp(`\\b${x}`).test(p));
  const calm = has("chill", "calm", "relax", "sleep", "study", "focus", "lofi", "lo-fi", "sad", "rain", "night", "coding", "read");
  const hype = has("party", "hype", "gym", "workout", "run", "dance", "energy", "banger", "club", "rave", "pump");
  return {
    vibe: prompt.slice(0, 40),
    energyArc: hype ? "build" : calm ? "flat" : "peak_and_release",
    transitionStyleHint: hype ? "bass_swap" : "crossfade",
    genres: genres.filter((g) => p.includes(g.toLowerCase())),
    moods: moods.filter((m) => p.includes(m.toLowerCase())),
    keywords: p.split(/[^a-z0-9]+/).filter((w) => w.length > 3).slice(0, 4),
    intensity: calm ? [0, 0.5] : hype ? [0.65, 1] : [0.35, 0.8],
    instrumental: has("study", "focus", "coding", "sleep", "instrumental") ? true : null,
    era: eraOf(p),
  };
}

const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Songs by an artist the request names, or none. */
function byNamedArtist(songs: CatalogRow[], request: string): CatalogRow[] {
  const p = plain(request);
  if (!p) return [];
  return songs.filter((r) =>
    r.artist.split(/,|&|\bfeat\b\.?|\bft\b\.?/i).some((name) => {
      const n = plain(name);
      // a one-word name ("Rain") only counts when it is the whole request
      return n === p || (n.includes(" ") && ` ${p} `.includes(` ${n} `));
    })
  );
}

/** Songs that fit a request, best guesses first. */
export async function songsForPrompt(
  request: string,
  count: number,
  opts: { languages?: string[]; source?: string; exclude?: string[]; vocalsOnly?: boolean } = {}
): Promise<CatalogRow[]> {
  const [cat, stats, index] = await Promise.all([
    loadCatalog(),
    libraryStats(opts.languages, opts.source),
    loadVibeIndex(),
  ]);
  const skip = new Set(opts.exclude ?? []);
  const wanted = (r: CatalogRow) =>
    r.kind === "song" && !skip.has(r.id) && !(opts.vocalsOnly && r.instrumental);

  const artist = byNamedArtist(cat.tracks.filter(wanted), request);
  if (artist.length >= 4)
    return artist.sort((a, b) => b.popularity - a.popularity).slice(0, count);

  const filter = heuristicFilter(
    request,
    stats.genres.map((g) => g.name),
    stats.moods.map((m) => m.name)
  );
  // half again as many as asked: instrumentals may be dropped below
  const rows = await pickForIntent(filter, Math.ceil(count * 1.5), opts.languages, {
    vibes: index ? resolveVibes(index, request) : [],
    exclude: opts.exclude,
    source: opts.source,
  });
  return rows.filter(wanted).slice(0, count);
}
