import { test } from "node:test";
import assert from "node:assert/strict";
import { frameColors } from "../web/code.js";
import { DIAGNOSIS_DELAY, GUIDANCE_CYCLE, LIVE_WINDOW, LiveTrackQueue, guidanceMessage, liveSnapshot, updateLiveEvidence, updateLiveFeedback, waitForLiveCheck } from "../web/live-guidance.js";
import { analyzeLive, createLiveAnalyzer } from "../web/live-feedback-worker.js";
import { findStartingPair, framesFromTracks, reconstruct } from "../web/reconstruct.js";
import { analyzeFrame } from "../web/analyze.js";
import { LiveGuidance } from "../web/ui/camera-screen.js";
import { SpotTracker } from "../web/track.js";
import { decodeCalibratedTracks, decodeTracks, decodeWithLiveEvidence, retainLiveTracks } from "../web/scan.js";

const queueTrack = id => ({ id, describedCount: 110,
  samples: Array.from({ length: 110 }, (_, i) => ({ time: i * 40, features: [Math.sin(i * 40 * Math.PI * 2 / 3360)] })) });

test("guidance waits three analyzed cycles plus half a second, then gives evidence-based hints", () => {
  assert.equal(DIAGNOSIS_DELAY, 3 * GUIDANCE_CYCLE + 500);
  const live = { duration: DIAGNOSIS_DELAY - 1, candidates: 8, colorful: 1, clipped: 6, lag: 0 };
  assert.match(guidanceMessage(live).instruction, /Hold still/);
  live.duration = DIAGNOSIS_DELAY;
  assert.match(guidanceMessage(live).detail, /clipped/);
  assert.match(guidanceMessage({ ...live, candidates: 0, clipped: 0 }).detail, /Few bright spots/);
  assert.match(guidanceMessage({ ...live, candidates: 8, clipped: 0 }).detail, /lack clear colors/);
  assert.match(guidanceMessage({ ...live, moving: true }).detail, /moving too much/);
  assert.match(guidanceMessage({ ...live, error: "failed" }).instruction, /unavailable/);
});

test("one complete cycle can decode the count across an arbitrary cycle boundary", () => {
  const colors = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [.707, .707, 0], [.707, 0, .707]];
  for (const phase of [0, 1733]) {
    const tracks = Array.from({ length: 8 }, (_, id) => {
      const word = frameColors(id, 20);
      const samples = Array.from({ length: 102 }, (_, i) => {
        const time = i * 1000 / 60, color = colors[word[Math.floor((time + phase) / 60) % word.length]];
        return { time, x: id * 20, y: 100, features: [...color, 0, ...color, ...color] };
      });
      return { id, samples, describedCount: samples.length };
    });
    const queue = new LiveTrackQueue();
    queue.observe(tracks.map(track => ({ ...track, samples: track.samples.slice(0, -1) })));
    assert.equal(queue.pending.size, 0);
    queue.observe(tracks);
    const snapshot = liveSnapshot(queue.take(), { preferRepeating: true });
    assert.equal(snapshot.length, tracks.length);
    assert.equal(snapshot[0].samples.filter(sample => sample.features).length, tracks[0].samples.length);
    const result = analyzeLive({ tracks: snapshot, width: 1280, height: 720, snapshotTime: tracks[0].samples.at(-1).time });
    assert.equal(result.count, 20);
    assert.equal(result.identified, 8);
  }
});

test("guidance requires a visual starting pair, even when motion is available", () => {
  const live = { count: 20, duration: 15000, time: 15000, snapshotTime: 15000, viewpoint: false, lag: 0 };
  assert.match(guidanceMessage(live).instruction, /sideways/);
  assert.match(guidanceMessage(live, true).instruction, /slowly/);
  assert.match(guidanceMessage({ ...live, viewpoint: true }).instruction, /sideways/);
  assert.match(guidanceMessage({ ...live, viewpoint: true }, true).instruction, /slowly/);
});

