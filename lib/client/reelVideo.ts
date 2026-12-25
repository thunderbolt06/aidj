"use client";

import { getEngine } from "@/lib/client/dj";

/**
 * Record a vertical 1080x1920 video of a rendered mix, in the browser: each
 * song's cover over a blurred copy of itself. Runs in real time (a 50 s reel
 * takes 50 s) and silently - the mix goes into the recording, not the speakers.
 */
const W = 1080;
const H = 1920;
const COVER = 900;

const FORMATS = [
  ["video/mp4;codecs=avc1.640028,mp4a.40.2", "mp4"],
  ["video/mp4", "mp4"],
  ["video/webm;codecs=vp9,opus", "webm"],
  ["video/webm", "webm"],
] as const;

export interface ReelClip {
  /** Library track id - its cover is drawn. */
  id: string;
  /** Seconds this cover stays up; the last one runs to the end. */
  duration: number;
}

async function loadCover(id: string): Promise<ImageBitmap | null> {
  try {
    // through our own origin: a cover from the media host would taint the
    // canvas, and a tainted canvas can't be recorded
    const res = await fetch(`/api/cover/${id}?raw=1`);
    return res.ok ? await createImageBitmap(await res.blob()) : null;
  } catch {
    return null;
  }
}

/** One finished frame per song, so recording only copies pixels. */
function paint(cover: ImageBitmap | null, caption?: string): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const g = c.getContext("2d")!;
  g.fillStyle = "#09090b";
  g.fillRect(0, 0, W, H);
  if (cover) {
    // scaling a thumbnail back up is a blur every browser has
    const tiny = document.createElement("canvas");
    tiny.width = 27;
    tiny.height = 48;
    const s = Math.max(27 / cover.width, 48 / cover.height);
    tiny
      .getContext("2d")!
      .drawImage(cover, (27 - cover.width * s) / 2, (48 - cover.height * s) / 2, cover.width * s, cover.height * s);
    g.imageSmoothingQuality = "high";
    g.drawImage(tiny, 0, 0, W, H);
    g.fillStyle = "rgba(0,0,0,0.45)";
    g.fillRect(0, 0, W, H);
    const k = Math.min(COVER / cover.width, COVER / cover.height);
    const w = cover.width * k;
    const h = cover.height * k;
    // a little above centre: clear of the caption and the Reels buttons
    g.drawImage(cover, (W - w) / 2, (H - h) / 2 - 80, w, h);
  }
  if (caption) {
    g.font = "800 110px system-ui, sans-serif";
    g.textAlign = "center";
    g.lineJoin = "round";
    g.lineWidth = 16;
    g.strokeStyle = "rgba(0,0,0,0.85)";
    g.fillStyle = "#fff";
    g.strokeText(caption, W / 2, H * 0.8, W - 80);
    g.fillText(caption, W / 2, H * 0.8, W - 80);
  }
  return c;
}

/** Whether this browser can record video at all. */
export function canRecordVideo(): boolean {
  return (
    typeof MediaRecorder !== "undefined" &&
    typeof HTMLCanvasElement !== "undefined" &&
    "captureStream" in HTMLCanvasElement.prototype &&
    FORMATS.some(([m]) => MediaRecorder.isTypeSupported(m))
  );
}

export async function recordReelVideo(
  audio: AudioBuffer,
  clips: ReelClip[],
  opts: { caption?: string; onProgress?: (done: number) => void } = {}
): Promise<{ blob: Blob; ext: "mp4" | "webm" }> {
  const format = canRecordVideo() ? FORMATS.find(([m]) => MediaRecorder.isTypeSupported(m)) : null;
  if (!format) throw new Error("this browser can't record video");
  const [mimeType, ext] = format;

  const frames = (await Promise.all(clips.map((c) => loadCover(c.id)))).map((c) =>
    paint(c, opts.caption)
  );
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const g = canvas.getContext("2d")!;
  g.drawImage(frames[0], 0, 0);

  const engine = getEngine();
  await engine.resume();
  const ctx = engine.ctx;
  const out = ctx.createMediaStreamDestination();
  const src = ctx.createBufferSource();
  src.buffer = audio;
  src.connect(out);

  const stream = canvas.captureStream(30);
  const recorder = new MediaRecorder(new MediaStream([...stream.getVideoTracks(), ...out.stream.getAudioTracks()]), {
    mimeType,
    videoBitsPerSecond: 5_000_000,
    audioBitsPerSecond: 192_000,
  });
  const parts: Blob[] = [];
  recorder.ondataavailable = (e) => e.data.size && parts.push(e.data);

  // which cover is up at `t` seconds
  const at = (t: number) => {
    let end = 0;
    for (let i = 0; i < clips.length - 1; i++) {
      end += clips[i].duration;
      if (t < end) return i;
    }
    return clips.length - 1;
  };

  // the clock only runs while the audio does, so covers and sound stay in step
  let startedAt = 0;
  const draw = () => {
    const t = Math.max(0, ctx.currentTime - startedAt);
    g.drawImage(frames[at(t)], 0, 0);
    opts.onProgress?.(Math.min(1, t / audio.duration));
  };
  let ticker: ReturnType<typeof setInterval> | undefined;
  try {
    const blob = await new Promise<Blob>((resolve, reject) => {
      recorder.onerror = () => reject(new Error("recording failed"));
      recorder.onstop = () => resolve(new Blob(parts, { type: mimeType.split(";")[0] }));
      // let the last frames reach the encoder before closing the file
      src.onended = () => setTimeout(() => recorder.state !== "inactive" && recorder.stop(), 150);
      recorder.start(1000);
      startedAt = ctx.currentTime + 0.05;
      src.start(startedAt);
      ticker = setInterval(draw, 1000 / 30);
    });
    if (!blob.size) throw new Error("recording came out empty");
    return { blob, ext };
  } finally {
    clearInterval(ticker);
    stream.getTracks().forEach((t) => t.stop());
    src.disconnect();
  }
}
