/**
 * Vocal reduction in a second, right in the browser: singers are mixed dead
 * centre, so subtracting one channel from the other takes most of the voice
 * out, and the bass (also centre) is put back from below 160 Hz. Not as clean
 * as real stem separation - a wide reverb or backing vocal stays - but it
 * needs no service and nobody waits for it.
 *
 * Null when the song has no stereo width to work with (a mono recording would
 * come out as silence).
 */
export async function quickInstrumental(buffer: AudioBuffer): Promise<AudioBuffer | null> {
  if (buffer.numberOfChannels < 2) return null;
  const L = buffer.getChannelData(0);
  const R = buffer.getChannelData(1);
  let side = 0;
  let mid = 0;
  for (let i = 0; i < buffer.length; i += 97) {
    side += (L[i] - R[i]) ** 2;
    mid += (L[i] + R[i]) ** 2;
  }
  if (!mid || side / mid < 0.004) return null;

  const ctx = new OfflineAudioContext(2, buffer.length, buffer.sampleRate);
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  const split = ctx.createChannelSplitter(2);
  src.connect(split);
  const out = ctx.createGain();
  // the sides are quieter than the full mix: bring them back up to its level
  const lift = ctx.createGain();
  lift.gain.value = Math.min(2.2, Math.max(0.7, 0.8 * Math.sqrt(mid / side)));

  const plus = ctx.createGain();
  plus.gain.value = 0.5;
  const minus = ctx.createGain();
  minus.gain.value = -0.5;
  split.connect(plus, 0);
  split.connect(minus, 1);
  const cut = ctx.createBiquadFilter();
  cut.type = "highpass";
  cut.frequency.value = 160;
  plus.connect(cut);
  minus.connect(cut);
  cut.connect(lift).connect(out);

  const low = ctx.createBiquadFilter();
  low.type = "lowpass";
  low.frequency.value = 160;
  const half = ctx.createGain();
  half.gain.value = 0.5;
  split.connect(half, 0);
  split.connect(half, 1);
  half.connect(low).connect(out);

  // the lift must never clip a song with wide, loud sides
  const limit = ctx.createDynamicsCompressor();
  limit.threshold.value = -3;
  limit.ratio.value = 12;
  out.connect(limit).connect(ctx.destination);
  src.start();
  return ctx.startRendering();
}
