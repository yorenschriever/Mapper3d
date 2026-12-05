export const MAX_SPOTS_PER_FRAME = 1000;
export const MAX_RETAINED_TRACKS = 10000;
export const RETAINED_TRACKS_PER_LED = 10;
export const SPOT_SEPARATION = 5;
export const MIN_SPOT_CONTRAST = 40; //60
export const MAX_BUNDLE_POINTS = 50;

for (const [name, value] of Object.entries({ MAX_SPOTS_PER_FRAME, MAX_RETAINED_TRACKS, RETAINED_TRACKS_PER_LED, SPOT_SEPARATION, MIN_SPOT_CONTRAST, MAX_BUNDLE_POINTS })) {
  if (!Number.isSafeInteger(value) || value < 1) throw new RangeError(`${name} must be a positive integer`);
}
if (!Number.isFinite(MIN_SPOT_CONTRAST) || MIN_SPOT_CONTRAST < 0) throw new RangeError("MIN_SPOT_CONTRAST must be a non-negative finite number");
