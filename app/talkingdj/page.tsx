"use client";

import { useEffect, useRef, useState } from "react";
import { planTracks } from "@/lib/client/dj";
import { hush, speak } from "@/lib/client/speak";
import { useAutoMix } from "@/lib/client/useAutoMix";
import { getSelectedLanguageLabels } from "@/lib/client/langPrefs";
import { getSongSource } from "@/lib/client/sourcePrefs";
import { listenerHistory } from "@/lib/client/history";
import { SearchPicker } from "@/components/SearchPicker";
import { HeatmapBar } from "@/components/HeatmapBar";
import { Cover } from "@/components/Cover";
import { TransitionRating } from "@/components/TransitionRating";

type SR = {
  new (): {
    lang: string;
    interimResults: boolean;
    onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
    onend: () => void;
    start(): void;
  };
};

/** How long after a song lands the DJ may talk: late enough that the page knows which song it is. */
const BANTER_DELAY_MS = 1500;

export default function TalkingDjPage() {
  const mix = useAutoMix();
  const [transcript, setTranscript] = useState<{ who: "you" | "dj"; text: string }[]>([]);
  const [busy, setBusy] = useState("");
  const [listening, setListening] = useState(false);
  const speaking = useRef(false);
  const live = useRef(false);
  // djSpeak is also called from onHop, whose closure is from the render that
  // started the set - read the set through this, not through `mix`
  const mixRef = useRef(mix);
  useEffect(() => {
    mixRef.current = mix;
  });
  useEffect(
    () => () => {
      live.current = false;
      hush();
    },
    []
  );

  async function djSpeak(userSaid?: string) {
    // a listener's request must not be lost because the DJ is mid-sentence
    if (speaking.current && !userSaid) return;
    speaking.current = true;
    const set = mixRef.current;
    setBusy("DJ is thinking…");
    try {
      const res = await fetch("/api/ai/dj", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          now: set.now?.meta.title ?? null,
          next: set.queue[set.nowIdx + 1]?.title ?? null,
          userSaid,
        }),
      });
      if (!res.ok) throw new Error("the DJ didn't catch that - try again");
      const { speech, action } = await res.json();
      setTranscript((t) => [...t, { who: "dj", text: speech }]);

      setBusy("DJ grabbing the mic…");
      await speak(speech); // no voice available: the words are on screen anyway

      if (action?.type === "vibe_change" && action.prompt) {
        setBusy(`changing vibe → ${action.prompt}`);
        const intentRes = await fetch("/api/ai/intent", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            prompt: action.prompt,
            languages: getSelectedLanguageLabels(),
            songSource: getSongSource(),
            ...listenerHistory(),
          }),
        });
        if (intentRes.ok) {
          const plan = await intentRes.json();
          const tracks = await planTracks(plan);
          if (tracks.length) {
            set.setOptions({ vibes: plan.vibes });
            set.setQueue(tracks);
            if (live.current) await set.transitionTo(tracks[0]);
          }
        }
      }
      setBusy("");
    } catch (e) {
      setBusy(e instanceof Error ? e.message : "failed");
    } finally {
      speaking.current = false;
    }
  }

  function listen() {
    const w = window as unknown as { SpeechRecognition?: SR; webkitSpeechRecognition?: SR };
    const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!Ctor) return setBusy("Speech recognition not supported here");
    const rec = new Ctor();
    rec.lang = "en-IN";
    rec.interimResults = false;
    rec.onresult = (e) => {
      const text = e.results[0][0].transcript;
      setTranscript((t) => [...t, { who: "you", text }]);
      djSpeak(text);
    };
    rec.onend = () => setListening(false);
    hush(); // or the mic hears the DJ
    setListening(true);
    rec.start();
  }

  return (
    <main className="mx-auto w-full max-w-3xl p-6 space-y-6">
      <TransitionRating hop={mix.lastHop} onRate={mix.rateHop} />
      <header>
        <h1 className="text-2xl font-bold">Talking DJ</h1>
        <p className="text-sm text-zinc-400">
          MC Fable spins your queue, talks between songs (music ducks under the
          voice), and listens when you talk back - ask for a vibe change
          mid-set.
        </p>
      </header>

      <SearchPicker
        placeholder="Queue songs for the DJ…"
        onPick={(t) => mix.addNext(t)}
      />

      <div className="flex flex-wrap items-center gap-3">
        {!mix.running ? (
          <button
            onClick={async () => {
              live.current = true;
              await mix.start({
                clipLen: "ai",
                useAi: true,
                quantize: true,
                endless: true,
                onHop: () => {
                  // banter roughly every other song so it stays special
                  if (Math.random() < 0.6)
                    setTimeout(() => live.current && djSpeak(), BANTER_DELAY_MS);
                },
              });
              setTimeout(() => live.current && djSpeak(), BANTER_DELAY_MS);
            }}
            disabled={mix.queue.length < 2}
            className="rounded-lg bg-zinc-100 px-5 py-2 font-semibold text-zinc-900 disabled:opacity-40"
          >
            ▶ Go live ({mix.queue.length} queued)
          </button>
        ) : (
          <>
            <button
              onClick={() => djSpeak()}
              className="rounded-lg bg-cyan-600 px-4 py-2 text-sm font-medium"
            >
              🎤 DJ, say something
            </button>
            <button
              onClick={listen}
              className={`rounded-lg border px-4 py-2 text-sm ${
                listening ? "animate-pulse border-red-500 text-red-400" : "border-zinc-700"
              }`}
            >
              🎙 Talk to the DJ
            </button>
            <button
              onClick={() => {
                live.current = false;
                hush();
                mix.stop();
              }}
              className="rounded-lg border border-zinc-700 px-4 py-2 text-sm"
            >
              Stop
            </button>
          </>
        )}
      </div>

      {(busy || mix.status) && (
        <p className="animate-pulse text-sm text-amber-400">{busy || mix.status}</p>
      )}

      {mix.now && (
        <div className="rounded-xl border border-zinc-800 p-4 space-y-2">
          <div className="flex items-center gap-3">
            <Cover src={mix.now.meta.thumbnail} className="h-12 w-12 rounded-lg" />
            <div className="min-w-0">
              <p className="truncate font-semibold">{mix.now.meta.title}</p>
              <p className="truncate text-xs text-zinc-400">{mix.now.meta.artist}</p>
            </div>
          </div>
          <HeatmapBar meta={mix.now.meta} position={mix.position} />
        </div>
      )}

      {transcript.length > 0 && (
        <div className="space-y-2 text-sm">
          {transcript.slice(-8).map((m, i) => (
            <p key={i} className={m.who === "dj" ? "text-cyan-300" : "text-zinc-300"}>
              <b>{m.who === "dj" ? "MC Fable" : "You"}:</b> {m.text}
            </p>
          ))}
        </div>
      )}
    </main>
  );
}
