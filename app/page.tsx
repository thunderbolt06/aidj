"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import type { Track } from "@/lib/types";
import { getEngine, leaveIfSignedOut, loadTrack, planTracks, resolvePicks, takePendingPlay } from "@/lib/client/dj";
import { useAutoMix } from "@/lib/client/useAutoMix";
import { MIN_PLAY_RANGE, useMinPlaySec } from "@/lib/client/playerPrefs";
import { getSelectedLanguages, useLanguagePrefs } from "@/lib/client/langPrefs";
import { getSongSource } from "@/lib/client/sourcePrefs";
import { listenerHistory } from "@/lib/client/history";
import { LanguagePicker, useAvailableLanguages } from "@/components/LanguagePicker";
import { SongSourcePicker } from "@/components/SongSourcePicker";
import { SearchPicker } from "@/components/SearchPicker";
import { Cover } from "@/components/Cover";
import { HeatmapBar } from "@/components/HeatmapBar";
import { VolumeControl } from "@/components/VolumeControl";
import {
  PauseIcon,
  PlayIcon,
  ShuffleIcon,
  SkipBackIcon,
  SkipForwardIcon,
} from "@/components/icons";
import VIBES from "@/lib/vibes.json";
import { TransitionRating } from "@/components/TransitionRating";

/**
 * Home = the Compilation deck. A streaming-app shell (bottom player dock,
 * queue sheet) rebuilt around a different listening contract than
 * Spotify/YT Music: songs don't play out, the DJ hops when a song has given
 * its best moment, and YOU steer it physically:
 *   - tap spacebar = pause / resume
 *   - BACK: transition back to the last song, where it was left
 *   - NEXT: quick tap skips; press & hold builds tension, release drops
 *   - 9-grid = pick the next door instead of a linear queue
 * The seekbar is the replay heatmap: you see WHERE the famous part is, and
 * click/drag on it scrubs with a vinyl-scratch transition.
 */

interface Suggestion {
  track: Track;
  tag: "safe" | "shift" | "wild";
}

// situations someone reaches for music in, plus the genres the library is
// deep in - shuffled a chunk at a time so the hero doesn't turn into a wall
// of pills. The list lives in lib/vibes.json because the monthly playlist
// harvest (scripts/library/harvest_vibes.py) reads it too: every chip is
// backed by the public playlists found for it, so each resolves to songs
// people actually file under that vibe.
const VIBE_CHIP_POOL: string[] = VIBES.general;
const HINDI_CHIP_POOL: string[] = VIBES.hindi;
const PUNJABI_CHIP_POOL: string[] = VIBES.punjabi;

/** Languages that bring their own vibes; a vibe from one asks for its songs. */
const LANGUAGE_CHIPS: Record<string, string[]> = {
  hindi: HINDI_CHIP_POOL,
  punjabi: PUNJABI_CHIP_POOL,
};

function chipLanguage(text: string): string | undefined {
  return Object.keys(LANGUAGE_CHIPS).find((code) => LANGUAGE_CHIPS[code].includes(text));
}

// general situations that work in any language and that those lists have no
// version of - the rest of VIBE_CHIP_POOL is either covered there ("road
// trip", "gym workout time") or leans on English-library genres and
// instrumentals ("jazz", "study focus session")
const ANY_LANGUAGE_CHIPS: string[] = VIBES.anyLanguage;

/**
 * One list for every setup: the general vibes, plus the Hindi / Punjabi ones
 * whenever the library has those songs and the language choice lets them
 * play. Only languages the library actually holds count - a leftover setting
 * must not swap the list for vibes that cannot be played.
 */
function chipPoolFor(selected: string[], available: string[]): string[] {
  const picked = selected.filter((c) => available.includes(c));
  const own = (picked.length ? picked : available).filter((c) => c in LANGUAGE_CHIPS);
  if (!own.length) return VIBE_CHIP_POOL;
  const theirs = own.flatMap((c) => LANGUAGE_CHIPS[c]);
  // nothing but these languages picked: the English-library vibes drop out
  if (picked.length && own.length === picked.length) return [...theirs, ...ANY_LANGUAGE_CHIPS];
  return [...VIBE_CHIP_POOL, ...theirs];
}

// how many chips show on the hero at once before you have to hit "more"
const CHIP_DISPLAY_COUNT = 16;

function sampleChips(n: number, pool: string[] = VIBE_CHIP_POOL): string[] {
  const copy = [...pool];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy.slice(0, n);
}

const HOLD_MS = 350; // press shorter than this = tap, longer = hold