test("live snapshots retain bounded samples without changing final tracks", () => {
  const samples = Array.from({ length: 2000 }, (_, i) => ({ time: i * 40, features: [1] }));
  const tracks = [{ samples }, { samples }];
  const result = liveSnapshot(tracks, { maxTracks: 1 });
  assert.equal(result.length, 1);
  assert.ok(result[0].samples.length <= 600);
  assert.ok(result[0].samples.filter(sample => sample.features).length <= 300);
  assert.ok(result[0].samples[0].time >= samples.at(-1).time - LIVE_WINDOW);
  assert.equal(tracks[0].samples.length, 2000);
});

test("changed tracks remain queued fairly while a check is in flight", () => {
  const queue = new LiveTrackQueue();
  const tracks = Array.from({ length: 3 }, (_, id) => queueTrack(id));
  queue.observe(tracks);
  assert.deepEqual(queue.take(1), [tracks[0]]);
  queue.observe([tracks[0], tracks[1]]);
  assert.deepEqual(queue.take(3), [tracks[1], tracks[2], tracks[0]]);
  const tracker = new SpotTracker();
  const first = tracker.update(0, [{ x: 1, y: 1, features: [1] }])[0];
  const next = tracker.update(33, [{ x: 2, y: 1, features: [1] }])[0];
  assert.equal(first.id, next.id);
  assert.equal(next.describedCount, 2);
});

test("the first check prioritizes changing colors without discarding waiting tracks", () => {
  const queue = new LiveTrackQueue();
  const moving = queueTrack(1), still = queueTrack(0);
  moving.samples = moving.samples.slice(0, 85);
  still.samples = still.samples.slice(0, 85).map(sample => ({ ...sample, features: [1] }));
  queue.observe([still, moving]);
  assert.deepEqual(queue.take(1, { preferChanging: true }), [moving]);
  assert.deepEqual(queue.take(), [still]);
});

test("unchanged rejected tracks wait for new data or a changed calibration", () => {
  const queue = new LiveTrackQueue();
  const tracks = Array.from({ length: 300 }, (_, id) => queueTrack(id));
  queue.observe(tracks);
  const batch = queue.take(128);
  queue.observe([batch[0]]);
  queue.defer(batch);
  assert.equal(queue.pending.size, 173);
  assert.equal(queue.deferred.size, 127);
  assert.equal(queue.take(300).at(-1), batch[0]);
  assert.equal(queue.take().length, 0);
  queue.observe([batch[1]]);
  assert.equal(queue.take().length, 0);
  batch[1].samples.push(...Array.from({ length: 85 }, (_, i) => {
    const time = 4400 + i * 40;
    return { time, features: [Math.sin(time * Math.PI * 2 / 3360)] };
  }));
  queue.observe([batch[1]]);
  assert.deepEqual(queue.take(), [batch[1]]);
  queue.reconsider();
  assert.equal(queue.take(300).length, 126);
  assert.equal(queue.deferred.size, 0);
});

test("the queue waits for repeating evidence instead of filling with non-repeating clutter", () => {
  const queue = new LiveTrackQueue(), track = queueTrack(1);
  const samples = track.samples;
  track.samples = samples.slice(0, 80);
  queue.observe([track]);
  assert.equal(queue.pending.size, 0);
  track.samples = samples.map((sample, i) => ({ ...sample, features: [i / samples.length] }));
  queue.observe([track]);
  assert.equal(queue.pending.size, 0);
  assert.equal(queue.deferred.size, 1);
  track.samples = Array.from({ length: 220 }, (_, i) => {
    const time = i * 40;
    return { time, features: [Math.sin(time * Math.PI * 2 / 3360)] };
  });
  queue.observe([track]);
  assert.equal(queue.take()[0], track);
});

test("the initial preview prioritizes reliably repeating tracks over short clutter", () => {
  const repeating = Array.from({ length: 3 }, () => ({
    samples: Array.from({ length: 180 }, (_, i) => ({ time: i * 40, features: [Math.sin(i * 40 * Math.PI * 2 / 3360)] })),
  }));
  const short = { samples: Array.from({ length: 50 }, (_, i) => ({ time: i * 40, features: [i] })) };
  assert.equal(liveSnapshot([short, ...repeating], { preferRepeating: true }).length, 3);
  assert.equal(liveSnapshot([short], { preferRepeating: true }).length, 1);
});

