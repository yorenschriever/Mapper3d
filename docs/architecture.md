# Architecture overview

This is a guide to following a normal moving-camera scan through the code.
For the mathematics and protocol details, see [the algorithm](../algorithm.md).

## The big picture

The beacon firmware repeatedly displays each LED's index and the strip's count
as colors. The browser observes those lights and turns the recording into a
model:

```text
Camera stream or MP4
        |
        v
Timestamped frames -> analyze spots -> track spots over time
                                            |
                        live camera only    +--> provisional live guidance
                                            |        |
                                            |        v
                                            |   evidence and starting pair
                                            v        |
                                      select tracks <+
                                            |
                                            v
                                   decode IDs and count
                                            |
                                            v
                                reconstruct and display model
```

The live branch runs during capture; final decoding and reconstruction run
after capture ends. Live results are provisional: the final solve rechecks
live evidence and validates any proposed starting pair.

## Follow a scan through the code

1. **Start in the UI.** [`web/ui/app.js`](../web/ui/app.js) calls `scan()` for
   a camera stream or file, displays progress, and shows the returned model or
   an error. [`web/ui/camera-screen.js`](../web/ui/camera-screen.js) manages
   the camera and its controls.
2. **Open the source.** `scan()` and `scanSource()` in
   [`web/scan-app.js`](../web/scan-app.js) coordinate the scan. Live camera
   frames come from `videoFrames()` in [`web/capture.js`](../web/capture.js);
   uploaded MP4 frames come from `openVideoFile()` in
   [`web/file-video.js`](../web/file-video.js). Both provide timestamped RGBA
   frames to the same tracking path.
3. **Analyze frames.** `trackFrames()` in [`web/scan.js`](../web/scan.js)
   submits frames to the `AnalysisPool` in [`web/pool.js`](../web/pool.js).
   [`web/analyze-worker.js`](../web/analyze-worker.js) runs `analyzeFrame()`
   from [`web/analyze.js`](../web/analyze.js), which detects spots and, where
   possible, measures their colors.
4. **Build tracklets.** `orderedMap()` in [`web/scan.js`](../web/scan.js)
   allows frame analysis to run concurrently but yields results in input
   order. `SpotTracker` in [`web/track.js`](../web/track.js) links spots across
   frames into tracklets. A tracklet is an image-space path, not yet a known
   LED ID; it can contain position samples without usable color.
5. **Select and decode tracks.** Once capture ends, `solve()` in
   [`web/scan-app.js`](../web/scan-app.js) sends selected tracks and any live
   evidence to [`web/solve-worker.js`](../web/solve-worker.js). If no usable
   live count is available, the worker first estimates one from a sample of
   tracks. `decodeBudgetedTracks()` in [`web/scan.js`](../web/scan.js) selects
   the decoding budget and handles its fallback; the color and code decoding
   itself is in [`web/decode2.js`](../web/decode2.js).
6. **Reconstruct and show the model.** The solve worker groups decoded
   observations by frame using `framesFromTracks()` and calls
   `reconstructSlamParallel()` in [`web/reconstruct.js`](../web/reconstruct.js).
   Geometry and optimization are in [`web/sfm.js`](../web/sfm.js); pose
   workers can help with the starting-view search. If initialization fails,
   reconstruction retries with all viewpoints and may return an approximate
   flat projection. The resulting model returns to the UI, where
   [`web/ui/model-screen.js`](../web/ui/model-screen.js) displays it and offers
   exports. [`web/ui/export.js`](../web/ui/export.js) interpolates missing
   positions for spatial exports and quantizes the rotated preview into a bounded
   sparse xLights custom-model grid, optionally flattening depth, or a smaller
   dense 2D WLED map, and reports collisions and position error. It also
   exports a FastLED ScreenMap or 2D/3D coordinate array.

## The live-guidance side path

During a camera scan, `trackFrames()` reports changed tracklets back to
`scanSource()`. [`web/live-guidance.js`](../web/live-guidance.js) queues
eligible tracklets and prepares snapshots of recent samples. A separate
[`web/live-feedback-worker.js`](../web/live-feedback-worker.js) attempts
decoding and checks for a viable starting viewpoint. The UI receives estimates
while recording continues.

At the end of capture, the scan waits for an in-flight live check, retains
tracks that supplied evidence, and passes that evidence and the suggested
starting pair to the final solve. Final decoding checks the evidence against
the full tracks; reconstruction validates the pair before using it. File
uploads follow the main pipeline without this live-guidance branch.

## Data and execution boundaries

| Boundary | Data passed on |
| --- | --- |
| Source to analysis | `{ width, height, data, time }`: RGBA pixels and a timestamp in milliseconds |
| Analysis to tracking | Spots with image coordinates and optional color `features` |
| Tracking to decoding | Tracklets containing timestamped positions and optional color features |
| Decoding to reconstruction | Accepted LED indices, confidence margins and position samples |
| Reconstruction to UI | Model with points and camera poses, or a flat projection |

The scan coordinator and UI run on the browser's main thread. Frame analysis,
live feedback and the final solve use separate workers; the final solve can
also use pose workers. The analysis pool transfers pixel buffers to workers,
and results are consumed in frame order even if workers finish out of order.
The live camera also has a frame queue; the guidance queue is separate and
holds tracklets, not frames.

The UI's **stop** signal ends capture so the scan can be solved; **cancel**
abandons the scan. Progress and diagnostics cross the worker boundaries
alongside the data flow; [`web/diagnostics.js`](../web/diagnostics.js) records
scan state to help explain failures.

## Related paths

- [`firmware/`](../firmware/) contains the beacon implementations;
  [`web/code.js`](../web/code.js) defines the matching browser-side protocol.
- [`web/debug.js`](../web/debug.js) and its workers implement a separate
  diagnostics page, not the normal UI scan.
- `scanStationary()` in [`web/scan.js`](../web/scan.js) is a separate
  two-pass API, not the moving-camera pipeline described above.
- [`scripts/serve.js`](../scripts/serve.js) serves the browser app; the scan
  itself runs locally in the browser.
- [`test/`](../test/) contains focused tests for capture, decoding, guidance,
  reconstruction math and UI behavior.