// the app's default button: hero chips, top-bar actions and settings entries
// all share it so every screen reads as one design system
const PILL =
  "rounded-full border border-zinc-700 bg-zinc-900/70 text-zinc-300 backdrop-blur transition hover:border-cyan-600 hover:text-cyan-300 active:scale-95";

function fmt(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * One row of the queue sheet: tap to transition to that song, drag the ⠿
 * handle to reorder (desktop), swipe left to delete (touch) - the row slides
 * to reveal a trash icon and animates out past the threshold.
 */
function QueueRow({
  index,
  title,
  thumbnail,
  isNow,
  onSelect,
  onDelete,
  onDragStart,
  onDrop,
}: {
  index: number;
  title: string;
  thumbnail: string;
  isNow: boolean;
  onSelect: () => void;
  onDelete: () => void;
  onDragStart: () => void;
  onDrop: () => void;
}) {
  const [dx, setDx] = useState(0);
  const [leaving, setLeaving] = useState(false);
  const [swiping, setSwiping] = useState(false);
  const touch = useRef<{ x: number; y: number; swiping: boolean } | null>(null);
  // live swipe distance - state can lag a fast flick (events batch in a frame)
  const dxRef = useRef(0);
  const swipedRef = useRef(false);

  return (
    <li
      className="relative overflow-hidden rounded"
      draggable
      onDragStart={onDragStart}
      onDragOver={(e) => e.preventDefault()}
      onDrop={onDrop}
    >
      {/* trash affordance sits under the row, revealed as it slides left */}
      <div className="absolute inset-0 flex items-center justify-end rounded bg-red-600/90 pr-4">
        🗑
      </div>
      <div
        className={`relative flex items-center justify-between gap-2 rounded px-3 py-1.5 ${
          isNow ? "bg-cyan-950 text-cyan-300" : "cursor-pointer bg-zinc-900 hover:bg-zinc-800"
        }`}
        onClick={() => {
          // a swipe that snapped back still ends in a click - not a pick
          if (swipedRef.current) {
            swipedRef.current = false;
            return;
          }
          if (!isNow) onSelect();
        }}
        style={{
          transform: leaving ? "translateX(-110%)" : `translateX(${dx}px)`,
          transition: swiping ? "none" : "transform 0.2s ease",
          touchAction: "pan-y",
        }}
        onTouchStart={(e) => {
          swipedRef.current = false;
          if (isNow) return; // the song playing can't be removed
          const t = e.touches[0];
          touch.current = { x: t.clientX, y: t.clientY, swiping: false };
        }}
        onTouchMove={(e) => {
          const s = touch.current;
          if (!s) return;
          const t = e.touches[0];
          const mx = t.clientX - s.x;
          const my = t.clientY - s.y;
          // only claim the gesture once it's clearly horizontal (else scroll)
          if (!s.swiping && Math.abs(mx) > 8 && Math.abs(mx) > Math.abs(my)) {
            s.swiping = true;
            setSwiping(true);
          }
          if (s.swiping) {
            dxRef.current = Math.min(0, mx);
            setDx(dxRef.current);
          }
        }}
        onTouchEnd={() => {
          const s = touch.current;
          touch.current = null;
          setSwiping(false);
          if (s?.swiping) swipedRef.current = true;
          if (s?.swiping && dxRef.current < -72) {
            setLeaving(true);
            setTimeout(onDelete, 180); // let the slide-out play first
          } else {
            dxRef.current = 0;
            setDx(0);
          }
        }}
      >
        <span className="flex min-w-0 items-center gap-2.5">
          <Cover src={thumbnail} lazy className="h-8 w-8 rounded" />
          <span className="truncate">{title}</span>
        </span>
        <span className="flex shrink-0 items-center gap-1">
          {/* swiping is touch-only - a mouse needs something to click */}
          {!isNow && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onDelete();
              }}
              aria-label={`Remove ${title} from the queue`}
              title="Remove"
              className="px-1.5 text-zinc-600 transition hover:text-red-400"
            >
              ✕
            </button>
          )}
          <span
            className="cursor-grab select-none text-zinc-600 active:cursor-grabbing"
            title="Drag to reorder"
          >
            ⠿
          </span>
        </span>
      </div>
    </li>
  );
}

