import { AnalysisPool } from "./pool.js";
import { videoFrames, videoReadError } from "./capture.js";
import { openVideoFile } from "./file-video.js";
import { countProbeTracks, retainDecodeCandidates, retainLiveTracks, trackFrames } from "./scan.js";
import { describeError, trace } from "./diagnostics.js";
import { GUIDANCE_CYCLE, LiveTrackQueue, liveSnapshot, updateLiveEvidence, updateLiveFeedback, waitForLiveCheck } from "./live-guidance.js";

// Live scans analyze at 60 fps when the camera can provide it.
const LIVE_FPS = 60;

const workerCount = Math.max(1, Math.min(navigator.hardwareConcurrency || 4, 16));

export function spawnAnalyzer() {
  const worker = new Worker(new URL("./analyze-worker.js", import.meta.url), { type: "module" });
  return {
    post: (message, transfer) => worker.postMessage(message, transfer),
    onMessage: handler => { worker.onmessage = e => handler(e.data); },
    onError: handler => {
      worker.onerror = e => handler(e.message || "An analysis worker stopped without a message, most likely because it ran out of memory");
      worker.onmessageerror = () => handler("An analysis worker sent data that could not be read");
    },
    terminate: () => worker.terminate(),
  };
}

function solve(tracks, { width, height, initialPair, evidence, count }, onProgress, cancel) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./solve-worker.js", import.meta.url), { type: "module" });
    let status, fraction = 0;
    const pack = input => input.map(t => ({ id: t.id, samples: t.samples.map(s => ({
      time: s.time, x: s.x, y: s.y, features: s.features && s.features.map(v => +v.toFixed(4)),
    })) }));
    const start = estimatedCount => {
      try {
        const candidates = retainDecodeCandidates(tracks, estimatedCount);
        if (evidence.length) retainLiveTracks(candidates, tracks, evidence);
        const packed = pack(candidates);
        trace.update({ tracks: packed.length, samples: packed.reduce((sum, t) => sum + t.samples.length, 0) });
        worker.postMessage({ tracks: packed, width, height, initialPair, evidence, count: estimatedCount });
      } catch (error) {
        worker.terminate();
        reject(error);
      }
    };
    cancel?.addEventListener("abort", () => { worker.terminate(); reject(new Error("Cancelled")); });
    worker.onmessage = ({ data }) => {
      if ("estimatedCount" in data) return start(data.estimatedCount);
      if (data.progress !== undefined) { fraction = data.progress; trace.update({ solve: Math.round(fraction * 100) }); return onProgress({ fraction, status }); }
      if (data.status) { status = data.status; return onProgress({ fraction, status }); }
      if (data.stage) return trace.update({ stage: data.stage });
      if (data.log) return;
      worker.terminate();
      if (data.error) reject(Object.assign(new Error(data.error.message), { name: data.error.name, stack: data.error.stack })); else resolve(data.model);
    };
    // A worker that is killed (typically out of memory) reports no message at all.
    worker.onerror = e => {
      worker.terminate();
      const where = e.filename ? ` (${e.filename.split("/").pop()}:${e.lineno})` : "";
      reject(new Error(`${e.message || "The solving worker stopped without a message, most likely because it ran out of memory"}${where}`));
    };
    worker.onmessageerror = () => { worker.terminate(); reject(new Error("The solving worker sent data that could not be read")); };
    if (Number.isInteger(count) && count >= 1 && count <= 10000) start(count);
    else worker.postMessage({ type: "estimateCount", tracks: countProbeTracks(tracks).map(({ samples }) => ({ samples })) });
  });
}

/**
 * Scans a recording (a File) or a live webcam stream: finds and tracks the lights on all cores,
 * then decodes and reconstructs them. Resolves with the model object the viewer reads.
 * `source` is {file} or {stream}; for a stream, abort `signal` to stop filming and start solving.
 * Aborting `cancel` abandons the scan; the promise then rejects.
 * `onProgress` gets {phase: "analyze", frames, tracks, fraction} (fraction is only known for a file)
 * and {phase: "solve", fraction}. For a file, a canvas replaying the analyzed frames is put in the `preview` element.
 */
