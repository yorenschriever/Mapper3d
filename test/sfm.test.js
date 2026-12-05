import { test } from "node:test";
import assert from "node:assert/strict";
import { nodePosePool } from "../scripts/pose-pool.js";
import { PosePool } from "../web/pose-pool.js";
import { findStartingPair, reconstruct, reconstructParallel, reconstructSlamParallel, selectSlamKeyframes } from "../web/reconstruct.js";
import { bundleAdjust, reprojection } from "../web/sfm.js";

test("bundle adjustment handles sparse observations and keeps the reference camera fixed", () => {
  const focal = 800, cx = 640, cy = 360;
  const truth = Array.from({ length: 12 }, (_, i) => [(i % 4 - 1.5) * 0.3, (Math.floor(i / 4) - 1) * 0.25, 3 + (i % 5) * 0.13]);
  const actualCameras = Array.from({ length: 4 }, (_, i) => ({ r: [0, 0, 0], t: [-i * 0.15, i * 0.01, 0] }));
  const observations = [];
  actualCameras.forEach((camera, c) => truth.forEach((point, p) => {
    if (c && (p + c) % 3 === 0) return;
    observations.push({ c, p, x: cx + focal * (point[0] + camera.t[0]) / point[2],
      y: cy + focal * (point[1] + camera.t[1]) / point[2] });
  }));
  const cameras = actualCameras.map((camera, i) => ({ r: [...camera.r], t: camera.t.map(v => v + (i ? 0.01 : 0)) }));
  const points = truth.map(([x, y, z], i) => [x + 0.01 * (i % 2 ? 1 : -1), y - 0.01, z + 0.02]);
  const anchor = structuredClone(cameras[0]);
  const before = observations.reduce((sum, o) => sum + reprojection(cameras[o.c], focal, cx, cy, points[o.p], o).error ** 2, 0);
  const result = bundleAdjust(cameras, points, observations, focal, cx, cy, { iterations: 15 });
  const after = observations.reduce((sum, o) => sum + reprojection(cameras[o.c], focal, cx, cy, points[o.p], o).error ** 2, 0);
  assert.deepEqual(cameras[0], anchor);
  assert.equal(result.focal, focal);
  assert.ok(after < before * 0.01, `${before} -> ${after}`);
});

test("parallel starting poses produce the same reconstruction and reuse cached pairs", { timeout: 120000 }, async () => {
  const width = 1280, height = 720, focal = 0.66 * width;
  const points = Array.from({ length: 20 }, (_, i) => [(i % 5 - 2) * 0.3, (Math.floor(i / 5) - 2) * 0.25, 3 + (i * 7 % 9) * 0.1]);
  const frames = Array.from({ length: 24 }, (_, k) => ({
    time: k,
    observations: new Map(points.map(([x, y, z], id) => [id, [{
      x: width / 2 + focal * (x - k * 0.04) / z, y: height / 2 + focal * y / z, margin: 10,
    }]])),
  }));
  const pool = nodePosePool(2);
  try {
    assert.deepEqual(await reconstructParallel(frames, { width, height }, pool), reconstruct(frames, { width, height }));
    assert.deepEqual(await reconstructParallel(frames, { width, height, timings: {} }, pool), reconstruct(frames, { width, height }));
    const found = findStartingPair(frames, { width, height });
    assert.ok(found.pair);
    const initialPair = { timeA: frames[found.pair.a].time, timeB: frames[found.pair.b].time, relative: found.relative };
    const unusedPool = { map: () => { throw new Error("cached pair should not start workers"); } };
    assert.deepEqual(await reconstructParallel(frames, { width, height, initialPair }, unusedPool),
      reconstruct(frames, { width, height, initialPair }));
    await assert.rejects(reconstructParallel(frames, { width, height }, { map: async () => { throw new Error("worker failed"); } }),
      /worker failed/);
    const still = frames.map(frame => ({ ...frame, observations: frames[0].observations }));
    assert.deepEqual(await reconstructParallel(still, { width, height }, pool), reconstruct(still, { width, height }));
  } finally {
    pool.terminate();
  }
});

test("keyframe selection retains scarce LED observations", () => {
  const frames = Array.from({ length: 8 }, (_, time) => ({
    time, observations: new Map([[0, [{ x: time, y: 0, margin: 1 }]]]),
  }));
  frames[1].observations.set(1, [{ x: 1, y: 1, margin: 1 }]);
  frames[3].observations.set(1, [{ x: 3, y: 1, margin: 1 }]);
  const selected = selectSlamKeyframes(frames);
  assert.ok(selected.includes(frames[1]) && selected.includes(frames[3]));
  assert.ok(selected.length < frames.length);
  assert.ok(selectSlamKeyframes(frames, [5]).includes(frames[5]));
  assert.deepEqual(selectSlamKeyframes([]), []);
});

