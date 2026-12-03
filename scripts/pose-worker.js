import { parentPort } from "node:worker_threads";
import { solvePose } from "../web/pose-worker.js";

parentPort.on("message", data => {
  try {
    parentPort.postMessage(solvePose(data));
  } catch (error) {
    parentPort.postMessage({ index: data.index, error: error.message });
  }
});
