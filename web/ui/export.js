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

const cppFloat = value => {
  const text = String(Object.is(value, -0) ? 0 : value);
  return `${/[.eE]/.test(text) ? text : `${text}.0`}f`;
};

/** Export one FastLED ScreenMap or LED-indexed coordinate array. */
export function toFastled(raw, orientation = { yaw: 0, pitch: 0 },
  { kind = "screenmap", format = "cpp", dimensions = 3, precision = "float" } = {}) {
  if (!["screenmap", "coordinates"].includes(kind) ||
      (kind === "screenmap" && !["cpp", "json"].includes(format)) ||
      (kind === "coordinates" && (![2, 3].includes(dimensions) || !["float", "int8", "uint8"].includes(precision)))) {
    throw new Error("Invalid FastLED export options");
  }
  if (kind === "coordinates" && dimensions === 3 && raw.kind === "projection") {
    throw new Error("3D coordinates are unavailable for a flat projection");
  }
  const is2d = kind === "screenmap" || dimensions === 2;
  const positions = ledPositions(raw).map(position => {
    const [x, depth, up] = orient3d(position, orientation);
    return kind === "screenmap" ? [x, -up] : is2d ? [x, up] : [x, depth, up];
  });
  if (!positions.every(position => position.every(Number.isFinite))) {
    throw new Error("Cannot export non-finite LED positions");
  }

  if (kind === "screenmap" && format === "json") {
    const map = { x: positions.map(p => p[0]), y: positions.map(p => p[1]) };
    return { name: "fastled-screenmap.json", type: "application/json",
      text: `${JSON.stringify({ map: { mapper3d: map } }, null, 2)}\n` };
  }

  const preamble = [
    "#pragma once",
    "",
    "// One position per physical LED index; missing positions are estimated.",
    `// Rotated preview coordinates: x right, ${kind === "screenmap" ? "y down; depth discarded." :
      is2d ? "y up; depth discarded." : "y depth, z up."}`,
    "// Coordinates are normalized, not physical measurements.",
  ];
  if (kind === "screenmap") {
    const rows = positions.map(point => `  {${point.map(cppFloat).join(", ")}},`);
    return { name: "fastled-screenmap.h", type: "text/plain", text: [
      ...preamble,
      "#include <FastLED.h>",
      "#include <fl/math/geometry.h>",
      "#include <fl/math/screenmap.h>",
      "",
      "static const fl::vec2f mapper3dScreenPositions[] = {",
      ...rows,
      "};",
      "",
      "// In setup(), attach the map to your LED controller:",
      "// FastLED.addLeds<CHIPSET, DATA_PIN, COLOR_ORDER>(leds, NUM_LEDS)",
      "//   .setScreenMap(fl::ScreenMap(mapper3dScreenPositions));",
      "",
    ].join("\n") };
  }

  const bound = positions.reduce((largest, position) =>
    position.reduce((max, value) => Math.max(max, Math.abs(value)), largest), 1);
  const step = precision === "int8" ? bound / 127 : precision === "uint8" ? 2 * bound / 255 : 1;
  const offset = precision === "uint8" ? -bound : 0;
  const rows = positions.map(point => `  {${point.map(value => precision === "float"
    ? cppFloat(value) : Math.round((value - offset) / step)).join(", ")}},`);
  const type = { float: "float", int8: "int8_t", uint8: "uint8_t" }[precision];
  const fields = is2d ? "x, y" : "x, y, z";
  const scaling = precision === "float" ? [] : [
    "// Approximate normalized coordinate = stored value * mapper3dStep + mapper3dOffset.",
    "// Use wider integer types for arithmetic on 8-bit coordinates.",
    `static const float mapper3dStep = ${cppFloat(step)};`,
    `static const float mapper3dOffset = ${cppFloat(offset)};`,
    "",
  ];
  return { name: `fastled-coordinates-${dimensions}d-${precision}.h`, type: "text/plain", text: [
    ...preamble,
    "#include <stddef.h>",
    "#include <stdint.h>",
    "",
    `struct Mapper3dPosition { ${type} ${fields}; };`,
    ...scaling,
    "static const Mapper3dPosition mapper3dPositions[] = {",
    ...rows,
    "};",
    "static const size_t mapper3dCount = sizeof(mapper3dPositions) / sizeof(mapper3dPositions[0]);",
    "",
    "// Example: use mapper3dPositions[i] to choose the color of leds[i].",
    "",
  ].join("\n") };
}

const XLIGHTS_MAX_CELLS = 1_000_000;
const XLIGHTS_MAX_AXIS = 1000;
const XLIGHTS_ERROR_FRACTION = 0.25;
const WLED_MAX_CELLS = 1536;
const WLED_MAX_AXIS = 128;

