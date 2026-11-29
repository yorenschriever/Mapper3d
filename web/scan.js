import { LightDetector } from "./detect.js";
import { colorFeatures } from "./stationary.js";
import { consensusCount, decodeIndex, decodeStationaryLights, foldSamples, nullThreshold, slotLikelihoods } from "./decode2.js";
import { FRAME_SLOTS, PERIOD_MS } from "./code.js";
import { analyzeFrame } from "./analyze.js";
import { SpotTracker } from "./track.js";
import { MAX_RETAINED_TRACKS, MAX_SPOTS_PER_FRAME, MIN_SPOT_CONTRAST, SPOT_SEPARATION } from "./config.js";

/**
 * Finds and decodes all lights in a stationary recording.
 * openFrames() returns a fresh async iterable of {width, height, data (RGBA), time (ms)}; it is
 * read twice: once to find blinking lights, once to collect their color descriptors.
 * Returns { count, period, lights: [{index, x, y, margin}] } with one entry per decoded index.
 */
export async function scanStationary(openFrames, options = {}) {
  let detector;
  for await (const frame of openFrames()) {
    detector ??= new LightDetector(frame.width, frame.height);
    detector.addFrame(frame.data);
  }
  if (!detector) return { count: 0, period: 0, lights: [] };

  const candidates = [];
  for (const peak of detector.candidates()) {
    const spot = detector.refine(peak);
    if (!candidates.some(c => Math.hypot(c.x - spot.x, c.y - spot.y) < 6)) candidates.push({ ...spot, score: peak.score });
  }

  const samples = candidates.map(() => []);
  for await (const frame of openFrames()) {
    candidates.forEach((c, k) => samples[k].push({ time: frame.time, features: colorFeatures(frame, c) }));
  }
  const result = decodeStationaryLights(samples, options);
  if (result.count === null && result.lights.some(light => light.accepted)) {
    throw new Error("Cannot reliably determine the LED count. Film more lights for longer with their colors clearly visible.");
  }

  const best = new Map();
  result.lights.forEach((light, k) => {
    if (!light.accepted) return;
    const known = best.get(light.index);
    // Reflections decode to the same index; the direct view of the light is the brightest.
    if (!known || known.brightness < candidates[k].brightness) {
      best.set(light.index, { index: light.index, x: candidates[k].x, y: candidates[k].y, margin: light.margin, brightness: candidates[k].brightness });
    }
  });
  return { count: result.count, period: result.period, lights: [...best.values()].sort((a, b) => a.index - b.index) };
}

/** Bump when frame analysis, tracking or descriptors change, so that cached tracks are not reused. */
export const PIPELINE_VERSION = 7;
export const MIN_TRACK_SAMPLES = 30;

/** Maps `source` through async `fn` with up to `limit` calls in flight, yielding results in order. */
export async function* orderedMap(source, fn, limit) {
  const pending = [];
  for await (const item of source) {
    pending.push(fn(item));
    if (pending.length >= limit) yield await pending.shift();
  }
  while (pending.length) yield await pending.shift();
}

/**
 * Detects and tracks lights over a recording with a moving camera. `analyze(frame)` may be async
 * (for example a worker pool); up to `concurrency` frames are analyzed at once.
 * Returns the tracklets with the most colorful samples first.
 */
export async function trackFrames(frames, { analyze = analyzeFrame, concurrency = 1, maxTracks = MAX_RETAINED_TRACKS, minSamples = MIN_TRACK_SAMPLES, minRepeat = MIN_REPEAT, onProgress } = {}) {
  // Tracks that end before they have `minSamples` described samples can never be returned, so they are dropped as they end.
  const tracker = new SpotTracker({ minSamples });
  let n = 0;
  const analyzed = orderedMap(frames, async frame => [frame.time, await analyze(frame)], concurrency);
  for await (const [time, spots] of analyzed) {
    const changedTracks = tracker.update(time, spots);
    onProgress?.({ frames: ++n, time, tracks: tracker.tracks.length, spots, motion: tracker.motion,
      changedTracks, getTracks: () => tracker.result(minSamples) });
  }
  // Clutter is dropped before the cap, so it cannot push real lights out of it.
  const repeating = tracker.result(minSamples).filter(({ samples }) => repeatsWithCode(samples, minRepeat));
  return repeating.slice(0, maxTracks);
}

