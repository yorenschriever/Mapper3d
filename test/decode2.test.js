import { test } from "node:test";
import assert from "node:assert/strict";
import { frameColors, wordSymbols } from "../web/code.js";
import { MAX_RETAINED_TRACKS, MAX_SPOTS_PER_FRAME, MIN_SPOT_CONTRAST, SPOT_SEPARATION } from "../web/config.js";
import { consensusCount, hardAgreement } from "../web/decode2.js";
import { decodeTracks, PIPELINE_VERSION, scanMoving, trackFrames } from "../web/scan.js";
import { SpotTracker } from "../web/track.js";
import { debugTracklets, indexDebugFrames } from "../web/debug-analysis.js";

function evidence(index, count, weight = 10) {
  const likelihoods = frameColors(index, count).map(color => Array.from({ length: 5 }, (_, c) => c === color ? 0 : -weight));
  return { likelihoods, result: { index, accepted: true } };
}

function consensus(items) {
  return consensusCount(items.map(x => x.likelihoods), items.map(x => x.result));
}

test("hard agreement matches exhaustive polynomial scoring, including invalid symbols", () => {
  const words = Array.from({ length: 23 ** 3 }, (_, value) => wordSymbols(value, 10));
  let seed = 7;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed; };
  const cases = Array.from({ length: 50 }, () => Array.from({ length: 20 }, () => random() % 5));
  for (const id of [0, 1, 50, 9999]) {
    const word = frameColors(id, 10000).slice(0, 20);
    cases.push(word, word.map((color, i) => i % 4 === 0 ? (color + 1) % 5 : color));
  }
  cases.push(Array.from({ length: 20 }, (_, i) => i < 6 ? 0 : 4));
  for (const colors of cases) {
    const symbols = Array.from({ length: 10 }, (_, i) => colors[2 * i] * 5 + colors[2 * i + 1]);
    let expected = 0;
    if (symbols.filter(value => value < 23).length >= 3) {
      for (const word of words) {
        let matches = 0;
        for (let i = 0; i < 10; i++) if (symbols[i] === word[i]) matches++;
        if (matches > expected) expected = matches;
      }
    }
    assert.equal(hardAgreement(colors), expected);
  }
});

test("count consensus gives each LED one vote despite overconfident duplicate tracks", () => {
  const items = [evidence(0, 20), evidence(1, 20), evidence(2, 20), evidence(3, 20)];
  for (let i = 0; i < 12; i++) items.push(evidence(4, 6158, 100));
  assert.equal(consensus(items).count, 20);
});

test("count consensus rejects ties, insufficient independent evidence and uninformative slots", () => {
  assert.equal(consensus([]).count, null);
  assert.equal(consensus([evidence(0, 20), evidence(1, 21)]).count, null);
  assert.equal(consensus([evidence(0, 20), evidence(0, 21), evidence(1, 20), evidence(2, 21)]).count, null);
  assert.equal(consensus(Array.from({ length: 5 }, () => evidence(0, 20))).count, null);
  const blank = evidence(0, 1);
  blank.likelihoods = blank.likelihoods.map(() => [0, 0, 0, 0, 0]);
  assert.equal(consensus([blank]).count, null);
});

test("a single LED can establish its count with strongly supported count slots", () => {
  assert.equal(consensus([evidence(0, 1)]).count, 1);
});

test("reports uncertainty when indices decode but count slots are missing", () => {
  const colors = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [.707, .707, 0], [.707, 0, .707]];
  const tracks = Array.from({ length: 8 }, (_, index) => {
    const word = frameColors(index, 20), samples = [];
    for (let time = 0; time < 60 * 28 * 3; time += 30) {
      const slot = Math.floor(time / 60) % 28, color = colors[word[slot]];
      samples.push({ time, x: index * 10, y: 100, features: slot >= 20 ? null : [...color, 0, ...color, ...color] });
    }
    return { samples };
  });
  assert.throws(() => decodeTracks(tracks), /Cannot reliably determine the LED count/);
  const preview = decodeTracks(tracks, { allowUnknownCount: true });
  assert.equal(preview.count, null);
  assert.ok(preview.tracks.length > 0);
});