function gridOptions(raw, orientation, { flatten, wled }) {
  const maxCells = wled ? WLED_MAX_CELLS : XLIGHTS_MAX_CELLS;
  const maxAxis = wled ? WLED_MAX_AXIS : XLIGHTS_MAX_AXIS;
  const target = wled ? "WLED" : "xLights";
  const isFlat = wled || flatten || raw.kind === "projection";
  const positions = ledPositions(raw).map(position => {
    const [x, depth, up] = orient3d(position, orientation);
    return [x, isFlat ? 0 : depth, up];
  });
  if (!positions.every(p => p.every(Number.isFinite))) throw new Error("Cannot export non-finite LED positions");
  if (positions.length > maxCells) {
    throw new Error(`The LEDs cannot be placed within the ${maxCells.toLocaleString()}-cell ${target} grid budget`);
  }
  const min = [0, 1, 2].map(axis => Math.min(...positions.map(p => p[axis])));
  const max = [0, 1, 2].map(axis => Math.max(...positions.map(p => p[axis])));
  const extent = max.map((value, axis) => value - min[axis]);
  const span = Math.max(...extent);
  if (span === 0 && positions.length > 1) throw new Error("Cannot arrange coincident LEDs without spatial information");

  const nearest = positions.map((point, index) => {
    let squared = Infinity;
    for (let other = 0; other < positions.length; other++) {
      if (other === index) continue;
      const p = positions[other];
      const d = (point[0] - p[0]) ** 2 + (point[1] - p[1]) ** 2 + (point[2] - p[2]) ** 2;
      if (d > 0) squared = Math.min(squared, d);
    }
    return Math.sqrt(squared);
  }).filter(Number.isFinite).sort((a, b) => a - b);
  const spacing = nearest.length ? nearest[Math.floor(nearest.length / 2)] : 0;
  const dimensionsAt = pitch => {
    const dimensions = extent.map(value => Math.round(value / pitch) + 1);
    if (!wled) return dimensions;
    const width = Math.max(2, dimensions[0]), height = Math.max(2, dimensions[2]);
    const choices = [
      [Math.max(width, Math.ceil(positions.length / height)), height],
      [width, Math.max(height, Math.ceil(positions.length / width))],
    ].filter(([x, z]) => x <= maxAxis && z <= maxAxis && x * z <= maxCells);
    if (!choices.length) return null;
    choices.sort((a, b) => a[0] * a[1] - b[0] * b[1]);
    return [choices[0][0], 1, choices[0][1]];
  };
  const candidateAt = steps => {
    const pitch = span / steps;
    const dimensions = dimensionsAt(pitch);
    const cells = positions.map(point => point.map((value, axis) => Math.round((value - min[axis]) / pitch)));
    const collisions = cells.length - new Set(cells.map(cell => cell.join(","))).size;
    const maxError = Math.max(...positions.map((point, index) =>
      Math.hypot(...point.map((value, axis) => min[axis] + cells[index][axis] * pitch - value))));
    return { steps, pitch, dimensions, cells, collisions, maxError };
  };
  let best, selected, firstStep, lastStep;
  const validSteps = [];
  if (!span) {
    selected = { steps: 0, pitch: 1, dimensions: wled ? [2, 1, 2] : [1, 1, 1],
      cells: [[0, 0, 0]], collisions: 0, maxError: 0 };
  } else {
    for (let steps = 1; steps < maxAxis; steps++) {
      const pitch = span / steps;
      const baseCells = extent.reduce((product, value) => product * (Math.round(value / pitch) + 1), 1);
      if (baseCells > maxCells) break;
      const dimensions = dimensionsAt(pitch);
      if (!dimensions) continue;
      const cellCount = dimensions.reduce((a, b) => a * b, 1);
      if (cellCount > maxCells) break;
      if (cellCount < positions.length) continue;
      firstStep ??= steps;
      lastStep = steps;
      validSteps.push(steps);
      if (!selected) {
        const candidate = candidateAt(steps);
        if (!best || candidate.collisions < best.collisions || (candidate.collisions === best.collisions &&
          (candidate.collisions ? candidate.pitch < best.pitch : candidate.maxError < best.maxError))) best = candidate;
        if (!candidate.collisions && candidate.maxError <= spacing * XLIGHTS_ERROR_FRACTION) selected = candidate;
      }
    }
  }
  selected ??= best;
  if (!selected || selected.dimensions.reduce((a, b) => a * b, 1) < positions.length) {
    throw new Error(`The LEDs cannot be placed within the ${maxCells.toLocaleString()}-cell ${target} grid budget`);
  }

  const finish = candidate => {
    const { pitch, dimensions } = candidate;
    const cells = candidate.cells.map(cell => [...cell]);
    const occupied = new Set();
    let adjusted = 0;
    for (let index = 0; index < cells.length; index++) {
      let cell = cells[index], key = cell.join(",");
      if (occupied.has(key)) {
        let closest, closestDistance = Infinity;
        for (let radius = 1; radius < Math.max(...dimensions); radius++) {
          for (let x = Math.max(0, cell[0] - radius); x <= Math.min(dimensions[0] - 1, cell[0] + radius); x++)
            for (let y = Math.max(0, cell[1] - radius); y <= Math.min(dimensions[1] - 1, cell[1] + radius); y++)
              for (let z = Math.max(0, cell[2] - radius); z <= Math.min(dimensions[2] - 1, cell[2] + radius); z++) {
                if (Math.max(Math.abs(x - cell[0]), Math.abs(y - cell[1]), Math.abs(z - cell[2])) !== radius) continue;
                const candidate = [x, y, z], candidateKey = candidate.join(",");
                if (occupied.has(candidateKey)) continue;
                const distance = Math.hypot(...positions[index].map((value, axis) => min[axis] + candidate[axis] * pitch - value));
                if (distance < closestDistance) { closest = candidate; closestDistance = distance; }
              }
          if (closest && (radius + 0.5) * pitch > closestDistance) break;
        }
        if (!closest) throw new Error(`The LEDs cannot be placed within the ${target} grid`);
        cell = closest;
        key = cell.join(",");
        adjusted++;
      }
      cells[index] = cell;
      occupied.add(key);
    }

    const low = [0, 1, 2].map(axis => Math.min(...cells.map(cell => cell[axis])));
    const high = [0, 1, 2].map(axis => Math.max(...cells.map(cell => cell[axis])));
    let [width, depth, height] = high.map((value, axis) => value - low[axis] + 1);
    if (wled) { width = Math.max(width, 2); height = Math.max(height, 2); }
    const maxError = Math.max(...positions.map((point, index) =>
      Math.hypot(...point.map((value, axis) => min[axis] + cells[index][axis] * pitch - value))));
    let output;
    if (wled) {
      const map = Array(width * height).fill(-1);
      cells.forEach(([x, , z], index) => { map[(high[2] - z) * width + x - low[0]] = index; });
      output = { json: `${JSON.stringify({ map, width, height })}\n` };
    } else {
      const compressed = cells.map(([x, y, z], index) => `${index + 1},${high[2] - z},${x - low[0]},${high[1] - y}`).join(";");
      output = { xml: `<?xml version="1.0" encoding="UTF-8"?>\n<custommodel name="Mapper3D" parm1="${width}" parm2="${height}" Depth="${depth}" StringType="RGB Nodes" CustomModelCompressed="${compressed}"/>\n` };
    }
    return { ...output, dimensions: wled ? [width, height] : [width, height, depth], cells: width * height * depth, adjusted,
      maxError, spacing, meetsTarget: maxError <= spacing * XLIGHTS_ERROR_FRACTION };
  };
  const validStep = (desired, steps) => steps.reduce((best, step) =>
    Math.abs(step - desired) < Math.abs(best - desired) ? step : best);
  const lowStep = span ? Math.max(firstStep, Math.floor(selected.steps / 2)) : 0;
  const highStep = span ? Math.min(lastStep, Math.max(selected.steps + 1, selected.steps * 2)) : 0;
  const low = span ? candidateAt(wled ? validStep(lowStep, validSteps.filter(step => step <= selected.steps)) : lowStep) : selected;
  const high = span ? candidateAt(wled ? validStep(highStep, validSteps.filter(step => step >= selected.steps)) : highStep) : selected;
  const options = [low, selected, high].map(finish);
  const recommended = options.findIndex(option => option.meetsTarget);
  return { options, recommended: recommended >= 0 ? recommended :
    options.reduce((bestIndex, option, index) => option.maxError < options[bestIndex].maxError ? index : bestIndex, 0) };
}

/** Prepare three bounded xLights grids and recommend an accuracy/performance balance. */
export function xmodelOptions(raw, orientation = { yaw: 0, pitch: 0 }, { flatten = false } = {}) {
  return gridOptions(raw, orientation, { flatten, wled: false });
}

/** Prepare WLED-compatible 2D maps using the rotated preview without perspective. */
export function wledOptions(raw, orientation = { yaw: 0, pitch: 0 }) {
  return gridOptions(raw, orientation, { flatten: true, wled: true });
}

/** The recommended xLights model, for non-interactive callers. */
export function toXmodel(raw, orientation = { yaw: 0, pitch: 0 }) {
  const { options, recommended } = xmodelOptions(raw, orientation);
  return options[recommended];
}

export function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