/** Tracklets scoring below this on `repeatScore` do not repeat with the code period, so they are not lights. */
export const MIN_REPEAT = 0.1;

/** Whether a tracklet's colors repeat after one code frame. Tracklets too short to judge pass. */
export function repeatsWithCode(samples, minRepeat = MIN_REPEAT) {
  const colored = samples.filter(s => s.features);
  return !colored.length || repeatScore(colored, PERIOD_MS * FRAME_SLOTS) >= minRepeat;
}

/**
 * How well a tracklet's color descriptors repeat after one code frame (-1..1). Real lights repeat
 * their pattern every frame; reflections, glints and tracks that hop between lights do not.
 * Returns 1 when the tracklet is too short to judge (covers under 1.2 frames).
 */
export function repeatScore(samples, lag, step = 8) {
  if (samples.length < 2 || samples.at(-1).time - samples[0].time < 1.2 * lag) return 1;
  const dims = samples[0].features.length, start = samples[0].time;
  const grid = [];
  for (let i = 0, g = start, t = 0; g <= samples.at(-1).time; g += step) {
    while (i < samples.length - 1 && samples[i].time < g) i++;
    grid[t++] = samples[i].features;
  }
  const mean = new Array(dims).fill(0);
  for (const f of grid) for (let q = 0; q < dims; q++) mean[q] += f[q] / grid.length;
  const k = Math.round(lag / step);
  let dot = 0, a = 0, b = 0;
  for (let i = 0; i + k < grid.length; i++) {
    for (let q = 0; q < dims; q++) {
      const u = grid[i][q] - mean[q], v = grid[i + k][q] - mean[q];
      dot += u * v; a += u * u; b += v * v;
    }
  }
  return a && b ? dot / Math.sqrt(a * b) : -1;
}

/**
 * Decodes tracklets; all lights share one clock, so they are folded by absolute video time.
 * In cluttered scenes the many non-light tracklets swamp the color calibration, so when that
 * decodes almost nothing it is repeated with only the tracklets that repeat with the code period.
 * `onDecoded`, if supplied, receives the input track index and the accepted decoding.
 * `initialCalibration` selects the tracks used for the initial color calibration.
 */
export function decodeTracks(tracks, { onDecoded, onCalibration, onProgress, allowUnknownCount = false, initialCalibration = null, ...options } = {}) {
  if (!tracks.length) { onProgress?.(1); return { count: 0, period: 0, tracks: [] }; }
  const all = tracks.map((t, k) => ({ k, samples: t.samples.filter(s => s.features) }));
  const scores = all.map(({ samples }, i) => {
    const score = repeatScore(samples, PERIOD_MS * FRAME_SLOTS);
    onProgress?.(0.03 * (i + 1) / all.length);
    return score;
  });
  // Tracklets that repeat with the code period may fill indices that no confident light has.
  const fillFrom = all.map((_, i) => i).filter(i => scores[i] >= 0.2);
  let runCount = 0;
  const run = (kept, calibrateOn = null) => {
    const start = 1 - 0.97 * 0.1 ** runCount;
    const end = 1 - 0.97 * 0.1 ** (runCount + 1);
    runCount++;
    const result = decodeStationaryLights(kept.map(t => t.samples), {
      ...options, calibrateOn, fillFrom, onProgress: fraction => onProgress?.(start + (end - start) * fraction),
    });
    return { result, kept, accepted: result.lights.filter(l => l.accepted).length };
  };
  let best = run(all, initialCalibration);
  const retryWith = indices => {
    if (indices.length < 3 || indices.length === all.length) return;
    const retry = run(all, indices);
    if ((retry.result.count !== null && best.result.count === null) ||
        ((retry.result.count === null) === (best.result.count === null) && retry.accepted > best.accepted)) best = retry;
  };
  if (best.result.count === null) {
    // Short tracks cannot establish a repeat: repeatScore deliberately gives them a neutral score of 1.
    const reliable = all.map((_, i) => i).filter(i =>
      all[i].samples.at(-1).time - all[i].samples[0].time >= 1.2 * PERIOD_MS * FRAME_SLOTS && scores[i] >= 0.35);
    retryWith(reliable);
  }
  if (best.accepted < 3) {
    retryWith(all.map((_, i) => i).filter(i => scores[i] >= 0.35));
  }
  if (!allowUnknownCount && best.result.count === null && best.accepted) {
    throw new Error("Cannot reliably determine the LED count. Film more lights for longer with their colors clearly visible.");
  }
  onCalibration?.(best.result);
  const result = {
    count: best.result.count,
    period: best.result.period,
    tracks: best.result.lights.flatMap((light, i) => {
      if (!light.accepted) return [];
      const source = best.kept[i].k;
      onDecoded?.(source, light);
      return [{
        index: light.index,
        margin: light.margin,
        samples: tracks[source].samples.map(({ time, x, y }) => ({ time, x, y })),
      }];
    }),
  };
  onProgress?.(1);
  return result;
}

