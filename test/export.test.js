import { test } from "node:test";
import assert from "node:assert/strict";
import { ledPositions, toHyperion, toPixelblaze } from "../web/ui/export.js";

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
  const hyperion = toHyperion({
    count: 3,
    cameras: [],
    points: [{ index: 0, x: 0, y: 0, z: 0 }, { index: 2, x: 1, y: 2, z: 3 }],
  });

  assert.match(hyperion, /^PixelMap3d mapper3d = \{\n/);
  assert.match(hyperion, /\{\.x = .*\.y = .*\.z = .*\},/);
  assert.equal((hyperion.match(/\.x = /g) ?? []).length, 3);
  assert.doesNotMatch(hyperion, /NaN|NAN/);
  assert.match(hyperion, /\n\};\n$/);
});

test("exports flat Hyperion projections as 2D PixelMaps", () => {
  const hyperion = toHyperion({
    kind: "projection",
    count: 2,
    cameras: [],
    points: [{ index: 0, x: 1, y: 2, z: 0 }, { index: 1, x: 3, y: 4, z: 0 }],
  });

  assert.match(hyperion, /^PixelMap mapper3d = \{\n/);
  assert.match(hyperion, /\{\.x = .*\.y = .*},/);
  assert.doesNotMatch(hyperion, /\.z = /);
});

test("exports Pixelblaze coordinate arrays in LED index order", () => {
  const map = JSON.parse(toPixelblaze({
    count: 3,
    cameras: [],
    points: [{ index: 0, x: 0, y: 0, z: 0 }, { index: 2, x: 1, y: 2, z: 3 }],
  }));
  const positions = ledPositions({
    count: 3,
    cameras: [],
    points: [{ index: 0, x: 0, y: 0, z: 0 }, { index: 2, x: 1, y: 2, z: 3 }],
  });

  assert.equal(map.length, 3);
  assert.ok(map.every(position => position.length === 3 && position.every(Number.isFinite)));
  closePosition(map[1], positions[1]);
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
