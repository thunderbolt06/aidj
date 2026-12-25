import { NextRequest, NextResponse } from "next/server";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import Replicate from "replicate";
import { getAudioBytes } from "@/lib/server/library";

export const dynamic = "force-dynamic";
// 300s is the ceiling on the Vercel hobby plan - a larger value fails the deploy
export const maxDuration = 300;

// On Vercel only /tmp is writable; locally this is still fine. Cache is a
// best-effort speed-up (Replicate is the source of truth), so ephemeral is ok.
const STEMS_DIR = path.join(tmpdir(), "aidj-stems");

/**
 * Real stem separation via Replicate demucs (htdemucs, two-stem mode).
 * ?stem=vocals returns the vocal stem, ?stem=instrumental the rest.
 * Slow (1-4 min uncached) and needs Replicate credit - results are cached.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  if (!/^[\w-]+$/.test(id)) return NextResponse.json({ error: "bad track id" }, { status: 400 });
  const stem = req.nextUrl.searchParams.get("stem") ?? "vocals";
  if (!["vocals", "instrumental"].includes(stem))
    return NextResponse.json({ error: "stem must be vocals|instrumental" }, { status: 400 });
  if (!process.env.REPLICATE_API_TOKEN)
    return NextResponse.json({ error: "stem separation is not set up" }, { status: 503 });

  await mkdir(STEMS_DIR, { recursive: true });
  const cachePath = path.join(STEMS_DIR, `${id}-${stem}.mp3`);
  try {
    const cached = await readFile(cachePath);
    return audioResponse(cached);
  } catch {
    /* not cached */
  }

  try {
    // the vocals and the instrumental of a song come out of ONE paid run: a
    // request for the other half waits for the run already under way
    const running = runs.get(id);
    const run = running ?? separate(id).finally(() => runs.delete(id));
    if (!running) runs.set(id, run);
    const wanted = (await run)[stem as "vocals" | "instrumental"];
    if (!wanted) throw new Error(`no ${stem} stem in the result`);
    return audioResponse(wanted);
  } catch (e) {
    console.error("stems:", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "stem separation is unavailable right now" }, { status: 502 });
  }
}

type Stems = { vocals?: Buffer; instrumental?: Buffer };
const runs = new Map<string, Promise<Stems>>();

/** One demucs run; both stems are cached. */
async function separate(id: string): Promise<Stems> {
  const audio = await getAudioBytes(id);
  const replicate = new Replicate();

  // resolve latest version of the demucs model at call time
  const model = (await replicate.models.get("ryan5453", "demucs")) as {
    latest_version?: { id: string };
  };
  const version = model.latest_version?.id;
  if (!version) throw new Error("could not resolve demucs version");

  const output = (await replicate.run(
    `ryan5453/demucs:${version}` as `${string}/${string}:${string}`,
    {
      input: {
        audio: new Blob([new Uint8Array(audio)], { type: "audio/mpeg" }),
        stem: "vocals", // two-stem mode: vocals + accompaniment
        output_format: "mp3",
      },
    }
  )) as Record<string, unknown>;

  // demucs two-stem output: { vocals: url, no_vocals/other: url }
  const pickUrl = (o: unknown): string | null => {
    if (typeof o === "string") return o;
    if (o && typeof (o as { url?: () => URL }).url === "function")
      return (o as { url: () => URL }).url().toString();
    return null;
  };
  // one demucs run yields BOTH stems - cache both so the sibling request
  // (e.g. instrumental after vocals) is free
  const instKey =
    ["no_vocals", "accompaniment", "other", "instrumental"].find(
      (k) => output[k]
    ) ?? "no_vocals";
  const urls = {
    vocals: pickUrl(output["vocals"]),
    instrumental: pickUrl(output[instKey]),
  };
  const stems: Stems = {};
  for (const name of ["vocals", "instrumental"] as const) {
    const url = urls[name];
    const res = url ? await fetch(url) : null;
    if (!res?.ok) continue;
    const buf = Buffer.from(await res.arrayBuffer());
    stems[name] = buf;
    // the cache only saves money next time - a full disk must not fail this one
    await writeFile(path.join(STEMS_DIR, `${id}-${name}.mp3`), buf).catch(() => {});
  }
  return stems;
}

function audioResponse(buf: Buffer) {
  return new NextResponse(new Uint8Array(buf), {
    headers: {
      "Content-Type": "audio/mpeg",
      "Cache-Control": "public, max-age=604800",
    },
  });
}
