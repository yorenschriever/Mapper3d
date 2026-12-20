/** Read the full model produced by the Export JSON menu item. */
export function parseModelJson(text) {
  const model = JSON.parse(text);
  const vector = value => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
  if (!model || typeof model !== "object" || !Number.isSafeInteger(model.count) || model.count < 1 ||
      !Array.isArray(model.points) || !model.points.length || !Array.isArray(model.cameras) ||
      (model.kind !== "projection" && !Number.isFinite(model.medianError ?? model.rms))) {
    throw new Error("Missing or invalid model data");
  }
  const indices = new Set();
  for (const point of model.points) {
    if (!point || !Number.isSafeInteger(point.index) || point.index < 0 || point.index >= model.count ||
        indices.has(point.index) || ![point.x, point.y, point.z].every(Number.isFinite)) {
      throw new Error("Invalid LED positions");
    }
    indices.add(point.index);
  }
  if (!model.cameras.every(camera => camera && vector(camera.r) && vector(camera.t))) {
    throw new Error("Invalid camera poses");
  }
  return model;
}