test("live guidance displays distinct ID progress and a provisional 3D check", () => {
  const live = { count: 20, identified: 8, time: 4000, snapshotTime: 3000, viewpoint: true, checkedAt: 3500, metrics: {} };
  const panel = LiveGuidance({ live, motion: "denied" });
  const children = panel.props.children.flat().filter(Boolean);
  const bar = children.find(child => child.props.role === "progressbar");
  assert.equal(bar.props["aria-valuenow"], 8);
  assert.equal(bar.props["aria-valuemax"], 20);
  assert.equal(bar.props.children.props.style.width, "40%");
  assert.match(children[0].props.children, /sideways/);
  assert.ok(children.some(child => /✓.*3D attempt/.test(child.props.children)));
  assert.ok(children.some(child => /permission denied/.test(child.props.children)));
  assert.ok(!children.some(child => child.type === "details" || /Last checked/.test(child.props.children)));
  assert.doesNotMatch(panel.props.class, /complete/);
  const complete = LiveGuidance({ live: { ...live, identified: 20 }, fastMotion: true });
  assert.match(complete.props.class, /complete/);
  const completeChildren = complete.props.children.flat().filter(Boolean);
  assert.match(completeChildren[0].props.children, /slowly/);
  assert.ok(completeChildren.some(child => /✓.*3D attempt/.test(child.props.children)));
  assert.doesNotMatch(LiveGuidance({ live: { ...live, identified: 20, error: "failed" } }).props.class, /complete/);
  assert.ok(!LiveGuidance({ live: null }).props.children.flat().filter(Boolean).some(child => child.props.role === "progressbar"));
});

test("an inconclusive live check keeps the previous estimate and shows a warning", () => {
  const first = updateLiveFeedback({ time: 20000 }, { count: 20, identified: 8, snapshotTime: 1000 }, 20000);
  const text = live => LiveGuidance({ live }).props.children.flat().filter(Boolean)
    .map(child => Array.isArray(child.props.children) ? child.props.children.join("") : child.props.children);
  const second = updateLiveFeedback(first, { count: 20, identified: 10, snapshotTime: 21000 }, 40000);
  assert.equal(second.checkedAt, 40000);
  assert.equal(second.identified, 10);

  const unknown = updateLiveFeedback(second, { count: null, identified: 0, snapshotTime: 41000 }, 60000);
  assert.equal(unknown.checkedAt, 60000);
  assert.ok(text(unknown).includes("The last check could not update the estimate."));
  assert.equal(unknown.identified, 10);
  assert.equal(unknown.snapshotTime, 21000);
});

test("live evidence retains earlier decoded ranges when an identity or count changes", () => {
  const saved = new Map();
  const result = { count: 50, evidence: [{ id: 5, index: 4, start: 0, end: 100 }] };
  updateLiveEvidence(saved, result);
  updateLiveEvidence(saved, result);
  updateLiveEvidence(saved, { ...result, evidence: [{ id: 5, index: 4, start: 80, end: 200 }] });
  assert.deepEqual([...saved.values()][0], { id: 5, index: 4, count: 50, ranges: [{ start: 0, end: 100 }, { start: 80, end: 200 }] });
  updateLiveEvidence(saved, { count: 50, evidence: [{ id: 5, index: 8, start: 200, end: 300 }] });
  updateLiveEvidence(saved, { count: 20, evidence: [{ id: 5, index: 4, start: 300, end: 400 }] });
  assert.equal(saved.size, 3);
});

test("stopping waits for an in-flight live check, and cancellation interrupts the wait", async () => {
  let finish, done = false;
  const job = new Promise(resolve => { finish = resolve; });
  const waiting = waitForLiveCheck(job).then(() => { done = true; });
  await Promise.resolve();
  assert.equal(done, false);
  finish();
  await waiting;
  assert.equal(done, true);
  const cancel = new AbortController();
  const interrupted = waitForLiveCheck(new Promise(() => {}), cancel.signal);
  cancel.abort();
  await assert.rejects(interrupted, /Cancelled/);
});

