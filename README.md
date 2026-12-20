# Mapper3D

Mapper3D scans a string of LEDs running the included ESP32 beacon firmware and
reconstructs their positions in a browser. The reconstruction is experimental:
its scale is arbitrary, and absolute accuracy has not been verified.

For a step-by-step maker's guide, see the [user manual](docs/manual/README.md).

For a code-oriented map of the scan pipeline, see the
[architecture overview](docs/architecture.md).

For a detailed description of the algorithm, see [algorithm](docs/algorithm.md).

## Firmware

The ESP-IDF and Arduino firmware projects are in separate folders.
For WLED controllers, the [WLED UDP beacon](docs/manual/wled-udp.md) streams
the same symbols over UDP without the need to flash firmware.

### ESP-IDF

Use ESP-IDF 5.1 or newer in the 5.x series and a WS2812-compatible RGB strip.
The component manager downloads Espressif's `led_strip` component during the
build. From the project root:

```sh
cd firmware/esp-idf
idf.py set-target esp32
idf.py menuconfig
idf.py build flash monitor
```

In **Mapper3D beacon**, set the LED count, data GPIO, brightness and color
order. The defaults are 100 LEDs on GPIO 18, brightness 128 and GRB order.
The color-order setting affects the startup flash; normal beacon output is GRB.
The firmware sends the count alongside every zero-based ID; the browser needs no
count entry or connection to the ESP32.
The original ESP32 RMT backend has no DMA and can be sensitive to interrupt
latency on long strips. It logs an error and stops if preparing and transmitting
a frame exceeds the symbol period.

### Arduino

