"use client";

import { getEngine } from "@/lib/client/dj";

/**
 * Say something over the music. The studio voice (/api/tts) when it is set up,
 * otherwise the browser's own - either way the music ducks under it.
 */
let playing: HTMLAudioElement | null = null;
/** The studio voice answered "not available": don't ask again this visit. */
let studioOff = false;

async function studioVoice(text: string): Promise<boolean> {
  if (studioOff) return false;
  const res = await fetch("/api/tts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text }),
  });
  if (res.status !== 200) {
    studioOff = true;
    return false;
  }
  const url = URL.createObjectURL(await res.blob());
  playing?.pause();
  const audio = new Audio(url);
  playing = audio;
  audio.onloadedmetadata = () => getEngine().duck(0.2, audio.duration + 0.3);
  audio.onended = () => URL.revokeObjectURL(url);
  await audio.play();
  return true;
}

function browserVoice(text: string): boolean {
  if (typeof speechSynthesis === "undefined") return false;
  const u = new SpeechSynthesisUtterance(text);
  u.rate = 1.05;
  // about 2.6 words a second; onend brings the music back sooner if it is quicker
  u.onstart = () => getEngine().duck(0.2, text.split(/\s+/).length / 2.6 + 1);
  u.onend = () => getEngine().duck(1, 0);
  speechSynthesis.cancel();
  speechSynthesis.speak(u);
  return true;
}

/** Resolves once the voice has started; false when there is none to use. */
export async function speak(text: string): Promise<boolean> {
  try {
    if (await studioVoice(text)) return true;
  } catch {
    /* offline or blocked - the browser can still talk */
  }
  try {
    return browserVoice(text);
  } catch {
    return false;
  }
}

/** Stop talking (the page is closing). */
export function hush() {
  playing?.pause();
  playing = null;
  if (typeof speechSynthesis !== "undefined") speechSynthesis.cancel();
}
