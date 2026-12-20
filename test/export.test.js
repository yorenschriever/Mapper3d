import { test } from "node:test";
import assert from "node:assert/strict";
import { ledPositions, toFastled, toHyperion, toPixelblaze, toXmodel, wledOptions, xmodelOptions } from "../web/ui/export.js";
import { orient3d } from "../web/view-math.js";

const closePosition = (actual, expected) => {
  assert.ok(actual.every((value, axis) => Math.abs(value - expected[axis]) < 1e-12));
};

test("fills missing LED positions by interpolating gaps and extrapolating the ends", () => {
  const raw = {
    count: 7,
    cameras: [],
    points: [
      { index: 1, x: 0, y: 0, z: 0 },
      { index: 3, x: 1, y: 2, z: 3 },
      { index: 5, x: 3, y: 0, z: 1 },
    ],
  };
  const positions = ledPositions(raw);

  closePosition(positions[2], positions[1].map((value, axis) => (value + positions[3][axis]) / 2));
  closePosition(positions[4], positions[3].map((value, axis) => (value + positions[5][axis]) / 2));
  closePosition(positions[0], positions[1].map((value, axis) => value - (positions[3][axis] - value) / 2));
  closePosition(positions[6], positions[5].map((value, axis) => value + (value - positions[3][axis]) / 2));
  assert.ok(positions.every(position => position.every(Number.isFinite)));
});

test("exports Hyperion PixelMap initializers without NaN placeholders", () => {
  const raw = {
    count: 3,
    cameras: [],
    points: [{ index: 0, x: 0, y: 0, z: 0 }, { index: 2, x: 1, y: 2, z: 3 }],
  };
  const orientation = { yaw: 0.8, pitch: 0.4 };
  const hyperion = toHyperion(raw, orientation);
  const expected = orient3d(ledPositions(raw)[0], orientation);

  assert.match(hyperion, /^PixelMap3d mapper3d = \{\n/);
  assert.ok(hyperion.includes(`{.x = ${expected[0]}, .y = ${expected[1]}, .z = ${expected[2]}},`));
  assert.equal((hyperion.match(/\.x = /g) ?? []).length, 3);
  assert.doesNotMatch(hyperion, /NaN|NAN/);
  assert.match(hyperion, /\n\};\n$/);
});

test("exports flat Hyperion projections as 2D PixelMaps", () => {
  const raw = {
    kind: "projection",
    count: 2,
    cameras: [],
    points: [{ index: 0, x: 1, y: 2, z: 0 }, { index: 1, x: 3, y: 4, z: 0 }],
  };
  const orientation = { yaw: 0.8, pitch: 0.4 };
  const hyperion = toHyperion(raw, orientation);
  const [x, , y] = orient3d(ledPositions(raw)[0], orientation);

  assert.match(hyperion, /^PixelMap mapper3d = \{\n/);
  assert.ok(hyperion.includes(`{.x = ${x}, .y = ${y}},`));
  assert.doesNotMatch(hyperion, /\.z = /);
});

test("exports Pixelblaze coordinate arrays in LED index order", () => {
  const raw = {
    count: 3,
    cameras: [],
    points: [{ index: 0, x: 0, y: 0, z: 0 }, { index: 2, x: 1, y: 2, z: 3 }],
  };
  const orientation = { yaw: 0.8, pitch: 0.4 };
  const map = JSON.parse(toPixelblaze(raw, orientation));
  const positions = ledPositions(raw).map(position => orient3d(position, orientation));

  assert.equal(map.length, 3);
  assert.ok(map.every(position => position.length === 3 && position.every(Number.isFinite)));
  closePosition(map[1], positions[1]);
});

const fastledModel = { count: 6, cameras: [], points: [
  { index: 1, x: 0, y: 0, z: 0 },
  { index: 3, x: 1, y: 2, z: 3 },
  { index: 4, x: 2, y: 1, z: 0 },
] };
const fastledOrientation = { yaw: 0.6, pitch: 0.4 };
const cppRows = text => [...text.matchAll(/^  \{([^}]+)\},$/gm)]
  .map(match => match[1].split(", ").map(value => Number(value.replace(/f$/, ""))));

