"use client";

import { useEffect, useRef, useState } from "react";
import type { Track, TransitionPlan } from "@/lib/types";
import {
  getEngine,
  heuristicPlan,
  loadTrack,
  planTransition,
  type LoadedTrack,
} from "@/lib/client/dj";
import { SearchPicker } from "@/components/SearchPicker";
import { HeatmapBar } from "@/components/HeatmapBar";
import { Cover } from "@/components/Cover";

type Slot = {
  track: Track | null;
  loaded: LoadedTrack | null;
  status: string;
};

const emptySlot: Slot = { track: null, loaded: null, status: "" };

export default function MixPage() {
  const [a, setA] = useState<Slot>(emptySlot);
  const [b, setB] = useState<Slot>(emptySlot);
  const [playing, setPlaying] = useState<"none" | "A" | "transitioning" | "B">(
    "none"
  );
  const [position, setPosition] = useState(0);
  const [plan, setPlan] = useState<TransitionPlan | null>(null);
  const [planReady, setPlanReady] = useState(false);
  const prePlan = useRef<Promise<TransitionPlan> | null>(null);
  const raf = useRef(0);

  useEffect(() => {
    const tick = () => {
      setPosition(getEngine().position());
      raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf.current);
  }, []);

  function pick(which: "A" | "B", t: Track) {
    const set = which === "A" ? setA : setB;
    prePlan.current = null; // new pairing invalidates any prepared plan
    setPlanReady(false);
    set({ track: t, loaded: null, status: "queued…" });
    loadTrack(t.id, (s) => set((p) => ({ ...p, status: s })))
      .then((loaded) => set((p) => ({ ...p, loaded, status: "" })))
      .catch((e) => set((p) => ({ ...p, status: `failed: ${e.message}` })));
  }

  async function playA() {
    if (!a.loaded) return;
    await getEngine().resume();
    const start = Math.max(0, (a.loaded.meta.famousStart ?? 30) - 15);
    getEngine().startTrack(a.loaded.buffer, start);
    setPlaying("A");
    preparePlan();
  }

  /** Plan the transition in the background so the button is instant. */
  function preparePlan() {
    if (!a.loaded || !b.loaded || prePlan.current) return;
    setPlanReady(false);
    prePlan.current = planTransition(a.loaded, b.loaded, getEngine().position())
      .catch(() => heuristicPlan(b.loaded!, getEngine().position()))
      .then((p) => {
        setPlanReady(true);
        return p;
      });
  }

  // if B finishes loading while A is already playing, start planning then
  useEffect(() => {
    if (playing === "A" && a.loaded && b.loaded) preparePlan();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, a.loaded, b.loaded]);

  async function doTransition() {
    if (!a.loaded || !b.loaded || playing !== "A") return;
    const pos = getEngine().position();
    // pre-planned: executes immediately. Not yet planned: heuristic, still instant.
    const p: TransitionPlan = prePlan.current
      ? { ...(await prePlan.current) }
      : heuristicPlan(b.loaded, pos);
    // the AI planned against an older playhead; never transition into the past
    p.outPoint = Math.max(p.outPoint, pos);
    setPlan(p);
    setPlaying("transitioning");
    getEngine().onTransitionEnd = () => setPlaying("B");
    getEngine().transition(b.loaded.buffer, p, {
      from: a.loaded.analysis,
      to: b.loaded.analysis,
    });
  }

  return (
    <main className="mx-auto w-full max-w-3xl p-6 space-y-6">
      <header>
        <h1 className="text-2xl font-bold">2-Song Mix</h1>
        <p className="text-sm text-zinc-400">
          Pick two songs. Play A, then hit <b>AI Transition</b> - Claude reads
          both tracks&apos; BPM, energy and famous-part data and renders the blend
          live in your browser.
        </p>
      </header>

      <div className="grid gap-6 sm:grid-cols-2">
        {([
          ["A", a, pick.bind(null, "A")],
          ["B", b, pick.bind(null, "B")],
        ] as const).map(([label, slot, onPick]) => (
          <section
            key={label}
            className="rounded-xl border border-zinc-800 p-4 space-y-3"
          >
            <h2 className="font-semibold text-cyan-400">Deck {label}</h2>
            <SearchPicker onPick={onPick} />
            {slot.track && (
              <div className="text-sm">
                <div className="flex items-center gap-3">
                  <Cover src={slot.track.thumbnail} className="h-16 w-16 rounded-lg" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{slot.track.title}</p>
                    <p className="truncate text-zinc-400">{slot.track.artist}</p>
                  </div>
                </div>
                {slot.status && (
                  <p className="mt-1 animate-pulse text-xs text-amber-400">
                    {slot.status}
                  </p>
                )}
                {slot.loaded && (
                  <div className="mt-2 space-y-1">
                    <HeatmapBar
                      meta={slot.loaded.meta}
                      position={
                        (label === "A" && (playing === "A" || playing === "transitioning")) ||
                        (label === "B" && playing === "B")
                          ? position
                          : undefined
                      }
                    />
                    <p className="text-xs text-zinc-500">
                      {slot.loaded.analysis.bpm} BPM
                      {slot.loaded.analysis.camelot && (
                        <span className="ml-1 text-violet-400">
                          · {slot.loaded.analysis.camelot}
                        </span>
                      )}{" "}
                      · famous part @ {slot.loaded.meta.famousStart ?? "?"}s
                    </p>
                  </div>
                )}
              </div>
            )}
          </section>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button
          onClick={playA}
          disabled={!a.loaded}
          className="rounded-lg bg-zinc-100 px-5 py-2.5 font-semibold text-zinc-900 disabled:opacity-40"
        >
          ▶ Play A
        </button>
        <button
          onClick={doTransition}
          disabled={!b.loaded || playing !== "A"}
          className="rounded-lg bg-cyan-600 px-5 py-2.5 font-semibold hover:bg-cyan-500 disabled:opacity-40"
        >
          ⚡ AI Transition → B
          {playing === "A" && (planReady ? " (ready)" : " (planning…)")}
        </button>
        <button
          onClick={() => {
            getEngine().stop();
            setPlaying("none");
          }}
          className="rounded-lg border border-zinc-700 px-4 py-2.5 text-sm"
        >
          Stop
        </button>
        <span className="text-sm text-zinc-400">
          {playing !== "none" && `${playing} · ${position.toFixed(0)}s`}
        </span>
      </div>

      {plan && (
        <div className="rounded-xl border border-cyan-900/50 bg-cyan-950/20 p-4 text-sm">
          <p className="font-semibold text-cyan-300">
            {plan.style} · {plan.duration}s
            {plan.beatMatch ? " · beat-matched" : ""}
          </p>
          <p className="text-zinc-300">{plan.reasoning}</p>
          <p className="mt-1 text-xs text-zinc-500">
            out @ {plan.outPoint.toFixed(1)}s → in @ {plan.inPoint.toFixed(1)}s
          </p>
        </div>
      )}
    </main>
  );
}
