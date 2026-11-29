import { FRAME_SLOTS, PERIOD_MS } from "./code.js";
import { MIN_REPEAT, repeatScore, repeatsWithCode } from "./scan.js";

export const GUIDANCE_CYCLE = FRAME_SLOTS * PERIOD_MS;
export const DIAGNOSIS_DELAY = 3 * GUIDANCE_CYCLE + 500;
export const LIVE_WINDOW = 5 * GUIDANCE_CYCLE;
export const LIVE_BATCH_SIZE = 128;
const MAX_DEFERRED_TRACKS = 4096;

function recentSamples(samples) {
  const from = samples.at(-1).time - LIVE_WINDOW;
  let low = 0, high = samples.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (samples[mid].time < from) low = mid + 1; else high = mid;
  }
  return samples.slice(low);
}

function colorVariation(track) {
  const samples = recentSamples(track.samples).filter(sample => sample.features).map(sample => sample.features);
  if (!samples.length) return -Infinity;
  const sums = new Array(samples[0].length).fill(0), squares = sums.slice();
  for (const features of samples) for (let i = 0; i < features.length; i++) {
    if (i === 3) continue;
    sums[i] += features[i];
    squares[i] += features[i] ** 2;
  }
  return squares.reduce((score, value, i) => score + value / samples.length - (sums[i] / samples.length) ** 2, 0);
}

export function updateLiveFeedback(live, result, checkedAt) {
  const updated = !!result.count || !live.count;
  return { ...live, ...(updated ? result : {}), metrics: result.metrics, checkedAt, estimateOutdated: !updated };
}

/** Keep the exact time ranges independently decoded during capture, not cached extrapolations. */
export function updateLiveEvidence(saved, result) {
  for (const { id, index, start, end } of result.evidence) {
    const key = `${result.count}:${id}:${index}`;
    let entry = saved.get(key);
    if (!entry) saved.set(key, entry = { id, index, count: result.count, ranges: [] });
    if (!entry.ranges.some(range => range.start === start && range.end === end)) entry.ranges.push({ start, end });
  }
}

export async function waitForLiveCheck(job, cancel) {
  if (cancel?.aborted) throw new Error("Cancelled");
  let abort;
  const cancelled = new Promise((_, reject) => {
    abort = () => reject(new Error("Cancelled"));
    cancel?.addEventListener("abort", abort, { once: true });
  });
  try { await Promise.race([job, cancelled]); }
  finally { cancel?.removeEventListener("abort", abort); }
}

/** Select recent samples without changing the tracklets retained for the final solve. */
export function liveSnapshot(tracks, { maxTracks = LIVE_BATCH_SIZE, preferRepeating = false } = {}) {
  const candidates = tracks.slice(0, maxTracks).map(({ id, samples }) => {
    const recent = recentSamples(samples);
    const positionStep = Math.max(1, Math.ceil(recent.length / 600));
    const colorStep = Math.ceil(Math.ceil(recent.length / positionStep) / 300);
    return { id, samples: recent.flatMap((sample, i) => i % positionStep === 0
      ? [{ ...sample, features: (i / positionStep) % colorStep === 0 ? sample.features : null }] : []) };
  }).filter(track => track.samples.filter(sample => sample.features).length >= 15 &&
    repeatsWithCode(track.samples, MIN_REPEAT));
  if (preferRepeating) {
    const reliable = candidates.filter(track => {
      const samples = track.samples.filter(sample => sample.features);
      return samples.at(-1).time - samples[0].time >= 1.2 * GUIDANCE_CYCLE &&
        repeatScore(samples, GUIDANCE_CYCLE) >= 0.35;
    });
    if (reliable.length >= 3) return reliable.slice(0, maxTracks);
  }
  return candidates.slice(0, maxTracks);
}

/** FIFO preserves work missed while a preview is running and gives crowded scenes a fair turn. */
export class LiveTrackQueue {
  constructor() { this.pending = new Map(); this.deferred = new Map(); }
  observe(tracks) {
    for (const track of tracks) {
      const time = track.samples.at(-1).time;
      if (track.describedCount < 30 || time - track.samples[0].time < GUIDANCE_CYCLE ||
          this.pending.has(track.id)) continue;
      const deferred = this.deferred.get(track.id);
      if (deferred && time - deferred.time < GUIDANCE_CYCLE) continue;
      this.deferred.delete(track.id);
      if (!repeatsWithCode(recentSamples(track.samples), MIN_REPEAT)) {
        this.defer([track]);
        continue;
      }
      this.pending.set(track.id, track);
    }
  }
  defer(tracks) {
    for (const track of tracks) {
      if (!this.pending.has(track.id)) this.deferred.set(track.id, { track, time: track.samples.at(-1).time });
    }
    while (this.deferred.size > MAX_DEFERRED_TRACKS) this.deferred.delete(this.deferred.keys().next().value);
  }
  reconsider() {
    const tracks = [...this.deferred.values()].map(entry => entry.track);
    this.deferred.clear();
    this.observe(tracks);
  }
  take(limit = LIVE_BATCH_SIZE, { preferChanging = false } = {}) {
    const selected = [];
    let entries = [...this.pending.entries()];
    if (preferChanging) {
      entries = entries.map(entry => ({ entry, score: colorVariation(entry[1]) }))
        .sort((a, b) => b.score - a.score).map(item => item.entry);
    }
    for (const [id, track] of entries) {
      selected.push(track);
      this.pending.delete(id);
      if (selected.length >= limit) break;
    }
    return selected;
  }
}

export function guidanceMessage(live, fastMotion = false) {
  if (!live) return { instruction: "Hold still while we identify the lights", detail: "" };
  if (live.error) return { instruction: "Live guidance unavailable", detail: "You can still stop and process the scan." };
  if (live.lag > 2000) return { instruction: "Analysis is falling behind", detail: "Keep this tab open and move slowly." };
  if (!live.count) {
    if (live.duration < DIAGNOSIS_DELAY) {
      return { instruction: "Hold still while we identify the lights", detail: fastMotion ? "Try to hold the camera steadier." : "" };
    }
    let detail = "Check that the lights contrast with the background and are not overexposed.";
    if (fastMotion || live.moving) detail = "The camera may be moving too much. Hold it still.";
    else if (live.candidates >= 3 && live.clipped / live.candidates >= 0.3 && live.colorful / live.candidates < 0.5) {
      detail = "Some spots appear clipped and lose color. Try lowering exposure or LED brightness.";
    } else if (live.candidates < 3) {
      detail = "Few bright spots are visible. Aim at the lights and improve contrast with the background.";
    } else if (live.colorful / live.candidates < 0.5) {
      detail = "The spots lack clear colors. Check exposure, contrast and reflections.";
    }
    return { instruction: "Still looking for the LED count", detail };
  }
  if (fastMotion || live.moving) return { instruction: "Move more slowly", detail: "Keep the same lights in view." };
  if (live.viewpoint) return { instruction: "Enough viewpoints for a 3D attempt", detail: "Continue moving sideways to see every light from multiple angles.", ready: true };
  return { instruction: "Move sideways around the lights", detail: "Keep the same lights in view; don't just rotate." };
}