test("exports matching rotated ScreenMap JSON and C++ in LED order", () => {
  const json = toFastled(fastledModel, fastledOrientation, { kind: "screenmap", format: "json" });
  const cpp = toFastled(fastledModel, fastledOrientation);
  const { x, y } = JSON.parse(json.text).map.mapper3d;
  const positions = ledPositions(fastledModel).map(position => orient3d(position, fastledOrientation));
  assert.equal(json.name, "fastled-screenmap.json");
  assert.equal(cpp.name, "fastled-screenmap.h");
  assert.match(cpp.text, /static const fl::vec2f mapper3dScreenPositions\[\]/);
  assert.match(cpp.text, /setScreenMap\(fl::ScreenMap\(mapper3dScreenPositions\)\)/);
  const rows = cppRows(cpp.text);
  assert.equal(rows.length, fastledModel.count);
  for (let i = 0; i < positions.length; i++) {
    closePosition([x[i], y[i]], [positions[i][0], -positions[i][2]]);
    closePosition(rows[i], [x[i], y[i]]);
  }
});

test("exports 2D and 3D FastLED coordinates in float and 8-bit formats without clipping", () => {
  const positions = ledPositions(fastledModel).map(position => orient3d(position, fastledOrientation));
  assert.ok(positions.some(position => position.some(value => Math.abs(value) > 1)));
  for (const dimensions of [2, 3]) for (const precision of ["float", "int8", "uint8"]) {
    const output = toFastled(fastledModel, fastledOrientation, { kind: "coordinates", dimensions, precision });
    const rows = cppRows(output.text);
    const expected = positions.map(([x, depth, up]) => dimensions === 2 ? [x, up] : [x, depth, up]);
    assert.equal(rows.length, fastledModel.count);
    assert.ok(rows.every(row => row.length === dimensions));
    if (precision === "float") {
      rows.forEach((row, i) => closePosition(row, expected[i]));
    } else {
      const step = Number(output.text.match(/mapper3dStep = ([^f]+)f;/)[1]);
      const offset = Number(output.text.match(/mapper3dOffset = ([^f]+)f;/)[1]);
      for (let i = 0; i < rows.length; i++) for (let axis = 0; axis < dimensions; axis++) {
        const value = rows[i][axis];
        assert.ok(Number.isInteger(value));
        assert.ok(value >= (precision === "int8" ? -127 : 0) && value <= (precision === "int8" ? 127 : 255));
        assert.ok(Math.abs(value * step + offset - expected[i][axis]) <= step / 2 + 1e-12);
      }
    }
  }
});

test("FastLED forces flat projections to 2D and rejects invalid export options", () => {
  const projection = { ...fastledModel, kind: "projection" };
  assert.throws(() => toFastled(projection, fastledOrientation, { kind: "coordinates", dimensions: 3 }), /3D coordinates are unavailable/);
  assert.equal(cppRows(toFastled(projection, fastledOrientation, { kind: "coordinates", dimensions: 2 }).text).length, projection.count);
  assert.throws(() => toFastled(fastledModel, fastledOrientation, { kind: "coordinates", precision: "int" }), /Invalid FastLED/);
  assert.throws(() => toFastled({ count: 1, cameras: [], points: [] }), /without reconstructed LEDs/);
});

test("FastLED 8-bit formats encode a coincident model without dividing by zero", () => {
  const raw = { count: 2, cameras: [], points: [{ index: 0, x: 1, y: 1, z: 1 }] };
  for (const [precision, zero] of [["int8", 0], ["uint8", 128]]) {
    const result = toFastled(raw, undefined, { kind: "coordinates", dimensions: 3, precision });
    assert.deepEqual(cppRows(result.text), [[zero, zero, zero], [zero, zero, zero]]);
    assert.doesNotMatch(result.text, /NaN|Infinity/);
  }
});

test("fills every index with the only known LED position", () => {
  const positions = ledPositions({
    count: 3,
    cameras: [],
    points: [{ index: 1, x: 1, y: 2, z: 3 }],
  });

  assert.deepEqual(positions[0], positions[1]);
  assert.deepEqual(positions[2], positions[1]);
});

