import { test } from "node:test";
import assert from "node:assert/strict";
import { nodePosePool } from "../scripts/pose-pool.js";
import { PosePool } from "../web/pose-pool.js";
import { findStartingPair, reconstruct, reconstructParallel } from "../web/reconstruct.js";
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
