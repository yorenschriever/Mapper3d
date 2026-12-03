import { Worker } from "node:worker_threads";
import { PosePool } from "../web/pose-pool.js";

export function nodePosePool(size = 4) {
  return new PosePool(() => {
    const worker = new Worker(new URL("./pose-worker.js", import.meta.url));
    let terminated = false;
    return {
      post: message => worker.postMessage(message),
      onMessage: handler => worker.on("message", handler),
      onError: handler => {
        worker.on("error", handler);
        worker.on("exit", code => { if (!terminated) handler(new Error(`Pose worker exited with code ${code}`)); });
      },
      terminate: () => { terminated = true; worker.terminate(); },
    };
  }, size);
}
