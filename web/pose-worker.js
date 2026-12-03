import { initialPose } from "./sfm.js";

export function solvePose({ index, pairs, focal, cx, cy, draws }) {
  let at = 0;
  const pose = initialPose(pairs, focal, cx, cy, { iterations: 150, random: () => draws[at++] });
  return { index, pose };
}

if (typeof self !== "undefined") {
  self.onmessage = ({ data }) => {
    try {
      self.postMessage(solvePose(data));
    } catch (error) {
      self.postMessage({ index: data.index, error: error.message });
    }
  };
}