test("decodes a count above 2000 using the fixed 60 ms period", () => {
  const colors = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [.707, .707, 0], [.707, 0, .707]];
  const tracks = Array.from({ length: 8 }, (_, index) => {
    const word = frameColors(index, 2001), samples = [];
    for (let time = 0; time < 60 * 28 * 3; time += 30) {
      const color = colors[word[Math.floor(time / 60) % word.length]];
      samples.push({ time, x: index * 10, y: 100, features: [...color, 0, ...color, ...color] });
    }
    return { samples };
  });
  const sources = [], progress = [];
  const result = decodeTracks(tracks, { onDecoded: (source, light) => sources.push([source, light.index]),
    onProgress: fraction => progress.push(fraction) });
  assert.equal(result.count, 2001);
  assert.equal(result.period, 60);
  assert.deepEqual([...new Set(result.tracks.map(t => t.index))].sort((a, b) => a - b),
    Array.from({ length: 8 }, (_, i) => i));
  assert.deepEqual(sources.sort((a, b) => a[0] - b[0]), tracks.map((_, i) => [i, i]));
  assert.ok(progress.length > 20);
  assert.ok(progress.every((value, i) => value >= 0 && value <= 1 && (!i || value >= progress[i - 1])));
  assert.equal(progress.at(-1), 1);
});

test("solve worker reports monotonic progress until the model is ready", async () => {
  const colors = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [.707, .707, 0], [.707, 0, .707]];
  const tracks = Array.from({ length: 8 }, (_, id) => {
    const word = frameColors(id, 20);
    return { id, samples: Array.from({ length: 240 }, (_, i) => {
      const time = i * 1000 / 60, color = colors[word[Math.floor(time / 60) % word.length]];
      return { time, x: id * 20, y: 100, features: [...color, 0, ...color, ...color] };
    }) };
  });
  const messages = [], previousSelf = globalThis.self;
  globalThis.self = { postMessage: message => messages.push(message) };
  try {
    await import("../web/solve-worker.js");
    globalThis.self.onmessage({ data: { tracks, width: 1280, height: 720 } });
  } finally {
    if (previousSelf === undefined) delete globalThis.self;
    else globalThis.self = previousSelf;
  }
  assert.equal(messages.find(message => message.error)?.error, undefined);
  assert.equal(messages.at(-1).model.count, 20);
  const progress = messages.filter(message => message.progress !== undefined).map(message => message.progress);
  assert.ok(progress.length >= 2);
  assert.equal(progress[0], 0);
  assert.equal(progress.at(-1), 1);
  assert.ok(progress.slice(0, -1).every((value, i) => value < 1 && (!i || value >= progress[i - 1])));
});

test("debug tracklets include discarded tracks and match the production retention order", async () => {
  const input = Array.from({ length: 7 }, (_, i) => ({
    time: i * 40,
    spots: [
      { x: 10, y: 10, contrast: 100, features: [1] },
      { x: 50, y: 10, contrast: 100, features: [1] },
      ...(i === 0 ? [{ x: 100, y: 10, contrast: 100, features: null }] : []),
    ],
  }));
  const tracker = new SpotTracker({ minSamples: 0 });
  const frames = input.map(frame => {
    tracker.update(frame.time, frame.spots);
    return { time: frame.time, spots: frame.spots.map(s => ({ x: s.x, y: s.y, described: !!s.features })) };
  });
  const tracks = debugTracklets(tracker, { minSamples: 2, maxTracks: 1 });
  const retained = await trackFrames(input, { analyze: frame => frame.spots, minSamples: 2, maxTracks: 1 });
  assert.equal(tracks.length, 3);
  assert.deepEqual(tracks.map(t => t.status), ["not decoded", "track limit", "too short"]);
  assert.deepEqual(tracks[0].track.samples, retained[0].samples);
  indexDebugFrames(frames, tracks);
  assert.equal(frames[0].spots[2].tracklet, tracks[2].id);
  assert.equal(frames[6].spots[0].tracklet, tracks[0].id);
});

