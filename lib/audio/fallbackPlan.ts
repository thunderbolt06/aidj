import { styleBiasForEnergy } from "@/lib/audio/arc";
import type { TransitionPlan, TransitionStyle } from "@/lib/types";

/**
 * Transition planning without a model - the same rules the AI planner is given
 * (app/api/ai/transition), applied in code. A set planned here still varies its
 * moves, respects keys and tempo, and follows the energy arc.
 */
export interface PlanSide {
  bpm: number;
  bpmConfidence?: number;
  famousStart?: number | null;
  /** 0 (ambient) .. 1 (banger), as the library rates it. */
  intensity?: number;
}

/** Moves that hide a key clash instead of stacking two keys, calm to bold. */
const CLASH_SAFE: Record<"calm" | "lively", TransitionStyle[]> = {
  calm: ["echo_out", "gate", "tape_stop"],
  lively: ["echo_out", "backspin", "silence_drop", "tape_stop", "gate"],
};

const BLEND_SEC: Partial<Record<TransitionStyle, number>> = {
  crossfade: 8,
  bass_swap: 8,
  filter_sweep: 8,
  echo_out: 7,
  double_drop: 4,
};

const WHY: Partial<Record<TransitionStyle, string>> = {
  crossfade: "Easy blend, straight into the hook.",
  bass_swap: "Tempos line up - swapping the basslines on the beat.",
  filter_sweep: "Sweeping the filter open into the next hook.",
  echo_out: "Echoing out to make room for the next one.",
  loop_roll: "Rolling the last beat, then slamming in.",
  riser: "Building it up, then dropping the hook.",
  double_drop: "Both hooks, same time. Hold on.",
  silence_drop: "One beat of nothing, then everything.",
  backspin: "Rewind that - next record.",
  tape_stop: "Power cut, then a fresh start.",
  gate: "Chopping it up while the next one comes in.",
  cut: "Straight cut on the one.",
};

/**
 * The library's intensity bunches between about 0.5 and 0.85: spread that over
 * the 0..1 the arc's phases are defined on.
 */
const energyOf = (a: PlanSide, b: PlanSide) => {
  const mean = ((a.intensity ?? 0.65) + (b.intensity ?? 0.65)) / 2;
  return Math.max(0, Math.min(1, (mean - 0.45) / 0.4));
};

export function fallbackPlan(opts: {
  from: PlanSide;
  to: PlanSide;
  position: number;
  harmonic: boolean;
  /** Target energy 0..1 when an arc paces the set. */
  arcEnergy?: number;
  /** Styles used on the last hops, newest first. */
  recentStyles?: string[];
}): TransitionPlan {
  const { from, to, harmonic } = opts;
  const recent = opts.recentStyles ?? [];
  const energy = opts.arcEnergy ?? energyOf(from, to);
  const gap = from.bpm > 0 && to.bpm > 0 ? Math.abs(from.bpm / to.bpm - 1) : 1;
  const steady = Math.min(from.bpmConfidence ?? 0, to.bpmConfidence ?? 0) >= 0.15;

  const fits = (s: TransitionStyle) => {
    if (s === "bass_swap") return steady && gap < 0.08;
    if (s === "double_drop") return steady && gap < 0.04;
    if (s === "loop_roll" || s === "gate") return steady;
    return true;
  };
  const options = (
    harmonic ? styleBiasForEnergy(energy) : CLASH_SAFE[energy < 0.62 ? "calm" : "lively"]
  ).filter(fits);

  // the first move not used lately; when all were, the one used longest ago
  const age = (s: TransitionStyle) => {
    const i = recent.indexOf(s);
    return i < 0 ? Infinity : i;
  };
  const style = options.reduce<TransitionStyle>(
    (best, s) => (age(s) > age(best) ? s : best),
    options[0] ?? (harmonic ? "crossfade" : "echo_out")
  );

  const duration = BLEND_SEC[style] ?? 0.1;
  const famous = to.famousStart ?? 45;
  return {
    style,
    outPoint: opts.position,
    // a blend ends on the hook; a drop lands on it
    inPoint: Math.max(0, famous - (duration >= 1 ? duration : 0)),
    duration,
    beatMatch: steady && gap < 0.08,
    reasoning: WHY[style] ?? "On to the next one.",
  };
}