The Arduino sketch uses [FastLED](https://github.com/FastLED/FastLED), which
supports a broad range of addressable LED chipsets and Arduino-compatible
boards.

#### Arduino IDE

1. Install ESP32 board support by following
   [Espressif's Arduino-ESP32 guide](https://docs.espressif.com/projects/arduino-esp32/en/latest/installing.html).
2. In Arduino IDE, open **Sketch > Include Library > Manage Libraries**, search
   for **FastLED**, and install it.
3. Open
   [`Mapper3dBeacon.ino`](firmware/arduino/Mapper3dBeacon/Mapper3dBeacon.ino).
   Select your board and port under **Tools**, then click **Upload**.

Set the LED count, data pin, brightness, chipset and color order at the top of
the sketch. Defaults match the ESP-IDF firmware: 100 LEDs, GPIO 18, brightness
128 and GRB. Both firmware projects send the count with each zero-based LED ID.

After flashing, use the [Mapper3D web interface](#viewer) to scan with the
camera or upload a recorded video. Run `npm run serve` from the project root
and open the URL it prints; the camera menu contains **Upload video**.

#### PlatformIO (optional)

The same Arduino sketch can also be built with PlatformIO from the project root:

```sh
cd firmware/arduino
pio run
pio run --target upload
pio device monitor
```

The default PlatformIO target is an ESP32 Dev Module. Set the appropriate
PlatformIO board in `firmware/arduino/platformio.ini` for other boards.

Use a suitable LED power supply, common ground and appropriate data-level
shifting for the strip. A large strip needs proper power distribution. Do not
power it directly from the board. Memory, signal integrity and timing at high
LED counts still need hardware testing.

## Viewer

The viewer has no build step or npm runtime dependencies. With Node.js and
OpenSSL installed, serve it from the project root:

```sh
npm run serve
```

The server listens on HTTP port 9080 and HTTPS port 9443 by default. Open the
printed HTTPS URL on a device on the same network and accept the self-signed
certificate. Camera access requires HTTPS or localhost. HTTP remains available
on `http://localhost:9080/index.html` (or the same address at another network
interface). Use `npm run serve -- --http` for HTTP only or
`npm run serve -- --https` for HTTPS only.

On macOS, install a launch agent that starts the Express server automatically
when you log in and restarts it if it exits:

```sh
npm run setup-autostart
```

The launch agent serves both HTTP and HTTPS by default. To start it in plain
HTTP mode or HTTPS-only mode:

```sh
npm run setup-autostart -- http
npm run setup-autostart -- https
```

The launch agent and its logs are under `~/Library/LaunchAgents/com.mapper3d.server.plist`
and `~/Library/Logs/Mapper3D`. To remove automatic startup:

```sh
launchctl bootout "gui/$(id -u)" ~/Library/LaunchAgents/com.mapper3d.server.plist
rm ~/Library/LaunchAgents/com.mapper3d.server.plist
```

1. **Camera:** tap record to start scanning and again to stop. The menu also
   offers **Upload video** and **Import earlier scan** to reopen a full model exported
   by Mapper3D. Both are also available when the camera is unavailable; uploaded
   video replays while its frames are analyzed.
2. **Processing:** decoding and reconstruction run off the UI thread. The
   displayed percentage is an approximate, workload-weighted estimate based on
   two sample recordings; it can vary with the device and scene.
3. **Model:** drag to rotate, pinch or wheel to zoom, shift-drag or use two
   fingers to pan, and tap a light to identify it. The menu toggles the string,
   indices and camera path and exports JSON, a Hyperion `PixelMap3d` (or 2D
   `PixelMap` for a flat projection), a Pixelblaze coordinate array, or an
   xLights `.xmodel`, a WLED 2D `ledmap.json`, or FastLED ScreenMap and
   coordinate headers. Missing positions in spatial exports are interpolated by
   LED index. The model is centered, z up and scaled so the farthest light is at
   distance 1; the string is leveled by its least-spread direction. The xLights
   export uses a compressed grid (xLights 2024.13 or newer), limited to one
   million cells; choose from three resolutions with grid dimensions, position
   adjustments and a recommendation before downloading. A 2D option flattens
   the rotated preview without perspective and is required for flat projections.
   The WLED export uses the rotated preview as a 2D matrix, with a smaller,
   provisional grid budget suited to controller memory.
   See the [export guide](docs/manual/README.md#4-export-your-coordinates).

`viewer.html?model=<url>` opens a finished model directly. Scan errors show an
explanation and expandable technical details.

For spot-detection and decoding diagnostics, open `/debug.html` on the same
server and choose a local MP4. After analysis, scrub by frame or play the video
to see spots, tracklets and decoded IDs. The tracklet list includes those
discarded before decoding; its filter also applies to the video overlay.
Select a tracklet to see its path and sample counts.
When only the selected tracklet is displayed, clicking another light can still
select it if it matches the tracklet filter.
This debug page retains every tracklet and can use substantially more memory
than a normal scan.

Uploaded files require WebCodecs and a supported codec in a non-fragmented MP4.
They are decoded sequentially using the vendored MP4Box.js demuxer. The live
camera is analyzed at 60 fps while its preview stays at the camera's rate.
The camera selector is saved locally and reused; if unavailable, the default
rear-facing camera is used and a warning is shown.

While recording, hold the camera still until the LED count is identified, then
move slowly sideways while keeping lights in view. The first check starts after
one analyzed message cycle, regardless of where the recording began; decoding
and noisy or incomplete observations can delay the result. If the count is
still unknown after three analyzed message cycles plus half a second (about
5.5 seconds), guidance suggests possible causes. The identified-light bar
counts distinct IDs decoded so far, even if a later check is inconclusive or
an old tracklet leaves the cache.
The count can still change if conflicting evidence revises an ID or the total
LED count changes. It and the 3D viewpoint check are provisional and can lag
behind. A checkmark means a starting pair passed a geometric test, not that
every light or an accurate 3D model is guaranteed. You can stop at any time.
The panel turns green when all IDs are identified. If a check cannot update
the estimate, the previous estimate remains visible and may use older frames.

On devices that provide motion sensors, the browser may request permission at
the start of recording. Rotation is used only to suggest moving more slowly;
visual observations determine 3D readiness. Guidance also works without sensor
access. Live checks process a bounded queue of changed tracklets using up to
five cycles of recent samples. Previously identified lights and a limited set
of older viewpoints are retained for guidance; their estimates can be revised
as evidence changes. Preview tracklets need at least one message cycle;
rejected ones are retried after another cycle of observations or a count/clock
change, rather than repeatedly checking unchanged clutter. Busy scenes or slow
devices can still make checks take longer than one cycle.

The final solve retains tracklets used by live decoding even if the usual
repeat filter or track limit would discard them. It recalibrates on the full
tracks and independently rechecks live-decoded intervals against their full
color samples; conflicting or unconfirmed IDs are not reused. A live starting
pair is reused only if it passes the geometry checks against the final
observations; otherwise the final solve searches for another pair. The model
screen shows both decoded IDs and reconstructed lights: decoding an ID does not
guarantee enough usable viewpoints to recover its 3D position.

Exposure compensation and manual exposure time are offered where the browser
and camera support them. Exposure starts in manual at 2.5 ms when available,
adjusted to the camera's supported range and steps; otherwise it uses auto at
minimum compensation. Manual exposure is capped at 1/60 second or the camera's
maximum, whichever is shorter. White balance is fixed at 6000 K while the
camera is open when supported; otherwise a warning is shown. Exposure is
frozen while recording where the camera permits it. Some Chromium Android
cameras report mode `none` after disabling automatic exposure; when the
reported exposure time matches, the control allows manual adjustment but asks
you to verify it in the preview.

The scan runs locally. Frame analysis finds and tracks bright spots, then
decodes the shared LED color sequence and reconstructs cameras and lights.
Edit `web/config.js` to configure the minimum spot contrast, maximum spots per
frame, retained tracklets, tracklets per LED and spot separation. Lowering `MIN_SPOT_CONTRAST`
can detect dimmer spots but also adds clutter. Higher limits can increase
processing time, memory use and false candidates. The final scan keeps tracks
with at least 30 color samples, rejects those that do not repeat over a code
cycle when long enough to check, and prioritizes the most color samples. The decoder
uses the count from live guidance when available, otherwise it estimates the count
from the best-sampled tracklets. It decodes up to `RETAINED_TRACKS_PER_LED` times that count,
reserving some of the budget for observations across the recording. If the count is
unknown or the selected tracks do not confirm it, it falls back to
`MAX_RETAINED_TRACKS`. Tracklets used by live guidance are also retained and checked.
The decoder calibrates shared colors and timing, then tests the selected tracks
against the code and shuffled-sample confidence thresholds. Closely spaced or overlapping
lights can contaminate each other's color samples. Reconstruction needs enough parallax
and non-flat structure; frames with too few known lights may be skipped.
If reconstruction cannot find a starting pair but decoded lights are available,
the viewer shows an approximate flat projection from the frame containing the
most lights. It does not recover depth or correct perspective, and lights not
visible in that frame are omitted. JSON and C++ exports identify this fallback.
Camera drift, reflections and imperfect detections can distort positions.
Reconstruction refines the cameras using at most `MAX_BUNDLE_POINTS`
spatially and temporally distributed lights (50 by default, configurable in
`web/config.js`), then triangulates the remaining decoded lights with those
cameras. This limits processing cost but errors in the selected lights can
affect the whole model. When no validated live starting viewpoint is available,
independent starting-pose estimates run on up to four workers.

For a dense 500-light recording, try `SPOT_SEPARATION = 4`,
`MAX_SPOTS_PER_FRAME = 1000`, and `MAX_RETAINED_TRACKS = 1500` in
`web/config.js`. Separation is measured on the half-resolution detection
image. Nearby spots use smaller color samples to reduce contamination, but
clipped or overlapping lights may still be missed. These settings increase
memory and processing demands and have not yet produced a complete 500-light
reconstruction.

## Tests

From the project root:

```sh
npm test
```

Tests require Node.js and a C compiler. Some tests also require FFmpeg,
FFprobe, and optional recordings and annotations in `test/test_data/`; they
are skipped if the files are absent. The test suite does not validate ESP-IDF
builds, real-device camera behavior or absolute 3D accuracy.

Run the headless video regressions separately with:

```sh
node --test test/regression.test.js
```

They use the viewer's keyframe mapper with the recordings and baselines listed in `test/regression-tests.js`,
report tracking and decoding counts, and check decoded and reconstructed
coverage, previously decoded IDs, reprojection error, and total processing time
(at most 20% above the baseline). They report timings for individual stages and
when a decoded count differs from the case's stated LED count, even if it
matches the measured baseline. Timings use Node, FFmpeg, four analysis workers
and four starting-pose workers, not browser video decoding, and are sensitive to machine speed and load.
Missing recordings are skipped. To measure
new baselines, run with `RECORD_REGRESSION_RESULTS=1`; review the reported
results and settings before updating the case baselines. The current baselines
were measured with the keyframe mapper, `MAX_RETAINED_TRACKS = 4000` and
`RETAINED_TRACKS_PER_LED = 10`; the per-LED allowance can raise the limit.
These tests can take several minutes and do not verify decoded IDs against
ground truth or absolute 3D accuracy.

Use `PROFILE_PROGRESS=1 node --test test/regression.test.js` to report
reconstruction phase durations and progress checkpoints. The viewer's
progress estimates are calibrated from these recordings and allow extra room
for remaining viewpoints; individual scans and devices can differ.

To compare the default offline SLAM-style keyframe mapper with the full-frame
SfM solver on the same decoded observations, run:

```sh
COMPARE_RECONSTRUCTION=1 node --test test/regression.test.js
```

The diagnostics include per-stage wall times, point and camera counts, and
reprojection errors on each model and their common observations. Both paths
share the initial frame grouping; its time is shown in both totals. This runs
both solvers, so the complete test takes longer than the usual regression.
The default mapper uses alternating keyframes, restores views for sparsely
observed IDs, and performs local bundle adjustment during mapping followed by
global refinement. If keyframe initialization fails, it retries full-frame SfM
before falling back to a flat projection. The mapper is experimental, not a
full SLAM system with explicit loop-closure detection. Lower reprojection error
does not prove more accurate 3D positions, and coverage may differ from SfM.

## Optical protocol v2

The firmware and viewer use protocol v2:

- Five colors: red, green, blue, yellow and magenta; all LEDs stay lit.
- A frame is 28 slots, repeating forever. The symbol period is 60 ms for
  all LED counts. Large strips must finish updating within this period.
- Two colors make one symbol of GF(23) (`5 * first + second`, always below
  23).
- Slots 0-19 encode the LED index as 10 evaluations of a polynomial whose
  three coefficients are the base-23 digits of the index, plus a fixed offset
  per symbol. Any 3 correct symbols determine the index.
- Slots 20-27 encode the LED count as 4 symbols in the same way. Every LED
  sends the same count.
- There is no marker. The decoder searches for the cycle start and uses the
  shared clock to combine observations.

`web/code.js` implements the encoder in JavaScript; `test/code.test.js` checks
it against the firmware encoder.
