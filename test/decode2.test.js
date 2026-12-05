import { test } from "node:test";
import assert from "node:assert/strict";
import { frameColors, wordSymbols } from "../web/code.js";
import { MAX_RETAINED_TRACKS, MAX_SPOTS_PER_FRAME, MIN_SPOT_CONTRAST, SPOT_SEPARATION, RETAINED_TRACKS_PER_LED } from "../web/config.js";
import { consensusCount, decodeIndex, decodeLikelihoods, hardAgreement, indexScores, kmeans, nullThreshold } from "../web/decode2.js";
import { decodeBudgetedTracks, decodeTracks, estimateTrackCount, PIPELINE_VERSION, retainDecodeCandidates, scanMoving, trackFrames } from "../web/scan.js";
import { SpotTracker } from "../web/track.js";
import { debugTracklets, indexDebugFrames } from "../web/debug-analysis.js";
import { solvePose } from "../web/pose-worker.js";

function evidence(index, count, weight = 10) {
  const likelihoods = frameColors(index, count).map(color => Array.from({ length: 5 }, (_, c) => c === color ? 0 : -weight));
  return { likelihoods, result: { index, accepted: true } };
}

function consensus(items) {
  return consensusCount(items.map(x => x.likelihoods), items.map(x => x.result));
}

test("k-means stops when assignments stabilize without changing the fitted model", () => {
  const points = [[0], [1], [2], [9], [10], [11]];
  const progress = [];
  const model = kmeans(points, 2, () => 0, 30, [[0], [11]], value => progress.push(value));
  assert.deepEqual(model, { centers: [[1], [10]], labels: [0, 0, 0, 1, 1, 1], inertia: 4 });
  assert.ok(progress.length < 30);
  assert.equal(progress.at(-1), 1);
});

test("k-means matches fixed-iteration fitting for varied points and empty clusters", () => {
  let seed = 42;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  for (let trial = 0; trial < 20; trial++) {
    const points = Array.from({ length: 60 }, () => Array.from({ length: 3 }, () => Math.floor(random() * 10)));
    let centers = [points[0], points[1], points[1], points[2]].map(point => [...point]);
    const initial = centers.map(center => [...center]);
    let labels, inertia;
    for (let it = 0; it < 30; it++) {
      inertia = 0;
      labels = points.map(point => {
        const distances = centers.map(center => point.reduce((sum, v, d) => sum + (v - center[d]) ** 2, 0));
        const best = distances.indexOf(Math.min(...distances));
        inertia += distances[best];
        return best;
      });
      centers = centers.map((center, j) => {
        const members = points.filter((_, i) => labels[i] === j);
        return members.length ? center.map((_, d) => members.reduce((sum, point) => sum + point[d], 0) / members.length) : center;
      });
    }
    assert.deepEqual(kmeans(points, 4, random, 30, initial), { centers, labels, inertia });
  }
});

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

test("index decoding matches exhaustive scores and preserves ties", () => {
  let seed = 12;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const cases = [
    Array.from({ length: 28 }, () => new Array(5).fill(0)),
    ...Array.from({ length: 12 }, () => Array.from({ length: 28 }, () => Array.from({ length: 5 }, () => -100 * random()))),
    ...Array.from({ length: 5 }, () => Array.from({ length: 28 }, () => Array.from({ length: 5 }, () => 10 * random() - 5))),
    ...Array.from({ length: 5 }, (_, i) => evidence(i * 19, 1000).likelihoods),
    ...Array.from({ length: 5 }, (_, i) => evidence(i * 19, 1000).likelihoods.map((slot, j) => j < 8 ? slot : [0, 0, 0, 0, 0])),
  ];
  for (const likelihoods of cases) for (const limit of [2, 20, 2001, 2048, 10000]) {
    const scores = indexScores(likelihoods, limit);
    const ranked = scores.map((score, value) => ({ score, value })).sort((a, b) => b.score - a.score);
    assert.deepEqual(decodeIndex(likelihoods, limit), {
      value: ranked[0].value, score: ranked[0].score, margin: ranked[0].score - ranked[1].score,
    });
  }
});

