import { solvePose } from "./pose-solve.js";

export { solvePose };

if (typeof self !== "undefined") {
  self.onmessage = ({ data }) => {
    try {
      self.postMessage(solvePose(data));
    } catch (error) {
      self.postMessage({ index: data.index, error: error.message });
    }
  };
}
