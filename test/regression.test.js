import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { nodePool } from "../scripts/node-pool.js";
import { nodePosePool } from "../scripts/pose-pool.js";
import { PERIOD_MS } from "../web/code.js";
import { MAX_BUNDLE_POINTS, MAX_RETAINED_TRACKS, MAX_SPOTS_PER_FRAME, MIN_SPOT_CONTRAST, SPOT_SEPARATION, RETAINED_TRACKS_PER_LED } from "../web/config.js";
import { decodeBudgetedTracks, estimateTrackCount, retainDecodeCandidates, trackFrames } from "../web/scan.js";
import { framesFromTracks, modelToJson, reconstructParallel, reconstructSlamParallel } from "../web/reconstruct.js";
import { reprojection } from "../web/sfm.js";
import { toXmodel } from "../web/ui/export.js";
import cases from "./regression-tests.js";

function probeVideo(file) {
  const probe = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries",
    "stream=width,height:stream_side_data=rotation:frame=best_effort_timestamp_time", "-of", "json", file],
  { encoding: "utf8", maxBuffer: 1e8 }));
  const stream = probe.streams[0];
  assert.ok(stream, "video stream is present");
  const rotation = ((stream.side_data_list?.find(side => side.rotation !== undefined)?.rotation ?? 0) % 360 + 360) % 360;
  assert.ok([0, 90, 180, 270].includes(rotation), `unsupported rotation ${rotation}`);
  const width = rotation % 180 ? stream.height : stream.width;
  const height = rotation % 180 ? stream.width : stream.height;
  const times = probe.frames.map(frame => Number(frame.best_effort_timestamp_time) * 1000);
  assert.ok(times.length && times.every(Number.isFinite), "every frame has a timestamp");
  return { width, height, times };
}

async function* readFrames(file, { width, height, times }) {
  const frameBytes = width * height * 4;
  const ffmpeg = spawn("ffmpeg", ["-v", "error", "-i", file, "-map", "0:v:0", "-f", "rawvideo", "-pix_fmt", "rgba",
    "-fps_mode", "passthrough", "-"], { stdio: ["ignore", "pipe", "inherit"] });
  const closed = once(ffmpeg, "close");
  let buffer = Buffer.allocUnsafe(frameBytes), filled = 0, frame = 0, finished = false;
  try {
    for await (const chunk of ffmpeg.stdout) for (let at = 0; at < chunk.length;) {
      const take = Math.min(frameBytes - filled, chunk.length - at);
      chunk.copy(buffer, filled, at, at + take);
      filled += take; at += take;
      if (filled === frameBytes) {
        assert.ok(frame < times.length, "each decoded frame has a timestamp");
        yield { width, height, data: buffer, time: times[frame++] };
        buffer = Buffer.allocUnsafe(frameBytes); filled = 0;
      }
    }
    finished = true;
  } finally {
    if (!finished) { ffmpeg.kill(); await closed; }
  }
  const [code] = await closed;
  assert.equal(code, 0, "ffmpeg decoded the recording");
  assert.equal(filled, 0, "last frame is complete");
  assert.equal(frame, times.length, "every probed frame was decoded");
}

function checkRegression(actual, scenario) {
  const expected = scenario.results;
  assert.ok(Number.isInteger(expected.count) && Number.isInteger(expected.decodedLeds) && Array.isArray(expected.missingDecodedIds) &&
    Number.isInteger(expected.reconstructedLeds) && expected.modelKind, "regression baseline is missing");
  assert.ok(actual.count === scenario.leds || actual.count === expected.count,
    `decoded LED count ${actual.count} differs from both the recorded baseline ${expected.count} and expected ${scenario.leds}`);
  assert.ok(actual.decodedLeds >= expected.decodedLeds, "distinct decoded LEDs");
  const previouslyMissing = new Set(expected.missingDecodedIds);
  assert.deepEqual(actual.missingDecodedIds.filter(id => !previouslyMissing.has(id)), [],
    "previously decoded LED IDs must remain available");
  assert.equal(actual.modelKind, expected.modelKind, "reconstruction kind");
  assert.ok(actual.reconstructedLeds >= expected.reconstructedLeds, "reconstructed LEDs");
  assert.ok(Number.isFinite(expected.timingsMs?.total) && expected.timingsMs.total > 0, "processing-time baseline is missing");
  assert.ok(actual.timingsMs.total <= expected.timingsMs.total * 1.2,
    `processing took ${actual.timingsMs.total} ms, over 120% of the ${expected.timingsMs.total} ms baseline`);
  if (expected.medianErrorPx !== null) {
    const maxError = Math.max(expected.medianErrorPx * 1.2, expected.medianErrorPx + 0.25);
    assert.ok(Number.isFinite(expected.medianErrorPx) &&
      Number.isFinite(actual.medianErrorPx) && actual.medianErrorPx <= maxError,
      "median reprojection error");
  }
}

