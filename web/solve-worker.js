import { decodeBudgetedTracks, estimateTrackCount } from "./scan.js";
import { framesFromTracks, modelToJson, reconstructSlamParallel } from "./reconstruct.js";
import { PosePool } from "./pose-pool.js";

// Web Worker: decodes tracklets and reconstructs the lights, off the UI thread.
self.onmessage = async ({ data: { type, tracks, width, height, initialPair, evidence = [], count } }) => {
  let pool;
  try {
    if (type === "estimateCount") {
      self.postMessage({ estimatedCount: estimateTrackCount(tracks) });
      return;
    }
    const times = new Set();
    for (const track of tracks) for (const sample of track.samples) times.add(sample.time);
    // Estimated solve costs from two 30 fps recordings (81 and 934 tracklets); devices vary.
    const decodeCost = 0.4 + 0.0162 * tracks.length;
    const reconstructCost = 10 + 0.013 * times.size / 4;
    const decodeShare = decodeCost / (decodeCost + reconstructCost);
    let pendingProgress = 0, lastReport = 0;
    const progress = (fraction, force = false) => {
      pendingProgress = Math.max(pendingProgress, Math.min(0.995, fraction));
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
    pool = new PosePool(() => {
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
