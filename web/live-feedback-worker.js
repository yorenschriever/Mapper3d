import { decodeCalibratedTracks, decodeTracks } from "./scan.js";
import { findStartingPair, framesFromTracks } from "./reconstruct.js";
import { GUIDANCE_CYCLE } from "./live-guidance.js";

const MAX_ANCHORS = 24;
const MAX_CACHED_TRACKS = 4096;
const MAX_VIEW_FRAMES = 128;
const OLD_VIEW_FRAMES = 32;
const RECHECK_INTERVAL = 5 * GUIDANCE_CYCLE;

function recordIdentified(history, count, { id, index, start, end }) {
  if (!Number.isInteger(index) || index < 0 || index >= count) throw new RangeError("Invalid live decoded ID");
  let state = history.get(count);
  if (!state) history.set(count, state = { tracks: new Map(), ids: new Map() });
  let tracks = state.tracks.get(id);
  if (!tracks) state.tracks.set(id, tracks = new Map());
  // A conflicting decode supersedes only the overlapping part of the earlier evidence.
  for (const [other, ranges] of tracks) {
    if (other === index) continue;
    const remaining = [];
    for (const range of ranges) {
      if (range.end < start || range.start > end) remaining.push(range);
      else {
        if (range.start < start) remaining.push({ start: range.start, end: start });
        if (range.end > end) remaining.push({ start: end, end: range.end });
      }
    }
    if (remaining.length) tracks.set(other, remaining);
    else {
      tracks.delete(other);
      const supporters = state.ids.get(other) - 1;
      if (supporters) state.ids.set(other, supporters); else state.ids.delete(other);
    }
  }
  let ranges = tracks.get(index);
  if (!ranges) {
    tracks.set(index, ranges = []);
    state.ids.set(index, (state.ids.get(index) ?? 0) + 1);
  }
  ranges.push({ start, end });
  ranges.sort((a, b) => a.start - b.start);
  const merged = [];
  for (const range of ranges) {
    const last = merged.at(-1);
    if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
    else merged.push({ ...range });
  }
  tracks.set(index, merged);
}

