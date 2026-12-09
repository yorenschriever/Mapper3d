import { alignModel, cameraCenters, orient3d } from "../view-math.js";

/**
 * Light positions by LED index, centered, leveled and scaled so the farthest light is at distance 1.
 * Missing LEDs are interpolated by index, extrapolating at either end when needed.
 */
export function ledPositions(raw) {
  const aligned = alignModel(raw.points.map(p => [p.x, p.y, p.z]), cameraCenters(raw.cameras));
  const positions = Array.from({ length: raw.count }, () => null);
  raw.points.forEach((p, k) => {
    if (p.index >= 0 && p.index < raw.count) positions[p.index] = aligned.lights[k].map(v => v / aligned.radius);
  });

  const known = positions.flatMap((position, index) => position ? [index] : []);
  if (!known.length) throw new Error("Cannot export a model without reconstructed LEDs");
  const interpolate = (left, right, index) => {
    const fraction = (index - left) / (right - left);
    return positions[left].map((value, axis) => value + (positions[right][axis] - value) * fraction);
  };
  const first = known[0], last = known.at(-1);
  for (let index = 0; index < first; index++) {
    positions[index] = known.length > 1 ? interpolate(known[0], known[1], index) : [...positions[first]];
  }
  for (let pair = 0; pair < known.length - 1; pair++) {
    const left = known[pair], right = known[pair + 1];
    for (let index = left + 1; index < right; index++) positions[index] = interpolate(left, right, index);
  }
  for (let index = last + 1; index < raw.count; index++) {
    positions[index] = known.length > 1 ? interpolate(known.at(-2), last, index) : [...positions[last]];
  }
  return positions;
}

/** A Hyperion PixelMap or PixelMap3d initializer with one position per LED index. */
export function toHyperion(raw, orientation = { yaw: 0, pitch: 0 }) {
  const positions = ledPositions(raw).map(position => orient3d(position, orientation));
  const isProjection = raw.kind === "projection";
  const number = value => {
    const formatted = String(value);
    return Number.isInteger(value) ? `${formatted}.0` : formatted;
  };
  const rows = positions.map(([x, y, z]) => isProjection
    ? `    {.x = ${number(x)}, .y = ${number(z)}},`
    : `    {.x = ${number(x)}, .y = ${number(y)}, .z = ${number(z)}},`);
  return [
    `${isProjection ? "PixelMap" : "PixelMap3d"} mapper3d = {`,
    ...rows,
    "};",
    "",
  ].join("\n");
}

/** A Pixelblaze JSON map with one [x, y, z] coordinate per LED index. */
export function toPixelblaze(raw, orientation = { yaw: 0, pitch: 0 }) {
  const positions = ledPositions(raw).map(position => orient3d(position, orientation));
  return `${JSON.stringify(positions, null, 2)}\n`;
}

export function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