test("debug tracklets mark non-repeating tracks rejected by the scan", async () => {
  const tracker = new SpotTracker({ minSamples: 0 });
  const input = Array.from({ length: 81 }, (_, i) => ({
    time: i * 100,
    spots: [{ x: 10, y: 10, features: [i < 40 ? 1 : -1] }],
  }));
  for (const frame of input) tracker.update(frame.time, frame.spots);
  assert.equal(debugTracklets(tracker)[0].status, "non-repeating");
  assert.equal((await trackFrames(input, { analyze: frame => frame.spots })).length, 0);
});

test("calibrates on verified repeating tracks when short clutter overwhelms the initial calibration", () => {
  const colors = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [.707, .707, 0], [.707, 0, .707]];
  let seed = 12345;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const tracks = [];
  for (let i = 0; i < 60; i++) {
    const samples = [];
    for (let time = 0; time < 2400; time += 20) {
      const color = colors[Math.floor(random() * colors.length)];
      samples.push({ time, x: i, y: 0, features: [...color, 0, ...color, ...color] });
    }
    tracks.push({ samples });
  }
  for (let index = 0; index < 10; index++) {
    const word = frameColors(index, 10), samples = [];
    for (let time = 0; time < 7000; time += 40) {
      const color = colors[word[Math.floor(time / 60) % word.length]];
      samples.push({ time, x: index, y: 0, features: [...color, 0, ...color, ...color] });
    }
    tracks.push({ samples });
  }
  const result = decodeTracks(tracks);
  assert.equal(result.count, 10);
  assert.equal(result.period, 60);
  assert.deepEqual([...new Set(result.tracks.map(t => t.index))].sort((a, b) => a - b),
    Array.from({ length: 10 }, (_, i) => i));
});

test("retains the configured number of tracks and supports an explicit override", async () => {
  const spots = Array.from({ length: 1001 }, (_, x) => ({ x: x * 20, y: 0, features: [1] }));
  const options = { minSamples: 1, analyze: () => spots };
  assert.equal((await trackFrames([{ time: 0 }], options)).length, Math.min(spots.length, MAX_RETAINED_TRACKS));
  assert.equal((await trackFrames([{ time: 0 }], { ...options, maxTracks: 600 })).length, 600);
});

test("does not reuse a track cache created without the configured spot separation", async () => {
  const oldKey = `recording:v${PIPELINE_VERSION}:${MAX_RETAINED_TRACKS}:30:${MAX_SPOTS_PER_FRAME}`;
  const entries = new Map([[oldKey, [{ samples: [] }]]]);
  const cache = {
    get: async key => entries.get(key),
    set: async (key, value) => entries.set(key, value),
  };
  assert.deepEqual(await scanMoving([], { cache, cacheKey: "recording" }), { count: 0, period: 0, tracks: [] });
  assert.ok(entries.has(`${oldKey}:${SPOT_SEPARATION}:${MIN_SPOT_CONTRAST}`));
});

test("does not reuse a track cache created without the configured spot contrast", async () => {
  const oldKey = `recording:v${PIPELINE_VERSION}:${MAX_RETAINED_TRACKS}:30:${MAX_SPOTS_PER_FRAME}:${SPOT_SEPARATION}`;
  const entries = new Map([[oldKey, [{ samples: [] }]]]);
  const cache = { get: async key => entries.get(key), set: async (key, value) => entries.set(key, value) };
  assert.deepEqual(await scanMoving([], { cache, cacheKey: "recording" }), { count: 0, period: 0, tracks: [] });
  assert.ok(entries.has(`${oldKey}:${MIN_SPOT_CONTRAST}`));
});