test("a confirmed count restricts subsequent scoring and recalculates its confidence threshold", () => {
  const likelihoods = Array.from({ length: 8 }, (_, index) => evidence(index, 20).likelihoods);
  const threshold = nullThreshold(likelihoods, { limit: 20 });
  const decoded = decodeLikelihoods(likelihoods, { knownCount: 20 });
  assert.equal(decoded.count, 20);
  assert.deepEqual(decoded.results, likelihoods.map(l => {
    const { value, margin } = decodeIndex(l, 20);
    return { index: value, margin, accepted: margin > threshold };
  }));
});

test("a conflicting or unconfirmed count falls back to unrestricted scoring", () => {
  const likelihoods = Array.from({ length: 8 }, (_, index) => evidence(index, 20).likelihoods);
  const unrestricted = decodeLikelihoods(likelihoods);
  const progress = [];
  assert.deepEqual(decodeLikelihoods(likelihoods, { knownCount: 3, onProgress: value => progress.push(value) }), unrestricted);
  assert.ok(progress.every((value, i) => value >= 0 && value <= 1 && (!i || value >= progress[i - 1])));
  assert.equal(progress.at(-1), 1);
  const unknown = likelihoods.map(l => l.map((slot, i) => i >= 20 ? [0, 0, 0, 0, 0] : slot));
  assert.deepEqual(decodeLikelihoods(unknown, { knownCount: 20 }), decodeLikelihoods(unknown));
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
  assert.equal(estimateTrackCount(tracks), 2001);
  assert.equal(estimateTrackCount([]), null);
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
  const tracks = Array.from({ length: 20 }, (_, id) => {
    const word = frameColors(id, 20);
    const x = (id % 5 - 2) * 0.3, y = (Math.floor(id / 5) - 2) * 0.25, z = 3 + (id * 7 % 9) * 0.1;
    return { id, samples: Array.from({ length: 240 }, (_, i) => {
      const time = i * 1000 / 60, color = colors[word[Math.floor(time / 60) % word.length]];
      return { time, x: 640 + 844.8 * (x - i * 0.008) / z, y: 360 + 844.8 * y / z,
        features: [...color, 0, ...color, ...color] };
    }) };
  });
  const messages = [], previousSelf = globalThis.self, previousWorker = globalThis.Worker;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  globalThis.self = { postMessage: message => messages.push(message) };
  Object.defineProperty(globalThis, "navigator", { value: { hardwareConcurrency: 2 }, configurable: true });
  globalThis.Worker = class {
    postMessage(message) {
      queueMicrotask(() => {
        try { this.onmessage({ data: solvePose(message) }); }
        catch (error) { this.onerror({ message: error.message }); }
      });
    }
    terminate() {}
  };
  try {
    await import("../web/solve-worker.js");
    await globalThis.self.onmessage({ data: { tracks, width: 1280, height: 720 } });
  } finally {
    if (previousSelf === undefined) delete globalThis.self;
    else globalThis.self = previousSelf;
    if (previousWorker === undefined) delete globalThis.Worker;
    else globalThis.Worker = previousWorker;
    if (previousNavigator) Object.defineProperty(globalThis, "navigator", previousNavigator);
    else delete globalThis.navigator;
  }
  assert.equal(messages.find(message => message.error)?.error, undefined);
  assert.equal(messages.at(-1).model.count, 20);
  assert.notEqual(messages.at(-1).model.kind, "projection");
  assert.ok(messages.at(-1).model.cameras.length > 2 && messages.at(-1).model.cameras.length <= 31);
  const progress = messages.filter(message => message.progress !== undefined).map(message => message.progress);
  assert.ok(progress.length >= 2);
  assert.equal(progress[0], 0);
  assert.equal(progress.at(-1), 1);
  assert.ok(progress.slice(0, -1).every((value, i) => value < 1 && (!i || value >= progress[i - 1])));
  assert.ok(progress.slice(0, -1).every(value => Math.round(value * 100) < 100));
  const remaining = messages.findIndex(message => message.status === "Registering remaining viewpoints");
  assert.ok(remaining > 0);
  assert.ok(messages[remaining - 1].progress <= 0.65);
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

test("budgets decoding from the count, preserves live evidence and covers later viewpoints", () => {
  const tracks = Array.from({ length: 600 }, (_, id) => ({ id, samples: [{ time: id, features: [1] }] }));
  const evidence = [{ id: 376 }];
  const calls = [];
  const decode = (input, entries, options) => {
    calls.push({ input, entries, options });
    return { count: 50, tracks: [] };
  };
  decodeBudgetedTracks(tracks, evidence, { count: 50, decode });
  assert.equal(calls[0].input.length, 50 * RETAINED_TRACKS_PER_LED + 1);
  assert.ok(calls[0].input.includes(tracks[376]));
  assert.ok(calls[0].input.some(track => track.id > 550));
  assert.equal(calls.length, 1);
});

test("uses the current limit when the count is unknown or contradicted", () => {
  const tracks = Array.from({ length: 6000 }, (_, id) => ({ id, samples: [{ time: id }] }));
  assert.equal(retainDecodeCandidates(tracks, null).length, MAX_RETAINED_TRACKS);
  assert.equal(retainDecodeCandidates(tracks, 550).length, 550 * RETAINED_TRACKS_PER_LED);
  const calls = [];
  const decode = input => {
    calls.push(input);
    return { count: calls.length === 1 ? 51 : 50, tracks: [] };
  };
  decodeBudgetedTracks(tracks, [], { count: 50, decode });
  assert.equal(calls[0].length, 50 * RETAINED_TRACKS_PER_LED);
  assert.equal(calls[1].length, MAX_RETAINED_TRACKS);
  assert.deepEqual(calls[1], tracks.slice(0, MAX_RETAINED_TRACKS));
  calls.length = 0;
  decodeBudgetedTracks(tracks, [], { count: null, decode });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], tracks.slice(0, MAX_RETAINED_TRACKS));
});