test("rejects exports with no reconstructed LED positions", () => {
  assert.throws(() => ledPositions({ count: 3, cameras: [], points: [] }), /without reconstructed LEDs/);
});

test("exports every LED to a distinct xLights cell with the requested orientation", () => {
  const raw = {
    count: 5, cameras: [], points: [
      { index: 0, x: 0, y: 0, z: 0 },
      { index: 1, x: 1, y: 0, z: 0 },
      { index: 2, x: 0, y: 2, z: 0 },
      { index: 3, x: 0, y: 0, z: 3 },
      { index: 4, x: 1, y: 1, z: 1 },
    ],
  };
  const orientation = { yaw: 0.6, pitch: 0.3 };
  const result = toXmodel(raw, orientation);
  const compressed = result.xml.match(/CustomModelCompressed="([^"]+)"/)[1];
  const entries = compressed.split(";").map(entry => entry.split(",").map(Number));
  assert.deepEqual(entries.map(entry => entry[0]), [1, 2, 3, 4, 5]);
  assert.equal(new Set(entries.map(entry => entry.slice(1).join(","))).size, raw.count);
  assert.ok(result.cells <= 1_000_000);
  assert.ok(result.meetsTarget);
  const positions = ledPositions(raw).map(point => orient3d(point, orientation));
  for (let a = 0; a < entries.length; a++) for (let b = a + 1; b < entries.length; b++) {
    const grid = [entries[b][2] - entries[a][2], entries[a][3] - entries[b][3], entries[a][1] - entries[b][1]];
    const actual = positions[b].map((value, axis) => value - positions[a][axis]);
    assert.ok(grid.reduce((sum, value, axis) => sum + value * actual[axis], 0) > 0);
  }
});

test("separates colliding LEDs without silently overwriting their numbers", () => {
  const raw = { count: 3, cameras: [], points: [
    { index: 0, x: 0, y: 0, z: 0 },
    { index: 1, x: 0, y: 0, z: 0 },
    { index: 2, x: 1, y: 0, z: 0 },
  ] };
  const result = toXmodel(raw);
  const entries = result.xml.match(/CustomModelCompressed="([^"]+)"/)[1].split(";");
  assert.equal(new Set(entries.map(entry => entry.split(",").slice(1).join(","))).size, 3);
  assert.equal(result.adjusted, 1);
  assert.ok(result.maxError > 0);
  assert.ok(result.maxError / result.spacing < 0.01);
});

test("reports when a spatial model cannot meet its accuracy target", () => {
  const points = Array.from({ length: 10 }, (_, index) =>
    ({ index, x: index * 0.00001, y: (index % 2) * 0.00001, z: (index % 3) * 0.00001 }));
  points.push({ index: 10, x: 1, y: 1, z: 1 }, { index: 11, x: -1, y: 1, z: -1 },
    { index: 12, x: 1, y: -1, z: -1 });
  const result = toXmodel({ count: points.length, cameras: [], points });
  assert.equal(result.meetsTarget, false);
  assert.ok(result.adjusted > 0);
  assert.ok(result.cells <= 1_000_000);
  assert.equal(result.xml.match(/\d+,\d+,\d+,\d+/g).length, points.length);
});

test("provides three distinct bounded grids with separate cells and a justified recommendation", () => {
  const points = Array.from({ length: 20 }, (_, index) => ({
    index, x: Math.sin(index * 0.8), y: Math.cos(index * 0.4), z: index / 8,
  }));
  const { options, recommended } = xmodelOptions({ count: points.length, cameras: [], points });
  assert.equal(options.length, 3);
  assert.ok(options[0].cells < options[1].cells && options[1].cells < options[2].cells);
  for (const option of options) {
    const entries = option.xml.match(/CustomModelCompressed="([^"]+)"/)[1].split(";")
      .map(entry => entry.split(",").map(Number));
    assert.ok(option.cells <= 1_000_000);
    assert.deepEqual(entries.map(entry => entry[0]), points.map(point => point.index + 1));
    assert.equal(new Set(entries.map(entry => entry.slice(1).join(","))).size, points.length);
  }
  const target = options.findIndex(option => option.meetsTarget);
  if (target >= 0) assert.equal(recommended, target);
  else assert.equal(options[recommended].maxError, Math.min(...options.map(option => option.maxError)));
});

