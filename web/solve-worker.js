import { decodeBudgetedTracks, estimateTrackCount } from "./scan.js";
import { framesFromTracks, modelToJson, reconstructSlamParallel } from "./reconstruct.js";
import { PosePool } from "./pose-pool.js";
import { solvePose } from "./pose-solve.js";

// Web Worker: decodes tracklets and reconstructs the lights, off the UI thread.
self.onmessage = async ({ data: { type, tracks, width, height, initialPair, evidence = [], count } }) => {
  let pool;
  try {
    if (type === "estimateCount") {
      self.postMessage({ estimatedCount: estimateTrackCount(tracks) });
      return;
    }
    // Mean decode share of the four regression recordings; individual scans vary.
    const decodeShare = 0.37;
    let pendingProgress = 0, lastReport = 0;
    const progress = (fraction, force = false) => {
      pendingProgress = Math.max(pendingProgress, Math.min(0.994, fraction));
      const now = performance.now();
      if (!force && now - lastReport < 100) return;
      lastReport = now;
      self.postMessage({ progress: pendingProgress });
    };
    progress(0, true);
    self.postMessage({ status: "Decoding light patterns" });
    self.postMessage({ stage: `selecting and decoding from ${tracks.length} candidate tracks` });
    const scan = decodeBudgetedTracks(tracks, evidence, { count, onProgress: fraction => progress(decodeShare * fraction) });
    self.postMessage({ stage: `reconstructing from ${scan.tracks.length} decoded tracks` });
    if (!scan.tracks.length) throw new Error("No lights could be decoded. Film the whole string for longer, in a darker room.");
    progress(decodeShare, true);
    tracks = null;
    const workerPool = new PosePool(() => {
      const worker = new Worker(new URL("./pose-worker.js", import.meta.url), { type: "module" });
      return {
        post: message => worker.postMessage(message),
        onMessage: handler => { worker.onmessage = event => handler(event.data); },
        onError: handler => {
          worker.onerror = event => handler(new Error(event.message || "A pose worker stopped"));
          worker.onmessageerror = () => handler(new Error("A pose worker sent unreadable data"));
        },
        terminate: () => worker.terminate(),
      };
    }, Math.max(1, Math.min(navigator.hardwareConcurrency || 4, 4)));
    // Browsers kill workers silently under memory pressure; keep going on this thread instead of failing the scan.
    let inline = false;
    pool = {
      map: async jobs => {
        if (!inline) {
          try { return await workerPool.map(jobs); } catch (error) {
            self.postMessage({ stage: `pose workers failed (${error.message}); solving starting poses on the solve worker` });
            inline = true;
            workerPool.terminate();
          }
        }
        return jobs.map((job, index) => solvePose({ index, ...job }).pose);
      },
      terminate: () => workerPool.terminate(),
    };
    const model = await reconstructSlamParallel(framesFromTracks(scan.tracks, 4, initialPair ? [initialPair.timeA, initialPair.timeB] : []), {
      width, height, initialPair,
      log: message => self.postMessage({ log: message }),
      onProgress: fraction => progress(decodeShare + (1 - decodeShare) * fraction),
      onStage: status => { progress(pendingProgress, true); self.postMessage({ status }); },
    }, pool);
    const result = modelToJson(model, { count: scan.count, width, height,
      decodedCount: new Set(scan.tracks.map(track => track.index)).size });
    self.postMessage({ progress: 1 });
    self.postMessage({ model: result });
  } catch (error) {
    self.postMessage({ error: { name: error.name, message: error.message, stack: error.stack } });
  } finally {
    pool?.terminate();
  }
};