export async function scan(source, options = {}) {
  trace.clear();
  try {
    const model = await scanSource(source, options);
    trace.clear();
    return model;
  } catch (error) {
    // The details are kept on the error; a cancelled scan needs none.
    if (!options.cancel?.aborted) error.details = describeError(error);
    trace.clear();
    throw error;
  }
}

async function scanSource({ file, stream }, { signal, cancel, onProgress = () => {}, preview } = {}) {
  // Older versions cached tracklets in IndexedDB; every scan starts clean and removes those leftovers.
  indexedDB.deleteDatabase("mapper3d");
  let tracks;
  trace.update({ phase: "loading video", source: file ? `file ${file.name || ""} ${(file.size / 1e6).toFixed(1)} MB, type ${file.type || "unknown"}` : "camera" });
  let video, sourceVideo, width, height, duration;
  if (file) {
    sourceVideo = await openVideoFile(file, signal);
    ({ width, height, duration } = sourceVideo);
  } else {
    video = document.createElement("video");
    video.muted = true; video.playsInline = true;
    await new Promise((resolve, reject) => {
      video.onloadedmetadata = resolve;
      video.onerror = () => reject(videoReadError(video, "while loading metadata"));
      video.srcObject = stream;
    });
    width = video.videoWidth; height = video.videoHeight;
  }
  const replay = document.createElement("canvas");
  if (file) preview?.replaceChildren(replay);
  trace.update({ phase: "analyze", source: file ? `file ${file.name || ""} ${(file.size / 1e6).toFixed(1)} MB` : "camera", video: `${width}x${height}${file ? `, ${duration.toFixed(1)} s` : ""}`, workers: workerCount });
  const pool = new AnalysisPool(spawnAnalyzer, workerCount);
  let analyzed = 0;
  let live = { duration: 0, candidates: 0, colorful: 0, clipped: 0, lag: 0 };
  let feedbackWorker, firstTime, lastCheck = -Infinity, checking = false, feedbackFailed = false, active = true, capturing = true;
  const pendingTracks = new LiveTrackQueue();
  const liveEvidence = new Map();
  let inFlight = new Map(), previewTiming, initialPair, allTracks, feedbackJob, finishCheck;
  const recent = [];
  const report = progress => onProgress({ ...progress, ...(file ? {} : { live }) });
  const failFeedback = message => {
    if (!active || feedbackFailed) return;
    console.warn("Live guidance:", message);
    feedbackFailed = true;
    checking = false;
    finishCheck?.();
    finishCheck = null;
    feedbackWorker?.terminate();
    live = { ...live, error: "Live checks unavailable." };
    report({ phase: "analyze", frames: analyzed });
  };
  if (!file) {
    try {
      feedbackWorker = new Worker(new URL("./live-feedback-worker.js", import.meta.url), { type: "module" });
      feedbackWorker.onmessage = ({ data }) => {
        if (!active) return;
        if (data.error) return failFeedback(data.error);
        checking = false;
        updateLiveEvidence(liveEvidence, data);
        if (data.reconsider) pendingTracks.reconsider();
        pendingTracks.defer((data.retryIds ?? []).map(id => inFlight.get(id)).filter(Boolean));
        inFlight = new Map();
        if (data.count) initialPair = data.startingPair;
        data.metrics = { ...data.metrics, ...previewTiming, totalMs: performance.now() - previewTiming.sentAt,
          pending: pendingTracks.pending.size };
        trace.update({ liveCheck: data.metrics });
        live = updateLiveFeedback(live, data, performance.now());
        if (capturing) report({ phase: "analyze", frames: analyzed });
        finishCheck?.();
        finishCheck = null;
      };
      feedbackWorker.onerror = e => failFeedback(e.message || "Feedback worker stopped");
      feedbackWorker.onmessageerror = () => failFeedback("Feedback worker sent unreadable data");
    } catch (error) {
      failFeedback(error.message);
    }
  }
  try {
    const frames = file ? sourceVideo.frames(replay, signal) : videoFrames(video, { signal, live: true, fps: LIVE_FPS });
    tracks = await trackFrames(frames, {
      analyze: frame => pool.analyze(frame, file ? undefined : { guidance: true }),
      concurrency: workerCount + 2,
      maxTracks: Infinity,
      onProgress: ({ frames, tracks: n, time, spots, motion, changedTracks, getTracks }) => {
        analyzed = frames;
        firstTime ??= time;
        if (!file) { allTracks = getTracks; pendingTracks.observe(changedTracks); }
        if (frames % 5 === 0) trace.update({ frames, tracks: n });
        if (!file && frames % 5 === 0) {
          recent.push({ time, candidates: spots.length, colorful: spots.filter(s => s.features).length,
            clipped: spots.filter(s => s.clipped).length,
            moving: n >= 3 && spots.length >= 3 && Math.hypot(motion.x, motion.y) > width * 0.003 });
          while (recent.length > 1 && recent[0].time < time - GUIDANCE_CYCLE) recent.shift();
          const average = key => recent.reduce((sum, item) => sum + item[key], 0) / recent.length;
          live = { ...live, time, duration: time - firstTime, candidates: average("candidates"), colorful: average("colorful"),
            clipped: average("clipped"), moving: average("moving") > 0.5, lag: Math.max(0, performance.now() - time) };
          if (!feedbackFailed && !checking && live.duration >= GUIDANCE_CYCLE && time - lastCheck >= GUIDANCE_CYCLE && live.lag < 2000) {
            const started = performance.now();
            const selected = pendingTracks.take(undefined, { preferChanging: lastCheck === -Infinity });
            const snapshot = liveSnapshot(selected, { preferRepeating: !live.count });
            const included = new Set(snapshot.map(track => track.id));
            pendingTracks.defer(selected.filter(track => !included.has(track.id)));
            if (snapshot.length) {
              lastCheck = time;
              checking = true;
              feedbackJob = new Promise(resolve => { finishCheck = resolve; });
              inFlight = new Map(selected.filter(track => included.has(track.id)).map(track => [track.id, track]));
              try {
                const sentAt = performance.now();
                feedbackWorker.postMessage({ tracks: snapshot, width, height, snapshotTime: time });
                previewTiming = { prepareMs: sentAt - started, postMs: performance.now() - sentAt, sentAt };
              } catch (error) {
                failFeedback(error.message);
              }
            }
          }
        }
        if (frames % 5 === 0) report({ phase: "analyze", frames, tracks: n, fraction: file ? Math.min(1, time / (duration * 1000)) : undefined });
      },
    });
    capturing = false;
    if (checking) {
      onProgress({ phase: "solve", fraction: 0, status: "Finishing live check" });
      await waitForLiveCheck(feedbackJob, cancel);
    }
    if (liveEvidence.size) retainLiveTracks(tracks, allTracks(), liveEvidence.values());
  } finally {
    active = false;
    pool.terminate();
    feedbackWorker?.terminate();
    preview?.replaceChildren();
  }
  if (cancel?.aborted) throw new Error("Cancelled");
  if (file && !tracks.length) throw new Error(`No lights could be decoded (${analyzed} frames analysed, ${duration.toFixed(1)} s video, ${width}x${height}). Film the whole string for longer, in a darker room.`);
  trace.update({ phase: "solve", solve: 0, stage: undefined, tracks: tracks.length, samples: tracks.reduce((sum, t) => sum + t.samples.length, 0) });
  onProgress({ phase: "solve", fraction: 0 });
  const evidence = [...liveEvidence.values()];
  return solve(tracks, { width, height, initialPair, evidence, count: live.count }, progress => onProgress({ phase: "solve", ...progress }), cancel);
}