/** Decode against a previously established color model, retaining the usual shuffled-slot confidence test. */
export function decodeCalibratedTracks(tracks, { calibration, onDecoded, temperature = 3 } = {}) {
  const { count, rotation, classifier } = calibration;
  if (!Number.isInteger(count) || count < 2 || count > 2000) throw new RangeError("Cached decoding requires a count from 2 to 2000");
  const likelihoods = tracks.map(track => slotLikelihoods(
    foldSamples(track.samples.filter(sample => sample.features), PERIOD_MS), rotation, classifier, temperature));
  const threshold = nullThreshold(likelihoods, { limit: count });
  const results = likelihoods.map(likelihood => {
    const { value, margin } = decodeIndex(likelihood, count);
    return { index: value, margin, accepted: margin > threshold };
  });
  const confirmed = consensusCount(likelihoods, results).count;
  if (confirmed !== count) return { count: null, tracks: [] };
  return {
    count,
    tracks: results.flatMap((light, source) => {
      if (!light.accepted) return [];
      onDecoded?.(source, light);
      return [{ index: light.index, margin: light.margin,
        samples: tracks[source].samples.map(({ time, x, y }) => ({ time, x, y })) }];
    }),
  };
}

/** Preserve every tracklet that contributed to current live guidance, even beyond the normal cap. */
export function retainLiveTracks(tracks, allTracks, evidence) {
  const retained = new Set(tracks.map(track => track.id));
  const byId = new Map(allTracks.map(track => [track.id, track]));
  for (const { id } of evidence) {
    if (retained.has(id)) continue;
    const track = byId.get(id);
    if (!track) throw new Error(`Live tracklet ${id} is missing from the final capture`);
    tracks.push(track);
    retained.add(id);
  }
  return tracks;
}

/**
 * Recheck live-decoded intervals against their complete color samples. Only intervals that agree
 * with the live ID and the final count are added; full-track decodes take precedence on conflict.
 */