test("final selection preserves live tracklets dropped by the repeat filter or track cap", () => {
  const kept = { id: 1 }, dropped = { id: 2 };
  const result = retainLiveTracks([kept], [kept, dropped], [{ id: 2 }]);
  assert.deepEqual(result, [kept, dropped]);
  assert.throws(() => retainLiveTracks([], [kept], [{ id: 2 }]), /missing from the final capture/);
});

test("final decoding recovers only live intervals independently confirmed with the same count and ID", () => {
  const tracks = [1, 2, 3, 4].map(id => ({ id, samples: [0, 1, 2, 3].map(time => ({ time, features: [id] })) }));
  const evidence = tracks.map(({ id }) => ({ id, index: id, count: 50,
    ranges: [{ start: 0, end: 2 }, { start: 1, end: 3 }] }));
  const decode = (input, { onDecoded, onProgress }) => {
    onProgress?.(0.5);
    onProgress?.(1);
    if (input === tracks) {
      onDecoded(0, { index: 9, margin: 3 });
      return { count: 50, period: 60, tracks: [{ index: 9, margin: 3, samples: tracks[0].samples }] };
    }
    const result = input.map((track, source) => {
      const index = track.id === 3 ? 17 : track.id;
      onDecoded(source, { index, margin: 4 });
      return { index, margin: 4, samples: track.samples };
    });
    return { count: 50, period: 60, tracks: result };
  };
  const progress = [];
  const result = decodeWithLiveEvidence(tracks, evidence, { decode, onProgress: value => progress.push(value) });
  assert.deepEqual(result.tracks.map(track => track.index), [9, 2, 4]);
  assert.deepEqual(progress, [0.4, 0.8, 0.9, 1, 1]);
  assert.deepEqual(result.tracks[1].samples.map(sample => sample.time), [0, 1, 2, 3]);
  const wrongCount = (input, options) => {
    const result = decode(input, options);
    if (input !== tracks) result.count = 49;
    return result;
  };
  assert.deepEqual(decodeWithLiveEvidence(tracks, evidence, { decode: wrongCount }).tracks.map(track => track.index), [9]);
});

test("overlapping live intervals with conflicting IDs do not share observations", () => {
  const tracks = [{ id: 2, samples: [0, 1, 2, 3].map(time => ({ time, features: [1] })) }];
  const evidence = [{ id: 2, index: 2, count: 50, ranges: [{ start: 0, end: 2 }] },
    { id: 2, index: 8, count: 50, ranges: [{ start: 1, end: 3 }] }];
  const decode = (input, { onDecoded }) => {
    if (input === tracks) return { count: 50, period: 60, tracks: [] };
    return { count: 50, period: 60, tracks: input.map((track, i) => {
      onDecoded(i, { index: track.expected, margin: 4 });
      return { index: track.expected, margin: 4, samples: track.samples };
    }) };
  };
  const result = decodeWithLiveEvidence(tracks, evidence, { decode });
  assert.deepEqual(result.tracks.map(track => [track.index, track.samples.map(sample => sample.time)]), [[2, [0]], [8, [3]]]);
});

test("full-sample verification can recover 50 live IDs when the full-track pass finds only 14", () => {
  const colors = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [.707, .707, 0], [.707, 0, .707]];
  const tracks = Array.from({ length: 50 }, (_, id) => {
    const word = frameColors(id, 50);
    return { id, samples: Array.from({ length: 300 }, (_, i) => {
      const time = i * 1000 / 60, color = colors[word[Math.floor(time / 60) % word.length]];
      return { time, x: id * 10, y: i, features: [...color, 0, ...color, ...color] };
    }) };
  });
  const evidence = tracks.map(track => ({ id: track.id, index: track.id, count: 50, ranges: [{ start: 0, end: 9867 }] }));
  const decode = (input, options) => {
    if (input !== tracks) return decodeTracks(input, options);
    return { count: 50, period: 60, tracks: tracks.slice(0, 14).map((track, i) => {
      options.onDecoded(i, { index: track.id, margin: 10 });
      return { index: track.id, margin: 10, samples: track.samples };
    }) };
  };
  const result = decodeWithLiveEvidence(tracks, evidence, { decode });
  assert.deepEqual([...new Set(result.tracks.map(track => track.index))].sort((a, b) => a - b),
    Array.from({ length: 50 }, (_, i) => i));
});