/** Keeps bounded preview caches and decoded-interval history; final processing checks the full tracks. */
export function createLiveAnalyzer({ decode = decodeTracks, decodeCached = decodeCalibratedTracks, findPair = findStartingPair, now = () => performance.now() } = {}) {
  const known = new Map(), anchorTracks = new Map(), views = new Map(), history = new Map();
  let count = null, startingPair = null, calibration = null, lastCalibrationAttempt = -Infinity;
  return ({ tracks, width, height, snapshotTime }) => {
    const changed = tracks.map((track, i) => ({ ...track, id: track.id ?? i }));
    const ids = new Set(changed.map(track => track.id)), anchors = [];
    const toDecode = changed.filter(track => {
      const previous = known.get(track.id);
      return !previous || snapshotTime - previous.verifiedAt >= RECHECK_INTERVAL;
    });
    const due = new Set(toDecode.map(track => track.id));
    const changedById = new Map(changed.map(track => [track.id, track]));
    for (const entry of anchorTracks.values()) {
      if (anchors.length >= MAX_ANCHORS) break;
      if (!due.has(entry.track.id)) {
        anchors.push(changedById.get(entry.track.id) ?? entry.track);
      }
    }
    const input = [...anchors, ...toDecode], sources = [];
    const startDecode = now();
    const fullDecode = !calibration || count < 2 || count > 2000 ||
      snapshotTime - lastCalibrationAttempt >= RECHECK_INTERVAL;
    let newCalibration = null;
    let decoded = { count, tracks: [] };
    if (toDecode.length) {
      const onDecoded = (source, light) => sources.push({ source, light });
      if (fullDecode) {
        lastCalibrationAttempt = snapshotTime;
        decoded = decode(input, { allowUnknownCount: true, initialCalibration: anchors.length >= 3 ? anchors.map((_, i) => i) : null,
          onDecoded, onCalibration: result => { if (result.count) newCalibration = result; } });
      } else {
        decoded = decodeCached(input, { calibration, onDecoded });
      }
    }
    const decodeMs = now() - startDecode;
    const accepted = new Set(), previousCount = count, evidence = [];
    let invalidated = false, countChanged = false;
    if (decoded.count) {
      if ((count !== null && decoded.count !== count) ||
          (newCalibration && calibration && newCalibration.rotation !== calibration.rotation)) {
        known.clear(); anchorTracks.clear(); views.clear(); startingPair = null;
        countChanged = true;
      }
      count = decoded.count;
      if (newCalibration) calibration = newCalibration;
      for (const { source, light } of sources) {
        const track = input[source], previous = known.get(track.id);
        if (previous && previous.index !== light.index) {
          invalidated = true;
          if (anchorTracks.get(previous.index)?.track.id === track.id) anchorTracks.delete(previous.index);
        }
        if (ids.has(track.id)) accepted.add(track.id);
        if (ids.has(track.id)) evidence.push({ id: track.id, index: light.index,
          start: track.samples[0].time, end: track.samples.at(-1).time });
        known.delete(track.id);
        known.set(track.id, { index: light.index, margin: light.margin, verifiedAt: track.samples.at(-1).time });
        const anchor = anchorTracks.get(light.index);
        if (anchor?.track.id === track.id || (!anchor && anchorTracks.size < MAX_ANCHORS) || (anchor && light.margin > anchor.margin)) {
          anchorTracks.set(light.index, { track, margin: light.margin });
        }
      }
      while (known.size > MAX_CACHED_TRACKS) {
        const id = known.keys().next().value, entry = known.get(id);
        if (anchorTracks.get(entry.index)?.track.id === id) anchorTracks.delete(entry.index);
        known.delete(id);
        invalidated = true;
      }
      for (const track of toDecode) {
        if (accepted.has(track.id)) continue;
        const previous = known.get(track.id);
        if (!previous) continue;
        known.delete(track.id);
        if (anchorTracks.get(previous.index)?.track.id === track.id) anchorTracks.delete(previous.index);
        invalidated = true;
      }
      for (const observation of evidence) recordIdentified(history, count, observation);
      if (invalidated) { views.clear(); startingPair = null; }
    }
    for (const track of changed) {
      const entry = known.get(track.id);
      if (entry && !due.has(track.id) && !countChanged) {
        const anchor = anchorTracks.get(entry.index);
        if (anchor?.track.id === track.id) anchor.track = track;
        accepted.add(track.id);
      }
    }
    const startGeometry = now();
    const reusedPair = !!startingPair;
    if (decoded.count && !startingPair) {
      const observations = changed.filter(track => accepted.has(track.id)).map(track => {
        const entry = known.get(track.id);
        return { index: entry.index, margin: entry.margin, samples: track.samples };
      });
      const frames = framesFromTracks(observations, 4);
      for (const frame of frames) {
        const saved = views.get(frame.time);
        if (!saved) views.set(frame.time, frame);
        else for (const [id, observations] of frame.observations) {
          const previous = saved.observations.get(id);
          if (previous) {
            const best = [...previous, ...observations].reduce((a, b) => b.margin > a.margin ? b : a);
            saved.observations.set(id, [best]);
          } else saved.observations.set(id, observations);
        }
      }
      const ordered = [...views.values()].sort((a, b) => a.time - b.time);
      if (ordered.length > MAX_VIEW_FRAMES) {
        const kept = [...ordered.slice(0, OLD_VIEW_FRAMES), ...ordered.slice(-(MAX_VIEW_FRAMES - OLD_VIEW_FRAMES))];
        views.clear();
        for (const frame of kept) views.set(frame.time, frame);
      }
      if (new Set([...known.values()].map(entry => entry.index)).size >= 6) {
        const frames = [...views.values()].sort((a, b) => a.time - b.time);
        const found = findPair(frames, { width, height });
        if (found.pair) {
          startingPair = { timeA: frames[found.pair.a].time, timeB: frames[found.pair.b].time,
            relative: found.relative };
        }
      }
    }
    const geometryMs = now() - startGeometry;
    const identified = history.get(count)?.ids.size ?? 0;
    return {
      count: decoded.count || null, identified, viewpoint: !!startingPair, startingPair, snapshotTime,
      evidence,
      reconsider: !!decoded.count && (previousCount === null || countChanged),
      retryIds: changed.filter(track => !accepted.has(track.id)).map(track => track.id),
      metrics: { decodeMs, geometryMs, tracks: changed.length, decoded: toDecode.length, anchors: toDecode.length ? anchors.length : 0,
        reusedPair, cachedCalibration: toDecode.length > 0 && !fullDecode },
    };
  };
}

export function analyzeLive(input) {
  return createLiveAnalyzer()(input);
}

if (typeof self !== "undefined" && typeof WorkerGlobalScope !== "undefined" && self instanceof WorkerGlobalScope) {
  const analyze = createLiveAnalyzer();
  self.onmessage = ({ data }) => {
    try {
      self.postMessage(analyze(data));
    } catch (error) {
      self.postMessage({ error: `Live analysis failed: ${error.message}` });
    }
  };
}