export default function HomePage() {
  const mix = useAutoMix();
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState("");
  // why the last request didn't start a set; stays until the next try
  const [notice, setNotice] = useState("");
  const [grid, setGrid] = useState<Suggestion[]>([]);
  const [holding, setHolding] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // mid-set "home": logo tap brings the hero back while the dock keeps playing
  const [homeView, setHomeView] = useState(false);
  // 9-grid tile whose transition is loading (spinner overlay until the hop)
  const [pendingTile, setPendingTile] = useState<string | null>(null);
  const { minPlaySec, setMinPlaySec } = useMinPlaySec();
  const { selected: languages } = useLanguagePrefs();
  const availableLanguages = useAvailableLanguages();
  const chipPool = useMemo(
    () =>
      chipPoolFor(
        languages,
        availableLanguages.map((l) => l.code)
      ),
    [languages, availableLanguages]
  );
  // deterministic on first paint (matches SSR), reshuffled client-side after
  // mount so refreshing/tapping shuffle surfaces different situations
  const [vibeChips, setVibeChips] = useState(() =>
    VIBE_CHIP_POOL.slice(0, CHIP_DISPLAY_COUNT)
  );
  // the playlist vibes the current set came from (intent plan), so the
  // 9-grid and refills keep to them; empty = a song radio off the playing song
  const vibesRef = useRef<string[]>([]);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holdingRef = useRef(false);
  const dragFrom = useRef<number | null>(null);
  const touchStartY = useRef<number | null>(null);
  const settingsRef = useRef<HTMLDivElement>(null);
  // swipe on the player row: left = next song, right = previous (both hop
  // through a real DJ transition, never a hard cut)
  const [playerDx, setPlayerDx] = useState(0);
  const playerTouch = useRef<{ x: number; y: number; swiping: boolean } | null>(null);
  const playerDxRef = useRef(0);

  useEffect(() => {
    setVibeChips(sampleChips(CHIP_DISPLAY_COUNT, chipPool));
  }, [chipPool]);

  // settings dropdown closes when you click anywhere else
  useEffect(() => {
    if (!settingsOpen) return;
    const close = (e: PointerEvent) => {
      if (!settingsRef.current?.contains(e.target as Node)) setSettingsOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [settingsOpen]);

  // spacebar: quick tap pauses/resumes, hold+release transitions
  useEffect(() => {
    if (!mix.running) return;
    const isTyping = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
    };
    const down = (e: KeyboardEvent) => {
      if (e.code !== "Space" || e.repeat || isTyping(e)) return;
      e.preventDefault();
      holdTimer.current = setTimeout(() => {
        holdingRef.current = true;
        setHolding(true);
        getEngine().tension(true);
      }, HOLD_MS);
    };
    const up = (e: KeyboardEvent) => {
      if (e.code !== "Space" || isTyping(e)) return;
      e.preventDefault();
      if (holdTimer.current) clearTimeout(holdTimer.current);
      if (holdingRef.current) {
        holdingRef.current = false;
        setHolding(false);
        mix.hopNow("drop"); // transition resets the tension FX
      } else {
        mix.togglePause();
      }
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      if (holdTimer.current) clearTimeout(holdTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mix.running]);

  // hardware/OS media keys (headphones, keyboard, lock screen, car stereo):
  // play/pause → our pause toggle, next → NEXT's plain-skip tap, back → BACK
  // (the last song, picked up where it was left).
  const mixRef = useRef(mix);
  mixRef.current = mix;
  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
    if (!mix.running) return;
    const ms = navigator.mediaSession;
    ms.setActionHandler("play", () => mixRef.current.togglePause());
    ms.setActionHandler("pause", () => mixRef.current.togglePause());
    ms.setActionHandler("nexttrack", () => mixRef.current.hopNow());
    ms.setActionHandler("previoustrack", () => mixRef.current.goBack());
    return () => {
      ms.setActionHandler("play", null);
      ms.setActionHandler("pause", null);
      ms.setActionHandler("nexttrack", null);
      ms.setActionHandler("previoustrack", null);
    };
  }, [mix.running]);

  // keep the OS-level playback state and now-playing card in sync
  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
    navigator.mediaSession.playbackState = !mix.running
      ? "none"
      : mix.paused
        ? "paused"
        : "playing";
  }, [mix.running, mix.paused]);
  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
    if (!mix.now) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: mix.now.meta.title,
      artist: mix.now.meta.artist,
      artwork: mix.now.meta.thumbnail
        ? [{ src: mix.now.meta.thumbnail, sizes: "512x512", type: "image/jpeg" }]
        : [],
    });
  }, [mix.now]);

  // NEXT button: quick tap = skip now; press & hold = tension builds,
  // release = drop (same contract as spacebar-hold).
  function nextDown() {
    if (!mix.running) return;
    if (holdTimer.current) clearTimeout(holdTimer.current);
    holdTimer.current = setTimeout(() => {
      holdingRef.current = true;
      setHolding(true);
      getEngine().tension(true);
    }, HOLD_MS);
  }
  function nextUp(inside: boolean) {
    if (holdTimer.current) clearTimeout(holdTimer.current);
    if (holdingRef.current) {
      holdingRef.current = false;
      setHolding(false);
      if (inside) mix.hopNow("drop"); // release on the button = drop
      else getEngine().tension(false); // dragged off = cancel
    } else if (inside) {
      mix.hopNow(); // quick tap = plain skip
    }
  }

  const gridFor = useRef("");
  async function refreshGrid(current: Track) {
    gridFor.current = current.id;
    try {
      const res = await fetch("/api/ai/suggest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          current: `id:${current.id}`,
          languages: getSelectedLanguages(),
          songSource: getSongSource(),
          vibes: vibesRef.current,
          ...listenerHistory(),
          // through the ref: this also runs from onHop, whose closure is from
          // the render that started the set
          exclude: mixRef.current.queue.slice(-150).map((t) => t.id),
        }),
      });
      if (!res.ok) return;
      const { suggestions } = (await res.json()) as {
        suggestions: { query: string; tag: Suggestion["tag"]; track?: Track }[];
      };
      const found = await resolvePicks(suggestions);
      // a newer song's grid was asked for meanwhile - let that one win
      if (gridFor.current !== current.id) return;
      // enforce the 5 safe / 3 shift / 1 wild spread even if the model drifts,
      // backfilling from whatever is left when a bucket comes up short
      const ok = found.map((f): Suggestion => ({ track: f.track, tag: f.pick.tag }));
      const bucket = (tag: Suggestion["tag"], n: number) =>
        ok.filter((s) => s.tag === tag).slice(0, n);
      const picked = [...bucket("safe", 5), ...bucket("shift", 3), ...bucket("wild", 1)];
      const rest = ok.filter((s) => !picked.includes(s));
      const tiles = [...picked, ...rest].slice(0, 9);
      setGrid(tiles);
      // warm the first few tiles so taps are near-instant (stagger extractions).
      // This reruns on every hop, so phones warm just one: each warm tile is a
      // full decoded song held in memory (see decodedCacheSize)
      const warm = navigator.maxTouchPoints > 0 ? 1 : 3;
      tiles.slice(0, warm).forEach((s, i) => {
        setTimeout(() => loadTrack(s.track.id).catch(() => {}), i * 4000);
      });
    } catch {
      /* suggestions are best-effort */
    }
  }

  // one vibe at a time: a second tap while the first loads would start two sets
  const building = useRef(false);
  async function buildVibe(text: string) {
    if (!text.trim() || building.current) return;
    building.current = true;
    setPrompt(text);
    setNotice("");
    setBusy("reading the vibe…");
    try {
      const res = await fetch("/api/ai/intent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt: text,
          // a Hindi vibe means Hindi songs, even with "All" languages on
          languages: chipLanguage(text) ? [chipLanguage(text)] : getSelectedLanguages(),
          songSource: getSongSource(),
          ...listenerHistory(),
          exclude: mix.running ? mix.queue.slice(-150).map((t) => t.id) : [],
        }),
      });
      leaveIfSignedOut(res);
      if (!res.ok) throw new Error("couldn't reach the library - try again in a moment");
      const plan = (await res.json()) as { queries: string[]; tracks?: Track[]; vibes?: string[] };
      setBusy("finding the songs…");
      const tracks = await planTracks(plan);
      if (!tracks.length) throw new Error("no songs found - try another vibe");
      setBusy("");
      setHomeView(false);
      vibesRef.current = plan.vibes ?? [];
      if (mix.running) {
        mix.setOptions({ vibes: vibesRef.current });
        mix.setQueue((q) => [...q, ...tracks]);
        await mix.transitionTo(tracks[0]);
      } else {
        await startSet(tracks, vibesRef.current);
      }
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "something went wrong - try again");
    } finally {
      setBusy("");
      building.current = false;
    }
  }

  async function startSet(tracks: Track[], vibes: string[] = []) {
    vibesRef.current = vibes;
    mix.setQueue(tracks);
    await mix.start({
      clipLen: "ai",
      useAi: true,
      quantize: true,
      endless: true,
      vibes,
      minPlaySec,
      onHop: ({ track }) => track && refreshGrid(track),
    });
    mix.prefetch();
    refreshGrid(tracks[0]);
  }

  // a song clicked in the library lands here: start a set on it. Deferred a
  // tick so a dev double-mount cancels the first attempt instead of starting twice
  useEffect(() => {
    const id = setTimeout(() => {
      const track = takePendingPlay();
      if (track) startSet([track]).catch(() => setNotice("couldn't start that song - try again"));
    }, 0);
    return () => clearTimeout(id);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function tapTile(s: Suggestion) {
    if (pendingTile) return; // one transition at a time
    setPendingTile(s.track.id);
    try {
      await mix.playNow(s.track); // onHop redraws the grid
    } finally {
      setPendingTile(null);
    }
  }

  // endless: past the last row comes the refill, not the first song again
  const upNext = mix.queue[mix.nowIdx + 1];
  const duration = mix.now?.analysis.duration ?? 0;

  // the hero already carries the big center logo - the corner one only shows
  // on the deck, where tapping it goes "home" (dock keeps playing below)
  const showHero = !mix.running || homeView;

  // top bar shared by both layouts: square logo left + song search (deck
  // only), settings icon right. Results/settings drop over the content.
  const cornerNav = (
    <div className="fixed inset-x-4 top-4 z-30 flex items-start justify-between gap-2">
      {showHero ? (
        <span />
      ) : (
        <button
          onClick={() => {
            setHomeView(true);
            setQueueOpen(false);
          }}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-zinc-700 bg-zinc-900/70 backdrop-blur transition hover:border-cyan-600 active:scale-95"
          title="Home"
        >
          <span className="text-2xl leading-none text-cyan-400 [text-shadow:0_0_12px_rgba(34,211,238,0.8)]">
            ∞
          </span>
        </button>
      )}
      {!showHero && (
        <div className="mx-auto w-full min-w-0 max-w-xl flex-1">
          <SearchPicker
            variant="bar"
            placeholder="Add a song to the playlist…"
            onPick={(t) => mix.addNext(t)}
          />
        </div>
      )}
      <div className="relative shrink-0" ref={settingsRef}>
          <button
            onClick={() => setSettingsOpen((o) => !o)}
            className={`${PILL} flex h-10 w-10 items-center justify-center text-base`}
            title="Settings"
          >
            ⚙
          </button>
          {settingsOpen && (
            <div className="fixed inset-x-3 top-16 z-40 max-h-[70vh] space-y-4 overflow-y-auto rounded-xl border border-zinc-800 bg-zinc-950/95 p-4 text-sm text-zinc-300 shadow-xl backdrop-blur animate-[drop-in_150ms_ease] sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2 sm:max-h-none sm:w-80">
              <p className="text-xs text-zinc-500">
                space: tap = pause · hold = drop
              </p>

              <div className="space-y-2 border-t border-zinc-800 pt-3">
                <p
                  className="text-xs font-semibold uppercase tracking-wide text-zinc-500"
                  title="A song must play at least this long before the DJ may hop off it"
                >
                  ⏱ Min play time · {minPlaySec}s
                </p>
                <input
                  type="range"
                  min={MIN_PLAY_RANGE.min}
                  max={MIN_PLAY_RANGE.max}
                  step={MIN_PLAY_RANGE.step}
                  value={minPlaySec}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    setMinPlaySec(v);
                    mix.setOptions({ minPlaySec: v }); // applies live mid-set
                  }}
                  className="w-full accent-cyan-500"
                />
                <p className="text-[11px] text-zinc-600">
                  every song plays at least {minPlaySec}s before the DJ hops
                </p>
              </div>

              <div className="space-y-2 border-t border-zinc-800 pt-3 empty:hidden">
                {/* mid-set, the 9-grid redraws in the new language right away */}
                <LanguagePicker
                  label="Song language"
                  onChange={() => mix.now && refreshGrid(mix.now.meta)}
                />
              </div>

              <div className="space-y-2 border-t border-zinc-800 pt-3 empty:hidden">
                <SongSourcePicker
                  label="Song library"
                  onChange={() => mix.now && refreshGrid(mix.now.meta)}
                />
              </div>

              <div className="border-t border-zinc-800 pt-3">
                <Link
                  href="/lab"
                  onClick={() => setSettingsOpen(false)}
                  className="flex items-center justify-between rounded-lg border border-zinc-800 px-3 py-2 transition hover:border-cyan-600 hover:text-cyan-300"
                >
                  <span>⚗ Features</span>
                  <span aria-hidden className="text-zinc-600">
                    →
                  </span>
                </Link>
                <p className="mt-1.5 text-[11px] text-zinc-600">
                  experiments: FX pad, mashups, music videos & more
                </p>
                <Link
                  href="/library"
                  onClick={() => setSettingsOpen(false)}
                  className="mt-3 flex items-center justify-between rounded-lg border border-zinc-800 px-3 py-2 transition hover:border-cyan-600 hover:text-cyan-300"
                >
                  <span>♫ Library</span>
                  <span aria-hidden className="text-zinc-600">
                    →
                  </span>
                </Link>
                <p className="mt-1.5 text-[11px] text-zinc-600">
                  browse the crate by genre, tempo and key · track credits
                </p>
                <Link
                  href="/stats"
                  onClick={() => setSettingsOpen(false)}
                  className="mt-3 flex items-center justify-between rounded-lg border border-zinc-800 px-3 py-2 transition hover:border-cyan-600 hover:text-cyan-300"
                >
                  <span>▤ Vibe health</span>
                  <span aria-hidden className="text-zinc-600">
                    →
                  </span>
                </Link>
                <p className="mt-1.5 text-[11px] text-zinc-600">
                  songs, playlists, listeners and skips for every vibe
                </p>
              </div>
            </div>
          )}
      </div>
    </div>
  );

  // hero: prompt-first home. Shown when idle AND when the logo is tapped
  // mid-set (the dock keeps playing underneath in that case).
  const hero = (
    <div className="flex min-h-[70vh] flex-col items-center justify-center gap-6 text-center">
          <div>
            <p className="text-6xl leading-none text-cyan-400 [text-shadow:0_0_28px_rgba(34,211,238,0.9)]">
              ∞
            </p>
            <h1 className="mt-2 text-4xl font-bold">
              Ever<span className="text-cyan-400">play</span>
            </h1>
            <p className="mt-2 max-w-md text-sm text-zinc-400">
              Tell it a vibe. It plays only the famous parts, transitions like
              a DJ, and never stops.{" "}
              <span className="hidden pointer-fine:inline">Tap space to pause, hold it to drop.</span>
            </p>
          </div>
          <div className="flex w-full max-w-xl gap-2">
            <input
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && buildVibe(prompt)}
              placeholder="What are we in the mood for?"
              className="flex-1 rounded-full border border-zinc-700 bg-zinc-900 px-5 py-3 outline-none focus:border-cyan-500"
            />
            <button
              onClick={() => buildVibe(prompt)}
              disabled={!!busy}
              className="rounded-full bg-cyan-600 px-6 py-3 font-semibold shadow-[0_0_20px_rgba(34,211,238,0.35)] transition hover:bg-cyan-500 disabled:opacity-50 disabled:shadow-none"
            >
              {busy ? "…" : "Mix it"}
            </button>
          </div>
          <LanguagePicker label="Songs in" className="justify-center" />
          <div className="flex max-w-2xl flex-col items-center gap-3">
            <div className="flex flex-wrap justify-center gap-2">
              {vibeChips.map((c) => (
                <button
                  key={c}
                  onClick={() => buildVibe(c)}
                  disabled={!!busy}
                  className={`${PILL} px-4 py-1.5 text-sm disabled:opacity-50`}
                >
                  {c}
                </button>
              ))}
            </div>
            {/* deliberately NOT styled like the chips above - it's a utility
                action (reshuffle the whole set), not a vibe you can pick */}
            <button
              onClick={() => setVibeChips(sampleChips(CHIP_DISPLAY_COUNT, chipPool))}
              title="Swap in a different set of suggestions"
              className="flex items-center gap-1.5 rounded-full border border-white/40 px-3.5 py-1.5 text-xs text-white transition hover:border-white active:scale-95"
            >
              <ShuffleIcon size={14} /> Shuffle suggestions
            </button>
          </div>
          {busy ? (
            <p className="animate-pulse text-sm text-amber-400">{busy}</p>
          ) : (
            (notice || mix.status) && (
              <p role="status" className="text-sm text-amber-400">{notice || mix.status}</p>
            )
          )}
    </div>
  );

  if (!mix.running) {
    return (
      <main className="mx-auto w-full max-w-3xl px-6 pb-6 pt-16">
        {cornerNav}
        {hero}
      </main>
    );
  }

  // live deck: the whole viewport is pinned (no page scroll) - the top area
  // shrinks to fit above the dock via flexbox, and the 9-grid fills whatever
  // space is left via a real grid-template (pure CSS, reflows on any resize).
  return (
    <main className="fixed inset-0 flex flex-col overflow-hidden">
      {/* the hero brings its own heading */}
      {!homeView && <h1 className="sr-only">Everplay player</h1>}
      <TransitionRating hop={mix.lastHop} onRate={mix.rateHop} />
      {cornerNav}

      {homeView ? (
        // logo tap mid-set: back to the hero, the dock keeps playing below
        <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-16">{hero}</div>
      ) : (
      <div className="mx-auto flex w-full max-w-3xl min-h-0 flex-1 flex-col gap-3 overflow-hidden px-4 pb-3 pt-16 sm:px-6">
        {(busy || mix.status) && (
          <p className="animate-pulse text-sm text-amber-400">{busy || mix.status}</p>
        )}

        {/* 9-grid next songs (5 safe / 3 shift / 1 wild) - vibe prompting
            lives on the hero (tap the logo); the top bar covers song search */}
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center pt-2 [container-type:size]">
          {grid.length > 0 ? (
            // covers are square, so the grid is the biggest square that fits
            // between the top bar and the dock (cqw/cqh = that free space)
            <div
              className="grid aspect-square w-full max-w-lg grid-cols-3 grid-rows-3 gap-1.5"
              style={{ width: "min(100cqw, 32rem, 100cqh)" }}
            >
              {grid.map((s, i) => (
                <button
                  key={`${s.track.id}-${i}`}
                  onClick={() => tapTile(s)}
                  className={`group relative h-full w-full min-h-0 min-w-0 overflow-hidden rounded-xl bg-zinc-900 transition ${
                    pendingTile && pendingTile !== s.track.id
                      ? "opacity-40"
                      : "active:scale-[0.97]"
                  }`}
                >
                  <Cover
                    src={s.track.thumbnail}
                    className="absolute inset-0 h-full w-full transition group-hover:scale-105"
                  />
                  <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black via-black/70 to-transparent px-2 pb-1.5 pt-8 text-xs font-bold leading-tight text-white line-clamp-2">
                    {s.track.title}
                  </span>
                  {/* the hop takes a moment - show it's coming right away */}
                  {pendingTile === s.track.id && (
                    <span className="absolute inset-0 z-10 flex items-center justify-center bg-black/60">
                      <span className="h-8 w-8 animate-spin rounded-full border-2 border-cyan-400 border-t-transparent" />
                    </span>
                  )}
                </button>
              ))}
            </div>
          ) : (
            <p className="text-sm text-zinc-400">
              suggestions load after the first song…
            </p>
          )}
        </div>
      </div>
      )}

      {/* bottom dock: seek row + player, queue bar at the very bottom */}
      <div className="shrink-0 border-t border-zinc-800 bg-zinc-950/95 pb-[env(safe-area-inset-bottom)] backdrop-blur">
        <div className="mx-auto max-w-3xl px-4">
          {/* seek row: the replay heatmap IS the transport - click or drag
              to scrub (vinyl-scratch transition in the engine) */}
          <div className="space-y-1 pt-2">
            {mix.now && (
              <HeatmapBar
                meta={mix.now.meta}
                position={mix.position}
                onSeek={(sec) => mix.seekTo(sec)}
              />
            )}
            <div className="flex justify-between text-xs tabular-nums text-zinc-400">
              <span>{fmt(mix.position)}</span>
              {mix.interestUntil > mix.position && (
                <span className="text-emerald-400">
                  claimed to {fmt(mix.interestUntil)}
                </span>
              )}
              <span>{fmt(duration)}</span>
            </div>
          </div>

          {/* player row - swipe left/right to hop to the next/previous song */}
          <div
            className="flex items-center gap-3 py-2.5"
            style={{
              touchAction: "pan-y",
              transform: `translateX(${playerDx}px)`,
              transition: playerTouch.current?.swiping ? "none" : "transform 0.2s ease",
            }}
            onTouchStart={(e) => {
              const t = e.touches[0];
              playerTouch.current = { x: t.clientX, y: t.clientY, swiping: false };
            }}
            onTouchMove={(e) => {
              const s = playerTouch.current;
              if (!s) return;
              const t = e.touches[0];
              const mx = t.clientX - s.x;
              const my = t.clientY - s.y;
              // only claim the gesture once it's clearly horizontal
              if (!s.swiping && Math.abs(mx) > 12 && Math.abs(mx) > Math.abs(my)) {
                s.swiping = true;
              }
              if (s.swiping) {
                playerDxRef.current = mx;
                setPlayerDx(mx);
              }
            }}
            onTouchEnd={() => {
              const s = playerTouch.current;
              playerTouch.current = null;
              const dx = playerDxRef.current;
              playerDxRef.current = 0;
              setPlayerDx(0);
              if (!s?.swiping) return;
              if (dx < -64) {
                mix.hopNow(); // swipe left = next song (transition)
              } else if (dx > 64) {
                mix.goBack(); // swipe right = previous song, where it was left
              }
            }}
          >
            {/* now-playing info: on the home view, tapping it reopens the deck */}
            <button
              onClick={() => setHomeView(false)}
              disabled={!homeView}
              title={homeView ? "Back to the deck" : undefined}
              className="flex min-w-0 flex-1 items-center gap-3 text-left disabled:cursor-default"
            >
              {mix.now && (
                <Cover src={mix.now.meta.thumbnail} className="h-11 w-11 rounded-lg" />
              )}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold">
                  {mix.now?.meta.title ?? "…"}
                </span>
                <span className="block truncate text-xs text-zinc-400">
                  {mix.now?.meta.artist}
                </span>
              </span>
            </button>
            <div className="flex shrink-0 items-center gap-2">
              {/* VOLUME: click = mute · hover = slider */}
              <VolumeControl />
              {/* BACK: the last song again, from where it was left */}
              <button
                onClick={() => mix.goBack()}
                disabled={!mix.canGoBack}
                className="flex h-11 w-11 items-center justify-center rounded-full border border-white/70 text-white transition hover:border-white active:scale-95 disabled:border-white/20 disabled:text-white/30 disabled:active:scale-100"
                title="Back to the last song, where you left it"
              >
                <SkipBackIcon />
              </button>
              {/* PAUSE: freezes the mix in place; tap again to resume */}
              <button
                onClick={() => mix.togglePause()}
                className="flex h-11 w-11 items-center justify-center rounded-full border border-white/70 text-white transition hover:border-white active:scale-95"
                title={mix.paused ? "Resume" : "Pause"}
              >
                {mix.paused ? <PlayIcon /> : <PauseIcon />}
              </button>
              {/* NEXT: tap = skip · hold = tension builds · release = drop */}
              <span className="relative">
                {holding && (
                  <span className="absolute -top-6 left-1/2 -translate-x-1/2 whitespace-nowrap text-[10px] text-cyan-400">
                    release to drop
                  </span>
                )}
                <button
                  style={{ touchAction: "none" }}
                  onPointerDown={nextDown}
                  onPointerUp={() => nextUp(true)}
                  onPointerLeave={() => nextUp(false)}
                  className={`flex h-11 min-w-11 select-none items-center justify-center rounded-full border px-4 text-sm font-bold transition ${
                    holding
                      ? "animate-pulse border-cyan-400 text-cyan-300 shadow-[0_0_28px_rgba(34,211,238,0.7)]"
                      : "border-white/70 text-white hover:border-white"
                  }`}
                  title="Tap to skip - or hold to build tension and release to drop"
                >
                  {holding ? "RELEASE" : <SkipForwardIcon />}
                </button>
              </span>
            </div>
          </div>

          {/* queue sheet opens ABOVE its bar (which sits at the very bottom) */}
          {queueOpen && (
            <div className="max-h-56 space-y-2 overflow-y-auto border-t border-zinc-900 py-3 animate-[rise-in_200ms_ease]">
              <ul className="space-y-1 text-sm">
                {mix.queue.map((t, i) => (
                  <QueueRow
                    key={`${t.id}-${i}`}
                    index={i}
                    title={t.title}
                    thumbnail={t.thumbnail}
                    isNow={i === mix.nowIdx}
                    onSelect={() => mix.transitionTo(t)}
                    onDragStart={() => (dragFrom.current = i)}
                    onDrop={() => {
                      if (dragFrom.current !== null)
                        mix.moveInQueue(dragFrom.current, i);
                      dragFrom.current = null;
                    }}
                    onDelete={() => mix.removeAt(i)}
                  />
                ))}
              </ul>
            </div>
          )}

          {/* queue bar - bottom line of the app; click or swipe up to open */}
          <button
            className="flex w-full items-center justify-center border-t border-zinc-900 py-2.5 text-xs text-zinc-400"
            style={{ touchAction: "pan-x" }}
            onClick={() => setQueueOpen((o) => !o)}
            onTouchStart={(e) => (touchStartY.current = e.touches[0]?.clientY ?? null)}
            onTouchEnd={(e) => {
              const y0 = touchStartY.current;
              touchStartY.current = null;
              const y1 = e.changedTouches[0]?.clientY;
              if (y0 !== null && y1 !== undefined && y0 - y1 > 40) setQueueOpen(true);
            }}
          >
            <span className="flex max-w-full items-center gap-2 px-6">
              {upNext && <Cover src={upNext.thumbnail} className="h-5 w-5 rounded-sm" />}
              <span className="truncate">queue: {upNext?.title ?? "…"}</span>
            </span>
          </button>
        </div>
      </div>
    </main>
  );
}