test("clipping diagnostics do not change spot detection or color descriptors", () => {
  const width = 64, height = 64, data = new Uint8ClampedArray(width * height * 4);
  for (let y = 28; y <= 36; y++) for (let x = 28; x <= 36; x++) {
    const i = (y * width + x) * 4;
    data[i] = data[i + 1] = data[i + 2] = 255;
  }
  const image = { width, height, data };
  const normal = analyzeFrame(image), guided = analyzeFrame(image, { guidance: true });
  assert.ok(guided.some(spot => spot.clipped));
  assert.deepEqual(guided.map(({ clipped, ...spot }) => spot), normal);
});

test("live decoding counts unique IDs rather than duplicate tracklets", () => {
  const colors = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [.707, .707, 0], [.707, 0, .707]];
  const tracks = Array.from({ length: 8 }, (_, index) => {
    const word = frameColors(index, 20);
    return { samples: Array.from({ length: 300 }, (_, i) => {
      const time = i * 1000 / 60, color = colors[word[Math.floor(time / 60) % word.length]];
      return { time, x: index * 10, y: 100, features: [...color, 0, ...color, ...color] };
    }) };
  });
  tracks.push(tracks[0]);
  const result = analyzeLive({ tracks, width: 1280, height: 720, snapshotTime: 9870 });
  assert.equal(result.count, 20);
  assert.equal(result.identified, 8);
  assert.equal(result.viewpoint, false);
  let calibration;
  decodeTracks(tracks, { onCalibration: value => { calibration = value; } });
  const cached = decodeCalibratedTracks(tracks, { calibration });
  assert.equal(cached.count, 20);
  assert.equal(new Set(cached.tracks.map(track => track.index)).size, 8);
  const retained = tracks.slice(0, 8).map((track, id) => ({ ...track, id }));
  const evidence = retained.map(track => ({ id: track.id, index: track.id, count: 20,
    ranges: [{ start: 0, end: 9870 }] }));
  const decode = (input, options) => input === retained ? { count: 20, period: 60, tracks: [] } : decodeTracks(input, options);
  const recovered = decodeWithLiveEvidence(retained, evidence, { decode });
  assert.deepEqual(recovered.tracks.map(track => track.index).sort((a, b) => a - b), retained.map(track => track.id));
  assert.equal(recovered.tracks[0].samples.length, retained[0].samples.length);
});

test("live analyzer reuses IDs and viewpoints, and invalidates a changed ID", () => {
  let decodeCalls = 0, pairCalls = 0, changedId = false;
  const decode = (tracks, options) => {
    decodeCalls++;
    const result = tracks.map((track, i) => {
      const index = track.id === 0 && changedId ? 7 : track.id;
      options.onDecoded(i, { index, margin: 10 });
      return { index, margin: 10, samples: track.samples };
    });
    return { count: 20, tracks: result };
  };
  const findPair = () => {
    pairCalls++;
    return { pair: { a: 0, b: 1 }, relative: { R: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [1, 0, 0], ids: [0, 1, 2, 3, 4, 5] } };
  };
  const analyzer = createLiveAnalyzer({ decode, findPair });
  const tracks = Array.from({ length: 6 }, (_, id) => ({
    id, samples: Array.from({ length: 40 }, (_, i) => ({ time: i * 30, x: id * 20, y: i, features: [1] })),
  }));
  const run = snapshotTime => analyzer({ tracks, width: 1280, height: 720, snapshotTime });
  const first = run(1200);
  assert.equal(first.identified, 6);
  assert.equal(first.viewpoint, true);
  assert.deepEqual(first.retryIds, []);
  const second = run(4500);
  assert.equal(decodeCalls, 1);
  assert.equal(pairCalls, 1);
  assert.equal(second.metrics.reusedPair, true);
  changedId = true;
  const third = run(20000);
  assert.equal(decodeCalls, 2);
  assert.equal(pairCalls, 2);
  assert.equal(third.metrics.reusedPair, false);
  assert.equal(third.identified, 6);
});