export function decodeWithLiveEvidence(tracks, evidence, { decode = decodeTracks, onProgress } = {}) {
  const decodedIds = new Set();
  const firstShare = evidence.length ? 0.8 : 1;
  const scan = decode(tracks, { allowUnknownCount: true, onProgress: fraction => onProgress?.(firstShare * fraction),
    onDecoded: source => decodedIds.add(tracks[source].id) });
  if (!evidence.length) {
    if (scan.count === null && scan.tracks.length) throw new Error("Cannot reliably determine the LED count. Film more lights for longer with their colors clearly visible.");
    onProgress?.(1);
    return scan;
  }
  const byId = new Map(tracks.map(track => [track.id, track]));
  const candidates = [];
  for (const entry of evidence) {
    if (scan.count && (decodedIds.has(entry.id) || entry.count !== scan.count)) continue;
    const track = byId.get(entry.id);
    if (!track) throw new Error(`Live tracklet ${entry.id} is missing from the final decode`);
    for (const { start, end } of entry.ranges) {
      const samples = track.samples.filter(sample => sample.time >= start && sample.time <= end);
      if (!samples.some(sample => sample.features)) throw new Error(`Live tracklet ${entry.id} has no color samples in its decoded interval`);
      candidates.push({ id: entry.id, expected: entry.index, expectedCount: entry.count, samples });
    }
  }
  if (!candidates.length) {
    if (scan.count === null && scan.tracks.length) throw new Error("Cannot reliably determine the LED count. Film more lights for longer with their colors clearly visible.");
    onProgress?.(1);
    return scan;
  }
  const accepted = [];
  const checked = decode(candidates, { allowUnknownCount: true, onProgress: fraction => onProgress?.(firstShare + (1 - firstShare) * fraction),
    onDecoded: (source, light) => accepted.push({ source, index: light.index }) });
  if (!checked.count || (scan.count && scan.count !== checked.count)) {
    if (scan.count === null && scan.tracks.length) throw new Error("Cannot reliably determine the LED count. Film more lights for longer with their colors clearly visible.");
    onProgress?.(1);
    return scan;
  }
  const recovered = new Map();
  checked.tracks.forEach((track, i) => {
    const candidate = candidates[accepted[i].source];
    if (accepted[i].index !== candidate.expected || candidate.expectedCount !== checked.count) return;
    let result = recovered.get(candidate.id);
    if (!result) recovered.set(candidate.id, result = new Map());
    for (const sample of track.samples) {
      const previous = result.get(sample.time);
      if (previous === null) continue;
      if (previous && previous.index !== track.index) result.set(sample.time, null);
      else if (!previous || track.margin > previous.margin) result.set(sample.time, { index: track.index, margin: track.margin, sample });
    }
  });
  const recoveredTracks = [];
  for (const observations of recovered.values()) {
    const byIndex = new Map();
    for (const observation of observations.values()) {
      if (!observation) continue;
      let track = byIndex.get(observation.index);
      if (!track) byIndex.set(observation.index, track = { index: observation.index, margin: observation.margin, samples: [] });
      track.margin = Math.max(track.margin, observation.margin);
      track.samples.push(observation.sample);
    }
    for (const track of byIndex.values()) {
      track.samples.sort((a, b) => a.time - b.time);
      recoveredTracks.push(track);
    }
  }
  onProgress?.(1);
  return {
    count: scan.count || checked.count,
    period: scan.count ? scan.period : checked.period,
    tracks: [...(scan.count ? scan.tracks : []), ...recoveredTracks],
  };
}

/**
 * Finds, tracks and decodes lights in a recording with a moving camera.
 * frames: async iterable of {width, height, data (RGBA), time (ms)}, or a function returning one
 * (only called when the tracklets are not cached). With `cache` ({get, set}, async) and `cacheKey`
 * (identifying the video), tracklets are stored and later runs skip the frame analysis.
 * Returns { count, period, tracks: [{index, margin, samples: [{time, x, y}]}] }: one entry per
 * decoded tracklet (an index usually has several, and reflections may add more).
 */
export async function scanMoving(frames, { cache, cacheKey, analyze, concurrency, maxTracks, minSamples, onProgress, ...options } = {}) {
  const key = cacheKey && `${cacheKey}:v${PIPELINE_VERSION}:${maxTracks ?? MAX_RETAINED_TRACKS}:${minSamples ?? MIN_TRACK_SAMPLES}:${MAX_SPOTS_PER_FRAME}:${SPOT_SEPARATION}:${MIN_SPOT_CONTRAST}`;
  let tracks = key && cache ? await cache.get(key) : null;
  if (!tracks) {
    tracks = await trackFrames(typeof frames === "function" ? frames() : frames, { analyze, concurrency, maxTracks, minSamples, onProgress });
    tracks = tracks.map(t => ({ samples: t.samples.map(s => ({ time: s.time, x: s.x, y: s.y, features: s.features && s.features.map(v => +v.toFixed(4)) })) }));
    if (key && cache) await cache.set(key, tracks);
  }
  return decodeTracks(tracks, options);
}
