import { NextRequest, NextResponse } from "next/server";
import { askJson, badRequest, readBody } from "@/lib/server/llm";

export const dynamic = "force-dynamic";

/**
 * AI visual director. Given the song + a free-text vibe prompt, Claude either
 * picks and themes one of the built-in real-time templates, OR writes a brand
 * new GLSL fragment shader tailored to the mood. Everything stays code-driven
 * and real-time - we never generate a video file.
 */
const SYSTEM = `You are a creative coder + VJ who designs REAL-TIME, beat-reactive music
visuals (think Windows Media Player visualizers, Milkdrop, and Shadertoy art). You receive a
song (title, artist, BPM, musical key) and a free-text vibe prompt, plus a list of built-in
templates. Decide how to make the best animated "music video" for THIS song and prompt.

Two modes:
1) "template" - pick the built-in template whose style best fits, and theme it with params.
2) "shader" - write a NEW GLSL ES 1.00 fragment shader when the prompt calls for something the
   built-ins don't cover. Prefer this for specific imagery ("neon city rain", "lava lamp",
   "ocean at night", "matrix code").

When writing a shader, define ONLY:
  void mainImage(out vec4 fragColor, in vec2 fragCoord)
Do NOT include a precision line, uniforms, or main() - they are prepended for you. These
uniforms and helpers are available (use them so the visual REACTS to the music):
  vec2  iResolution   // pixels
  float iTime         // seconds (already speed-scaled)
  float iLevel        // 0..1 overall loudness
  float iLow, iMid, iHigh   // 0..1 band energies (bass / mids / treble)
  float iBeat         // 0..1 phase within the current beat
  float iBeatPulse    // 0..1, snaps to 1 ON each beat then eases down - great for flashes/zooms
  float iBar          // 0..1 phase within the 4-beat bar
  float iOnset        // 0..1 transient/kick detector
  float iHue          // 0..1 base hue derived from the song key
  float iIntensity    // user reactivity multiplier (~0..2)
  float iKeyColor     // vec3 rgb anchor color from the key - tint toward it
  float iChroma[12]   // 12 pitch-class energies - the live chord (0=C..11=B)
  sampler2D iSpectrum // helpers: fft(x) and wave(x), x in 0..1, return 0..1
  vec3 hsv2rgb(vec3)  // helper
Rules for shaders: must compile as GLSL ES 1.00 (WebGL1). Use mediump-safe math. No textures
other than iSpectrum. No #version, no arrays you declare yourself beyond small fixed loops
(loop bounds must be constant ints). Keep it self-contained and ~40 lines max. Make bass drive
scale/brightness, treble drive detail, and iBeatPulse/iOnset drive flashes or camera kicks.
Tint the palette toward iKeyColor or iHue so it matches the song's key.

params (always include): {
  "hue": 0-360 base color,
  "hueRange": 0-240 palette spread,
  "intensity": 0-2 reactivity,
  "speed": 0-2 motion,
  "complexity": 0-1 detail,
  "glow": 0-1 bloom,
  "palette": ["#rrggbb", ...]  // optional 2-4 colors matching the vibe
}

Match params to mood: chill/ambient → low speed+intensity, high glow, cool hues; hype/EDM →
high intensity+speed, saturated hues; dark → low lightness palette. Use the song key for hue
when the prompt has no strong color cue.

Respond with ONLY JSON:
{"mode":"template"|"shader","templateId":"<id, when mode=template>","fragment":"<glsl, when mode=shader>","name":"<short name when shader>","params":{...},"reasoning":"one fun sentence"}`;

interface Body {
  prompt?: string;
  /** {title, artist, bpm, keyName, camelot} */
  track?: { bpm?: number; camelot?: string | null } | null;
  /** {energy, phase} when an arc set is running */
  arc?: { energy?: number } | null;
  /** [{id, name, blurb, kind}] */
  templates?: { id: string; name: string; blurb?: string }[];
}

/** What people ask to see -> the built-in template closest to it, and its colour. */
const LOOKS: { words: RegExp; id: string; hue?: number }[] = [
  { words: /space|star|galax|cosmic|warp|universe|night sky/i, id: "starfield", hue: 240 },
  { words: /retro|80s|neon|synth|city|drive|sunset|arcade|vapor/i, id: "synthwave", hue: 310 },
  { words: /ocean|sea|water|aurora|calm|chill|dream|wave|sky|rain/i, id: "aurora", hue: 190 },
  { words: /psychedel|trip|70s|lava|liquid|plasma|acid/i, id: "plasma", hue: 30 },
  { words: /tunnel|kaleid|techno|rave|club|hypno/i, id: "tunnel", hue: 280 },
  { words: /fractal|nebula|smoke|milkdrop|cloud|mystic/i, id: "nebula", hue: 265 },
  { words: /fire|spark|explo|firework|confetti|burst|party/i, id: "particles", hue: 20 },
  { words: /line|minimal|scope|laser|simple|clean/i, id: "scope", hue: 140 },
  { words: /ball|bounc|step|stair|fun|cute|game/i, id: "stairs", hue: 45 },
  { words: /bead|string|groov|funk/i, id: "beads", hue: 330 },
];
const COLOURS: Record<string, number> = {
  red: 0, orange: 28, gold: 45, yellow: 52, green: 130, teal: 175, cyan: 190, blue: 220, purple: 275, violet: 270, pink: 330,
};

/** Theme a built-in template from the words, the key and the tempo. */
function plainDirective({ prompt = "", track, arc, templates = [] }: Body) {
  const have = new Set(templates.map((t) => t.id));
  const look = LOOKS.find((l) => l.words.test(prompt) && have.has(l.id));
  const named = templates.find((t) => prompt.toLowerCase().includes(t.name.toLowerCase()));
  const keyNo = parseInt(track?.camelot ?? "", 10);
  const colour = Object.keys(COLOURS).find((c) => new RegExp(`\\b${c}\\b`, "i").test(prompt));
  const energy = arc?.energy ?? Math.max(0, Math.min(1, ((track?.bpm ?? 115) - 75) / 80));
  const choices = templates.length ? templates : [{ id: "radial", name: "Radial" }];
  const id = named?.id ?? look?.id ?? choices[(keyNo || 0) % choices.length].id;
  return {
    mode: "template",
    templateId: id,
    params: {
      hue: colour ? COLOURS[colour] : (look?.hue ?? (Number.isFinite(keyNo) ? keyNo * 30 : 190)) % 360,
      hueRange: 60 + Math.round(energy * 80),
      intensity: +(0.7 + energy * 0.8).toFixed(2),
      speed: +(0.6 + energy * 0.8).toFixed(2),
      complexity: 0.6,
      glow: +(0.8 - energy * 0.3).toFixed(2),
    },
    reasoning: look || named ? "Matched to your words, coloured to the song." : "Coloured by the song's key, paced by its tempo.",
  };
}

export async function POST(req: NextRequest) {
  const body = await readBody<Body>(req);
  if (!body) return badRequest();
  try {
    const directive = await askJson<Record<string, unknown>>({
      system: SYSTEM,
      maxTokens: 1600,
      timeoutMs: 30_000,
      user: JSON.stringify({
        prompt: body.prompt || "(no prompt - match the song's mood)",
        track: body.track,
        arc: body.arc,
        templates: body.templates,
      }),
    });
    return NextResponse.json(directive);
  } catch {
    return NextResponse.json(plainDirective(body));
  }
}