test("live analyzer reuses calibration for new tracks and retries unconfirmed batches", () => {
  let fullCalls = 0, cachedCalls = 0, fail = false;
  const results = (tracks, options) => {
    if (fail) return { count: null, tracks: [] };
    const decoded = tracks.map((track, i) => {
      options.onDecoded(i, { index: track.id, margin: 10 });
      return { index: track.id, margin: 10, samples: track.samples };
    });
    return { count: 20, tracks: decoded };
  };
  const decode = (tracks, options) => {
    fullCalls++;
    options.onCalibration({ count: 20, rotation: 0, classifier: {} });
    return results(tracks, options);
  };
  const decodeCached = (tracks, options) => { cachedCalls++; return results(tracks, options); };
  const analyzer = createLiveAnalyzer({ decode, decodeCached });
  const track = id => ({ id, samples: Array.from({ length: 40 }, (_, i) => ({ time: i * 30, x: id, y: i, features: [1] })) });
  assert.equal(analyzer({ tracks: [track(0), track(1)], snapshotTime: 1200 }).identified, 2);
  const second = analyzer({ tracks: [track(2)], snapshotTime: 4500 });
  assert.equal(second.identified, 3);
  assert.equal(second.metrics.cachedCalibration, true);
  assert.equal(fullCalls, 1);
  assert.equal(cachedCalls, 1);
  fail = true;
  const third = analyzer({ tracks: [track(3)], snapshotTime: 8000 });
  assert.equal(third.count, null);
  assert.equal(third.identified, 3);
  assert.deepEqual(third.retryIds, [3]);
});

test("an inconclusive recheck keeps an earlier identified ID but retries the track", () => {
  let accept = true;
  const decode = (tracks, options) => {
    if (accept) options.onDecoded(0, { index: 4, margin: 10 });
    return { count: 20, tracks: [] };
  };
  const analyzer = createLiveAnalyzer({ decode });
  const track = { id: 1, samples: Array.from({ length: 40 }, (_, i) => ({ time: i * 30, x: i, y: i, features: [1] })) };
  assert.equal(analyzer({ tracks: [track], snapshotTime: 1200 }).identified, 1);
  accept = false;
  const result = analyzer({ tracks: [track], snapshotTime: 20000 });
  assert.equal(result.identified, 1);
  assert.deepEqual(result.retryIds, [1]);
});

test("the identified history reconciles overlapping conflicts and separates LED counts", () => {
  let index = 3, total = 20;
  const decode = (tracks, options) => {
    options.onDecoded(0, { index, margin: 10 });
    return { count: total, tracks: [] };
  };
  const analyzer = createLiveAnalyzer({ decode });
  const run = (start, end) => analyzer({ tracks: [{ id: 1, samples: [
    { time: start, x: 0, y: 0, features: [1] }, { time: end, x: 1, y: 0, features: [1] },
  ] }], snapshotTime: end + 20000 });
  assert.equal(run(0, 1000).identified, 1);
  index = 5;
  assert.equal(run(2000, 3000).identified, 2);
  index = 7;
  assert.equal(run(0, 1000).identified, 2);
  index = 5;
  assert.equal(run(0, 1000).identified, 1);
  total = 10;
  index = 2;
  assert.equal(run(4000, 5000).identified, 1);
  total = 20;
  index = 8;
  assert.equal(run(4000, 5000).identified, 2);
});

test("recalibrating the cycle clock does not forget previously identified lights", () => {
  let rotation = 0;
  const decode = (tracks, options) => {
    options.onCalibration({ count: 20, rotation, classifier: {} });
    tracks.forEach((track, i) => {
      if (!rotation || track.id === 0) options.onDecoded(i, { index: track.id, margin: 10 });
    });
    return { count: 20, tracks: [] };
  };
  const analyzer = createLiveAnalyzer({ decode });
  const track = (id, end) => ({ id, samples: [{ time: end - 1000, x: id, y: 0, features: [1] },
    { time: end, x: id, y: 0, features: [1] }] });
  assert.equal(analyzer({ tracks: [track(0, 1000), track(1, 1000)], snapshotTime: 1000 }).identified, 2);
  rotation = 1;
  const result = analyzer({ tracks: [track(0, 22000)], snapshotTime: 22000 });
  assert.equal(result.identified, 2);
  assert.equal(result.evidence.length, 1);
});