test("experimental keyframe reconstruction produces a 3D model and stage timings", { timeout: 120000 }, async () => {
  const width = 1280, height = 720, focal = 0.66 * width;
  const points = Array.from({ length: 20 }, (_, i) => [(i % 5 - 2) * 0.3, (Math.floor(i / 5) - 2) * 0.25, 3 + (i * 7 % 9) * 0.1]);
  const frames = Array.from({ length: 48 }, (_, k) => ({
    time: k,
    observations: new Map(points.map(([x, y, z], id) => [id, [{
      x: width / 2 + focal * (x - k * 0.04) / z, y: height / 2 + focal * y / z, margin: 10,
    }]])),
  }));
  const pool = nodePosePool(2), timings = {}, progress = [], stageStarts = new Map(), stageProgress = [];
  let stage;
  try {
    const model = await reconstructSlamParallel(frames, {
      width, height, timings,
      onStage: next => { stage = next; stageStarts.set(next, progress.at(-1) ?? 0); },
      onProgress: value => { progress.push(value); stageProgress.push({ stage, value }); },
    }, pool);
    assert.notEqual(model.kind, "projection");
    assert.equal(model.points.size, points.length);
    assert.ok(model.cameras.length >= 6 && model.cameras.length < frames.length);
    assert.ok(model.medianError < 1, `median reprojection error: ${model.medianError}`);
    assert.ok(stageStarts.get("Registering remaining viewpoints") <= 0.43);
    assert.ok(stageStarts.get("Finalizing the model") <= 0.91);
    assert.ok(stageProgress.filter(item => item.stage === "Registering remaining viewpoints").every(item => item.value <= 0.91));
    assert.ok(progress.every((value, i) => !i || value >= progress[i - 1]));
    assert.equal(progress.at(-1), 1);
    for (const stage of ["keyframeSelection", "preparation", "initialization", "registration", "mappingTriangulation", "finalTriangulation", "localBundleAdjustment", "bundleAdjustment"]) {
      assert.ok(Number.isFinite(timings[stage]) && timings[stage] >= 0, stage);
    }
    const still = frames.map(frame => ({ ...frame, observations: frames[0].observations }));
    const fallback = await reconstructSlamParallel(still, { width, height }, pool);
    assert.equal(fallback.kind, "projection");
    assert.equal(fallback.points.size, points.length);
  } finally {
    pool.terminate();
  }
});

test("keyframe initialization failure retries all views before projecting", async () => {
  const ids = [[0, 1], [], [2, 3], [0, 1, 2, 3], [0, 1], [], [2, 3], [], []];
  const frames = ids.map((visible, time) => ({
    time, observations: new Map(visible.map(id => [id, [{ x: 100 + id * 20, y: 100, margin: 1 }]])),
  }));
  const stages = [], progress = [];
  const model = await reconstructSlamParallel(frames, {
    width: 1280, height: 720, onStage: stage => stages.push(stage), onProgress: value => progress.push(value),
  }, { map: async () => { throw new Error("no pose jobs expected"); } });
  assert.equal(model.kind, "projection");
  assert.equal(model.points.size, 4);
  assert.ok(stages.includes("Retrying reconstruction with all viewpoints"));
  assert.equal(progress.at(-1), 1);
  assert.ok(progress.every((value, i) => !i || value >= progress[i - 1]));
});

test("full-frame retry recovers a starting pair missed by the keyframe search", async () => {
  const width = 1280, height = 720, focal = 0.66 * width;
  const points = Array.from({ length: 20 }, (_, i) => [(i % 5 - 2) * 0.3, (Math.floor(i / 5) - 2) * 0.25, 3 + (i * 7 % 9) * 0.1]);
  const frames = Array.from({ length: 24 }, (_, k) => ({
    time: k,
    observations: new Map(points.map(([x, y, z], id) => [id, [{
      x: width / 2 + focal * (x - (k % 4 === 2 ? k * 0.04 : 0)) / z,
      y: height / 2 + focal * y / z, margin: 10,
    }]])),
  }));
  const pool = nodePosePool(2), stages = [], progress = [], stageStarts = new Map(), stageProgress = [];
  let stage;
  try {
    const model = await reconstructSlamParallel(frames, {
      width, height,
      onStage: next => { stage = next; stages.push(next); stageStarts.set(next, progress.at(-1) ?? 0); },
      onProgress: value => { progress.push(value); stageProgress.push({ stage, value }); },
    }, pool);
    assert.ok(stages.includes("Retrying reconstruction with all viewpoints"));
    assert.notEqual(model.kind, "projection");
    assert.equal(model.points.size, points.length);
    assert.ok(stageStarts.get("Retrying reconstruction with all viewpoints") <= 0.1);
    assert.ok(stageStarts.get("Registering remaining viewpoints") <= 0.5);
    assert.ok(stageProgress.filter(item => item.stage === "Registering remaining viewpoints").every(item => item.value <= 0.92));
    assert.equal(progress.at(-1), 1);
    assert.ok(progress.every((value, i) => !i || value >= progress[i - 1]));
  } finally {
    pool.terminate();
  }
});

test("pose pool rejects failed jobs and cannot hang after termination", async () => {
  let onError, terminated = false;
  const pool = new PosePool(() => ({
    onMessage: () => {},
    onError: handler => { onError = handler; },
    post: () => queueMicrotask(() => onError(new Error("worker failed"))),
    terminate: () => { terminated = true; },
  }), 1);
  await assert.rejects(pool.map([{}]), /worker failed/);
  pool.terminate();
  assert.ok(terminated);
  await assert.rejects(pool.map([{}]), /worker failed/);
});
