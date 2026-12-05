import { initialPose } from "./sfm.js";

export function solvePose({ index, pairs, focal, cx, cy, draws }) {
  let at = 0;
  const pose = initialPose(pairs, focal, cx, cy, { iterations: 150, random: () => draws[at++] });
  return { index, pose };
}