test("a conflicting track does not remove an ID supported by another track", () => {
  const indices = new Map([[0, 3], [1, 3]]);
  const decode = (tracks, options) => {
    tracks.forEach((track, i) => options.onDecoded(i, { index: indices.get(track.id), margin: 10 }));
    return { count: 20, tracks: [] };
  };
  const analyzer = createLiveAnalyzer({ decode });
  const track = id => ({ id, samples: [{ time: 0, x: id, y: 0, features: [1] },
    { time: 1000, x: id, y: 0, features: [1] }] });
  assert.equal(analyzer({ tracks: [track(0), track(1)], snapshotTime: 1000 }).identified, 1);
  indices.set(0, 4);
  assert.equal(analyzer({ tracks: [track(0)], snapshotTime: 20000 }).identified, 2);
  indices.set(1, 4);
  assert.equal(analyzer({ tracks: [track(1)], snapshotTime: 40000 }).identified, 1);
});

test("evicting old tracklets from the live cache does not reduce identified IDs", () => {
  const decode = (tracks, options) => {
    tracks.forEach((track, i) => options.onDecoded(i, { index: track.id, margin: 10 }));
    return { count: 5000, tracks: [] };
  };
  const analyzer = createLiveAnalyzer({ decode, findPair: () => ({ pair: null }) });
  const tracks = Array.from({ length: 4097 }, (_, id) => ({ id, samples: [{ time: 0, x: id, y: 0, features: [1] }] }));
  const first = analyzer({ tracks: tracks.slice(0, 4096), width: 1280, height: 720, snapshotTime: 0 });
  const next = analyzer({ tracks: tracks.slice(4096), width: 1280, height: 720, snapshotTime: 1 });
  assert.equal(first.identified, 4096);
  assert.equal(next.identified, 4097);
});

test("viewpoint check shares reconstruction's geometry test and rejects pure rotation", () => {
  const width = 1280, height = 720, focal = 0.66 * width;
  const points = Array.from({ length: 20 }, (_, i) => [(i % 5 - 2) * 0.3, (Math.floor(i / 5) - 2) * 0.25, 3 + (i * 7 % 9) * 0.1]);
  const makeFrames = rotation => Array.from({ length: 24 }, (_, k) => ({
    time: k,
    observations: new Map(points.map(([x, y, z], id) => {
      const angle = rotation ? k * 0.01 : 0;
      const X = Math.cos(angle) * x + Math.sin(angle) * z - (rotation ? 0 : k * 0.04);
      const Z = -Math.sin(angle) * x + Math.cos(angle) * z;
      return [id, [{ x: width / 2 + focal * X / Z, y: height / 2 + focal * y / Z, margin: 10 }]];
    })),
  }));
  const rotated = makeFrames(true), translated = makeFrames(false);
  assert.equal(findStartingPair(rotated, { width, height }).pair, null);
  assert.equal(reconstruct(rotated, { width, height }).kind, "projection");
  const found = findStartingPair(translated, { width, height });
  assert.ok(found.pair);
  const cached = { timeA: translated[found.pair.a].time, timeB: translated[found.pair.b].time, relative: found.relative };
  const logs = [];
  reconstruct(translated, { width, height, initialPair: cached, log: message => logs.push(message) });
  assert.ok(logs.includes("using validated live starting pair"));
  const bad = { ...cached, relative: { ...cached.relative, t: [0, 0, 0] } };
  const fallbackLogs = [];
  reconstruct(translated, { width, height, initialPair: bad, log: message => fallbackLogs.push(message) });
  assert.ok(!fallbackLogs.includes("using validated live starting pair"));
  assert.ok(fallbackLogs.some(message => message.startsWith("initial pair frames")));
});

test("final frame selection includes cached viewpoint times", () => {
  const tracks = [{ index: 0, margin: 1, samples: Array.from({ length: 8 }, (_, time) => ({ time, x: time, y: 0 })) }];
  assert.deepEqual(framesFromTracks(tracks, 4, [3]).map(frame => frame.time), [0, 3, 4]);
});