test("scanMoving budgets cached tracks and reports their original source indices", async () => {
  const colors = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [.707, .707, 0], [.707, 0, .707]];
  const tracks = Array.from({ length: 40 }, (_, source) => {
    const word = frameColors(source % 3, 3);
    return { samples: Array.from({ length: 168 }, (_, i) => {
      const time = i * 30, color = colors[word[Math.floor(time / 60) % word.length]];
      return { time, x: source, y: 0, features: [...color, 0, ...color, ...color] };
    }) };
  });
  const decoded = [];
  let calibration;
  const result = await scanMoving([], { cacheKey: "cached", cache: { get: async () => tracks },
    onDecoded: (source, light) => decoded.push([source, light.index]),
    onCalibration: value => { calibration = value; } });
  assert.equal(result.count, 3);
  assert.equal(calibration.count, 3);
  assert.equal(decoded.length, 3 * RETAINED_TRACKS_PER_LED);
  assert.ok(decoded.every(([source, index]) => source % 3 === index));
  assert.ok(decoded.some(([source]) => source >= 30));
});

test("solve worker can estimate the count before the full decode", async () => {
  const colors = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [.707, .707, 0], [.707, 0, .707]];
  const tracks = Array.from({ length: 8 }, (_, index) => {
    const word = frameColors(index, 20);
    return { samples: Array.from({ length: 168 }, (_, i) => {
      const time = i * 30, color = colors[word[Math.floor(time / 60) % word.length]];
      return { time, features: [...color, 0, ...color, ...color] };
    }) };
  });
  const messages = [], previousSelf = globalThis.self;
  globalThis.self = { postMessage: message => messages.push(message) };
  try {
    await import("../web/solve-worker.js?count-probe");
    await globalThis.self.onmessage({ data: { type: "estimateCount", tracks } });
  } finally {
    if (previousSelf === undefined) delete globalThis.self;
    else globalThis.self = previousSelf;
  }
  assert.deepEqual(messages, [{ estimatedCount: 20 }]);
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