test("regression checks reject lost lights and time increases over 20%", () => {
  const results = { count: 2, decodedLeds: 2, missingDecodedIds: [], reconstructedLeds: 2,
    modelKind: "3d", medianErrorPx: null, timingsMs: { total: 100 } };
  const scenario = { leds: 2, results };
  assert.doesNotThrow(() => checkRegression({ ...results, timingsMs: { total: 120 } }, scenario));
  assert.throws(() => checkRegression({ ...results, timingsMs: { total: 121 } }, scenario), /over 120%/);
  assert.throws(() => checkRegression({ ...results, reconstructedLeds: 1 }, scenario), /reconstructed LEDs/);
  assert.throws(() => checkRegression({ ...results, missingDecodedIds: [1] }, scenario), /previously decoded/);
});

for (const scenario of cases) {
  const file = fileURLToPath(new URL(`./test_data/${scenario.filename}`, import.meta.url));
  test(`regression: ${scenario.name}`, { skip: !existsSync(file) && `missing recording: ${file}`, timeout: 1800000 }, async t => {
    assert.equal(scenario.symbolRate, PERIOD_MS, "recording and decoder must use the same symbol period");
    const start = performance.now();
    const video = probeVideo(file), pool = nodePool(4);
    const trackingStart = performance.now();
    let totalTracklets = 0, getTracks;
    let tracks;
    try {
      tracks = await trackFrames(readFrames(file, video), {
        analyze: frame => pool.analyze(frame), concurrency: pool.size + 2,
        maxTracks: Infinity,
        onProgress: update => {
          for (const track of update.changedTracks) totalTracklets = Math.max(totalTracklets, track.id + 1);
          getTracks = update.getTracks;
        },
      });
    } finally {
      pool.terminate();
    }
    const trackingEnd = performance.now();
    assert.ok(getTracks, "recording contains frames");
    const candidateTracklets = getTracks().length;
    getTracks = null;
    const estimatedCount = estimateTrackCount(tracks);
    tracks = retainDecodeCandidates(tracks, estimatedCount);
    const retainedTracklets = tracks.length;
    tracks = tracks.map(track => ({ id: track.id, samples: track.samples.map(sample => ({
      time: sample.time, x: sample.x, y: sample.y,
      features: sample.features && sample.features.map(value => +value.toFixed(4)),
    })) }));
    const decodingStart = performance.now();
    const scan = decodeBudgetedTracks(tracks, [], { count: estimatedCount });
    assert.ok(scan.tracks.length, "at least one tracklet decoded");
    const reconstructionStart = performance.now();
    const compare = process.env.COMPARE_RECONSTRUCTION === "1";
    const frames = framesFromTracks(scan.tracks, 4);
    const groupingMs = performance.now() - reconstructionStart;
    const slamTimings = compare ? {} : undefined;
    const profileProgress = process.env.PROFILE_PROGRESS === "1";
    const phaseTimings = {}, progressSamples = [];
    let phase, phaseStart = performance.now();
    let nextProgress = 0.1;
    const onStage = profileProgress ? next => {
      const now = performance.now();
      if (phase) phaseTimings[phase] = (phaseTimings[phase] ?? 0) + now - phaseStart;
      phase = next;
      phaseStart = now;
    } : undefined;
    const onProgress = profileProgress ? fraction => {
      while (nextProgress <= 0.9 && fraction >= nextProgress) {
        progressSamples.push({ fraction: Math.round(nextProgress * 10) / 10,
          elapsedMs: Math.round(performance.now() - reconstructionStart), phase });
        nextProgress = Math.round((nextProgress + 0.1) * 10) / 10;
      }
    } : undefined;
    const posePool = nodePosePool();
    let model, sfmModel, sfmTimings, sfmMs, end;
    try {
      model = await reconstructSlamParallel(frames, { width: video.width, height: video.height, timings: slamTimings, onStage, onProgress }, posePool);
      end = performance.now();
      if (phase) phaseTimings[phase] = (phaseTimings[phase] ?? 0) + end - phaseStart;
      if (compare) {
        sfmTimings = {};
        const start = performance.now();
        sfmModel = await reconstructParallel(frames, { width: video.width, height: video.height, timings: sfmTimings }, posePool);
        sfmMs = performance.now() - start;
      }
    } finally {
      posePool.terminate();
    }
    const decodedIds = new Set(scan.tracks.map(track => track.index));
    const actual = {
      settings: {
        maxSpotsPerFrame: MAX_SPOTS_PER_FRAME, maxRetainedTracks: MAX_RETAINED_TRACKS,
        spotSeparation: SPOT_SEPARATION, minSpotContrast: MIN_SPOT_CONTRAST, maxBundlePoints: MAX_BUNDLE_POINTS, retainedTracksPerLed: RETAINED_TRACKS_PER_LED,
      },
      estimatedCount,
      count: scan.count,
      decodedLeds: decodedIds.size,
      missingDecodedIds: Array.from({ length: scenario.leds }, (_, id) => id).filter(id => !decodedIds.has(id)),
      reconstructedLeds: model.points.size,
      modelKind: model.kind ?? "3d",
      medianErrorPx: model.medianError,
      decodedTracklets: scan.tracks.length,
      retainedTracklets,
      candidateTracklets,
      totalTracklets,
      registeredViews: model.cameras.length,
      timingsMs: {
        loading: Math.round(trackingStart - start),
        tracking: Math.round(trackingEnd - trackingStart),
        preparing: Math.round(decodingStart - trackingEnd),
        decoding: Math.round(reconstructionStart - decodingStart),
        reconstruction: Math.round(end - reconstructionStart),
        total: Math.round(end - start),
      },
    };
    t.diagnostic(JSON.stringify(actual));
    if (process.env.CHECK_XMODEL === "1") {
      const result = toXmodel(modelToJson(model, { count: scan.count, width: video.width, height: video.height }));
      t.diagnostic(JSON.stringify({ xmodel: scenario.name, dimensions: result.dimensions, cells: result.cells,
        adjusted: result.adjusted, maxErrorPercent: result.spacing ? 100 * result.maxError / result.spacing : null,
        meetsTarget: result.meetsTarget }));
      assert.ok(result.cells <= 1_000_000);
      const entries = result.xml.match(/CustomModelCompressed="([^"]+)"/)[1].split(";")
        .map(entry => entry.split(",").map(Number));
      assert.equal(entries.length, scan.count);
      assert.equal(new Set(entries.map(([, row, col, layer]) => `${row},${col},${layer}`)).size, scan.count);
      assert.ok(entries.every(([node, row, col, layer], index) => node === index + 1 &&
        row < result.dimensions[1] && col < result.dimensions[0] && layer < result.dimensions[2]));
    }
    if (profileProgress) t.diagnostic(JSON.stringify({ progressProfile: scenario.name, phaseTimingsMs: phaseTimings, progressSamples }));
    if (compare) {
      const summarize = (candidate, timings, elapsed) => ({
        modelKind: candidate.kind ?? "3d",
        reconstructedLeds: candidate.points.size,
        missingIds: [...decodedIds].filter(id => !candidate.points.has(id)).sort((a, b) => a - b),
        registeredViews: candidate.cameras.length,
        medianErrorPx: candidate.medianError,
        rmsErrorPx: candidate.rms,
        timingsMs: { grouping: groupingMs, ...timings,
          other: Math.max(0, elapsed - Object.values(timings).reduce((sum, value) => sum + value, 0)),
          total: elapsed + groupingMs },
      });
      const sfmCameras = new Map(sfmModel.cameras.map(camera => [camera.time, camera]));
      const slamCameras = new Map(model.cameras.map(camera => [camera.time, camera]));
      const sharedErrors = { sfm: [], slam: [] };
      let sharedCandidates = 0;
      for (const frame of frames) {
        const first = sfmCameras.get(frame.time), second = slamCameras.get(frame.time);
        if (!first || !second) continue;
        for (const [id, choices] of frame.observations) {
          const a = sfmModel.points.get(id), b = model.points.get(id);
          if (!a || !b) continue;
          sharedCandidates++;
          const o = choices.reduce((best, value) => value.margin > best.margin ? value : best);
          const e1 = reprojection(first, sfmModel.focal, video.width / 2, video.height / 2, a, o);
          const e2 = reprojection(second, model.focal, video.width / 2, video.height / 2, b, o);
          if (e1.z > 0 && e2.z > 0 && Number.isFinite(e1.error) && Number.isFinite(e2.error)) {
            sharedErrors.sfm.push(e1.error); sharedErrors.slam.push(e2.error);
          }
        }
      }
      const errorStats = values => {
        values.sort((a, b) => a - b);
        return { median: values.length ? values[values.length >> 1] : null,
          rms: values.length ? Math.sqrt(values.reduce((sum, error) => sum + error ** 2, 0) / values.length) : null };
      };
      t.diagnostic(JSON.stringify({ comparison: scenario.name, decodedLeds: decodedIds.size,
        sfm: summarize(sfmModel, sfmTimings, sfmMs),
        slam: summarize(model, slamTimings, end - reconstructionStart - groupingMs),
        commonObservations: { candidates: sharedCandidates, valid: sharedErrors.sfm.length,
          sfm: errorStats(sharedErrors.sfm), slam: errorStats(sharedErrors.slam) } }));
    }
    if (actual.count !== scenario.leds) {
      t.diagnostic(`Decoded count ${actual.count} differs from the case's ${scenario.leds} LEDs.`);
    }
    if (process.env.RECORD_REGRESSION_RESULTS === "1") return;
    checkRegression(actual, scenario);
  });
}