test("2D xLights export drops rotated depth without perspective or losing LEDs", () => {
  const raw = { count: 5, cameras: [], points: [
    { index: 0, x: 0, y: 0, z: 0 }, { index: 1, x: 1, y: 0, z: 0 },
    { index: 2, x: 0, y: 2, z: 0 }, { index: 3, x: 0, y: 0, z: 3 },
    { index: 4, x: 1, y: 1, z: 1 },
  ] };
  const orientation = { yaw: 0.6, pitch: 0.4 };
  const positions = ledPositions(raw).map(point => orient3d(point, orientation));
  const { options, recommended } = xmodelOptions(raw, orientation, { flatten: true });
  for (const option of options) {
    const entries = option.xml.match(/CustomModelCompressed="([^"]+)"/)[1].split(";")
      .map(entry => entry.split(",").map(Number));
    assert.equal(option.dimensions[2], 1);
    assert.ok(entries.every(entry => entry[3] === 0));
    assert.equal(new Set(entries.map(entry => entry.slice(1).join(","))).size, raw.count);
  }
  const option = options[recommended];
  const entries = option.xml.match(/CustomModelCompressed="([^"]+)"/)[1].split(";")
    .map(entry => entry.split(",").map(Number));
  const ranges = [0, 2].map(axis => Math.max(...positions.map(p => p[axis])) - Math.min(...positions.map(p => p[axis])));
  const pitch = Math.max(...ranges) / (option.dimensions[ranges[0] >= ranges[1] ? 0 : 1] - 1);
  for (let a = 0; a < entries.length; a++) for (let b = a + 1; b < entries.length; b++) {
    const grid = [(entries[b][2] - entries[a][2]) * pitch, (entries[a][1] - entries[b][1]) * pitch];
    const difference = [positions[b][0] - positions[a][0], positions[b][2] - positions[a][2]];
    assert.ok(Math.hypot(...grid.map((value, axis) => value - difference[axis])) <= 2 * option.maxError + 1e-10);
  }
  const unrotated = xmodelOptions(raw, { yaw: 0, pitch: 0 }, { flatten: true });
  assert.notEqual(option.xml, unrotated.options[unrotated.recommended].xml);
});

test("a flat projection always exports as 2D even if flattening is not requested", () => {
  const raw = { kind: "projection", count: 3, cameras: [], points: [
    { index: 0, x: 0, y: 0, z: 0 }, { index: 1, x: 2, y: 0, z: 0 },
    { index: 2, x: 1, y: 1, z: 0 },
  ] };
  for (const option of xmodelOptions(raw, { yaw: 0.7, pitch: 0.5 }, { flatten: false }).options) {
    assert.equal(option.dimensions[2], 1);
    assert.ok(option.xml.match(/CustomModelCompressed="([^"]+)"/)[1].split(";")
      .every(entry => entry.endsWith(",0")));
  }
});

test("rejects multiple coincident LEDs but supports a single LED", () => {
  const point = { index: 0, x: 1, y: 2, z: 3 };
  assert.deepEqual(toXmodel({ count: 1, cameras: [], points: [point] }).dimensions, [1, 1, 1]);
  assert.throws(() => toXmodel({ count: 2, cameras: [], points: [point] }), /coincident LEDs/);
});

