"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import type { LyricLine, Track } from "@/lib/types";
import { getEngine, loadStem, loadTrack, type LoadedTrack } from "@/lib/client/dj";
import { quickInstrumental } from "@/lib/audio/quickInstrumental";
import { SearchPicker } from "@/components/SearchPicker";
import { HeatmapBar } from "@/components/HeatmapBar";
import { Cover } from "@/components/Cover";

async function fetchLyrics(t: Track): Promise<{ lines: LyricLine[]; synced: boolean }> {
  const clean = t.title.replace(/[([].*?[)\]]/g, "").trim();
  const res = await fetch(
    `/api/lyrics?track=${encodeURIComponent(clean)}&artist=${encodeURIComponent(t.artist)}&duration=${t.duration}`
  );
  if (!res.ok) return { lines: [], synced: false };
  return res.json();
}

export default function KaraokePage() {
  const [track, setTrack] = useState<Track | null>(null);
  const [loaded, setLoaded] = useState<LoadedTrack | null>(null);
  const [instrumental, setInstrumental] = useState<AudioBuffer | null>(null);
  // how the vocals came off: "quick" in the browser within a second, "studio"
  // once the separated stem arrives, "none" when neither worked
  const [strip, setStrip] = useState<"idle" | "quick" | "studio" | "none">("idle");
  const [stripVocals, setStripVocals] = useState(true);
  const [lyrics, setLyrics] = useState<LyricLine[]>([]);
  const [synced, setSynced] = useState(false);
  const [status, setStatus] = useState("");
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const lineRefs = useRef<Map<number, HTMLLIElement>>(new Map());
  // the song on screen: anything that finishes for an earlier pick is dropped
  const picked = useRef("");

  useEffect(() => {
    const id = setInterval(() => setPosition(getEngine().position()), 200);
    return () => {
      clearInterval(id);
      picked.current = "";
      getEngine().stop();
    };
  }, []);

  async function pick(t: Track) {
    picked.current = t.id;
    const stale = () => picked.current !== t.id;
    setTrack(t);
    setLoaded(null);
    setLyrics([]);
    setInstrumental(null);
    setStrip("idle");
    setPlaying(false);
    lineRefs.current.clear();
    getEngine().stop();
    setStatus("loading the song…");

    // the studio-quality version takes minutes the first time; it replaces the
    // quick one for the next play when it lands
    const stem = loadStem(t.id, "instrumental").catch(() => null);
    const [l, ly] = await Promise.all([
      loadTrack(t.id).catch(() => null),
      fetchLyrics(t).catch(() => ({ lines: [], synced: false })),
    ]);
    if (stale()) return;
    if (!l) {
      setStatus("couldn't load that song - try another");
      return;
    }
    const quick = await quickInstrumental(l.buffer).catch(() => null);
    if (stale()) return;
    setInstrumental(quick);
    setStrip(quick ? "quick" : "none");
    setLoaded(l);
    setLyrics(ly.lines);
    setSynced(ly.synced);
    setStatus(ly.lines.length ? "" : "no lyrics found - try another version");

    const studio = await stem;
    if (stale() || !studio) return;
    setInstrumental(studio);
    setStrip("studio");
  }

  /** The buffer we should be singing over right now. */
  const activeBuffer = (): AudioBuffer | null =>
    stripVocals && instrumental ? instrumental : (loaded?.buffer ?? null);

  async function play(fromSec = 0) {
    const buf = activeBuffer();
    if (!buf) return;
    await getEngine().resume();
    getEngine().startTrack(buf, fromSec);
    setPlaying(true);
  }

  /** Flip vocals on/off mid-song without losing the playhead. */
  function toggleVocals(next: boolean) {
    setStripVocals(next);
    if (!playing || !loaded) return;
    const pos = getEngine().position();
    const buf = next && instrumental ? instrumental : loaded.buffer;
    getEngine().startTrack(buf, pos);
  }

  const currentLine = lyrics.findLast?.((l) => l.time <= position) ?? null;

  useEffect(() => {
    if (!currentLine) return;
    lineRefs.current
      .get(currentLine.time)
      ?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [currentLine]);

  return (
    <main className="mx-auto w-full max-w-3xl p-6 space-y-6">
      <header>
        <h1 className="text-2xl font-bold">Karaoke</h1>
        <p className="text-sm text-zinc-400">
          Real karaoke: the vocals are stripped off, the lyrics stay on screen,
          you are the singer. Want songs chained by their lyrics? That moved to{" "}
          <Link href="/lyricdj" className="text-cyan-400 underline">
            Lyric DJ
          </Link>
          .
        </p>
      </header>

      <SearchPicker placeholder="What are we singing?" onPick={pick} />
      {track && (
        <div className="flex items-center gap-3">
          <Cover src={track.thumbnail} className="h-14 w-14 rounded-lg" />
          <div className="min-w-0">
            <p className="truncate text-sm">
              {track.title}{" "}
              {synced && <span className="text-emerald-400">· synced ✓</span>}
              {strip === "studio" && (
                <span className="ml-1 text-emerald-400">· vocals removed ✓</span>
              )}
              {strip === "quick" && (
                <span className="ml-1 text-emerald-400">· vocals turned down ✓</span>
              )}
            </p>
            <p className="truncate text-xs text-zinc-400">{track.artist}</p>
          </div>
        </div>
      )}
      {status && <p role="status" className="text-sm text-amber-400">{status}</p>}
      {strip === "none" && (
        <p className="text-sm text-zinc-400">
          The vocals can&apos;t be taken off this recording - you can still sing over it.
        </p>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <button
          onClick={() => play(0)}
          disabled={!loaded || !lyrics.length}
          className="rounded-lg bg-cyan-600 px-5 py-2 font-semibold hover:bg-cyan-500 disabled:opacity-40"
        >
          ▶ Sing
        </button>
        <button
          onClick={() => {
            getEngine().stop();
            setPlaying(false);
          }}
          className="rounded-lg border border-zinc-700 px-4 py-2 text-sm"
        >
          Stop
        </button>
        <label
          className="flex items-center gap-2 text-sm text-zinc-300"
          title="Off = sing over the original track"
        >
          <input
            type="checkbox"
            checked={stripVocals}
            onChange={(e) => toggleVocals(e.target.checked)}
            disabled={strip === "none"}
          />
          🎤 Strip vocals
        </label>
      </div>

      {playing && loaded && (
        <HeatmapBar
          meta={loaded.meta}
          position={position}
          onSeek={(sec) => play(sec)}
        />
      )}

      {playing && lyrics.length > 0 && (
        <ul className="max-h-96 space-y-2 overflow-y-auto rounded-xl border border-zinc-800 p-6 text-center">
          {lyrics.map((l) => (
            <li
              key={l.time}
              ref={(el) => {
                if (el) lineRefs.current.set(l.time, el);
              }}
              onClick={() => play(l.time)}
              className={`cursor-pointer text-lg transition ${
                currentLine?.time === l.time
                  ? "scale-105 font-bold text-cyan-300"
                  : "text-zinc-500 hover:text-zinc-300"
              }`}
            >
              {l.text}
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