test("exports rotated 2D WLED maps with unique zero-based LEDs and gaps", () => {
  const raw = { count: 6, cameras: [], points: [
    { index: 0, x: 0, y: 0, z: 0 }, { index: 1, x: 0, y: 0, z: 0 },
    { index: 2, x: 2, y: 0, z: 0 }, { index: 3, x: 0, y: 2, z: 0 },
    { index: 4, x: 0, y: 0, z: 2 }, { index: 5, x: 2, y: 1, z: 2 },
  ] };
  const orientation = { yaw: 0.6, pitch: 0.4 };
  const result = wledOptions(raw, orientation);
  assert.equal(result.options.length, 3);
  for (const option of result.options) {
    const { width, height, map } = JSON.parse(option.json);
    assert.deepEqual(option.dimensions, [width, height]);
    assert.equal(map.length, width * height);
    assert.ok(width >= 2 && height >= 2 && width <= 128 && height <= 128);
    assert.ok(map.length <= 1536);
    assert.deepEqual(map.filter(value => value >= 0).sort((a, b) => a - b), [0, 1, 2, 3, 4, 5]);
    assert.ok(map.some(value => value === -1));
    assert.ok(option.adjusted >= 1);
  }
  const rotated = result.options[result.recommended].json;
  const { width, map } = JSON.parse(rotated);
  const positions = ledPositions(raw).map(point => orient3d(point, orientation));
  let comparisons = 0;
  for (let a = 0; a < raw.count; a++) for (let b = a + 1; b < raw.count; b++) {
    const first = map.indexOf(a), second = map.indexOf(b);
    const delta = [second % width - first % width, Math.floor(first / width) - Math.floor(second / width)];
    for (const [axis, coordinate] of [[0, 0], [1, 2]]) {
      const difference = positions[b][coordinate] - positions[a][coordinate];
      if (Math.abs(difference) > 2 * result.options[result.recommended].maxError) {
        assert.equal(Math.sign(delta[axis]), Math.sign(difference));
        comparisons++;
      }
    }
  }
  assert.ok(comparisons > 0);
  const straight = wledOptions(raw);
  assert.notEqual(rotated, straight.options[straight.recommended].json);
});

test("WLED pads a narrow projection to fit colliding LEDs and keeps each index", () => {
  const points = Array.from({ length: 60 }, (_, index) =>
    ({ index, x: index < 30 ? 0 : 1, y: 0, z: 0 }));
  for (const option of wledOptions({ count: points.length, cameras: [], points }, { yaw: Math.PI / 2, pitch: 0 }).options) {
    const { width, height, map } = JSON.parse(option.json);
    assert.ok(width >= 2 && height >= 2);
    assert.deepEqual(map.filter(index => index >= 0).sort((a, b) => a - b),
      points.map(point => point.index));
  }
});

test("WLED and flattened xLights place the same rotated LEDs when their grids match", () => {
  const raw = { count: 5, cameras: [], points: [
    { index: 0, x: 0, y: 0, z: 0 }, { index: 1, x: 1, y: 0, z: 0 },
    { index: 2, x: 0, y: 2, z: 0 }, { index: 3, x: 0, y: 0, z: 3 },
    { index: 4, x: 1, y: 1, z: 1 },
  ] };
  const orientation = { yaw: 0.6, pitch: 0.4 };
  const wled = wledOptions(raw, orientation);
  const xlights = xmodelOptions(raw, orientation, { flatten: true });
  const map = JSON.parse(wled.options[wled.recommended].json);
  const option = xlights.options[xlights.recommended];
  assert.deepEqual(option.dimensions, [map.width, map.height, 1]);
  const entries = option.xml.match(/CustomModelCompressed="([^"]+)"/)[1].split(";")
    .map(entry => entry.split(",").map(Number));
  for (const [node, row, column] of entries) assert.equal(map.map[row * map.width + column], node - 1);
});

test("WLED exports a single LED in a 2D matrix and rejects models over budget", () => {
  const point = { index: 0, x: 0, y: 0, z: 0 };
  const { options } = wledOptions({ count: 1, cameras: [], points: [point] });
  assert.deepEqual(JSON.parse(options[0].json), { map: [0, -1, -1, -1], width: 2, height: 2 });
  assert.throws(() => wledOptions({ count: 1537, cameras: [], points: [point] }), /1,536-cell WLED/);
});

test("WLED supports a model at its 1,536-cell limit", () => {
  const points = Array.from({ length: 1536 }, (_, index) =>
    ({ index, x: Math.sin(index * 0.3), y: Math.cos(index * 0.3), z: index / 1536 }));
  const result = wledOptions({ count: points.length, cameras: [], points }, { yaw: 0.7, pitch: 0.4 });
  const { width, height, map } = JSON.parse(result.options[result.recommended].json);
  assert.equal(width * height, 1536);
  assert.deepEqual(map.filter(index => index >= 0).sort((a, b) => a - b),
    points.map(point => point.index));
});
