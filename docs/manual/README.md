# Mapper3D user manual

Mapper3D turns a video of your LEDs into a list of their positions. Use the
coordinates to make spatial patterns on an organic shape, such as a costume
or a Christmas tree.

Instead of setting up a tripod, synchronizing the camera with the LED
controller, or mapping pixels one by one, you can walk around your project
with a camera. Mapper3D identifies the lights from their changing colors and
reconstructs their positions automatically. You can scan directly in the
browser, or record a video and process it later on your phone or a computer.


<img src="https://yorenschriever.github.io/pixelmapper3d/docs/manual/images/capture.jpeg" width="33%"><img src="https://yorenschriever.github.io/pixelmapper3d/docs/manual/images/process.jpeg" width="33%"><img src="https://yorenschriever.github.io/pixelmapper3d/docs/manual/images/model.jpeg" width="33%">

## Try it with an example video

You don't need LEDs or firmware to try Mapper3D with a recording.

[Download demo grid video here](https://yorenschriever.github.io/pixelmapper3d/docs/manual/video/zigzag-demo.mp4)

[Download demo spiral video here](https://yorenschriever.github.io/pixelmapper3d/docs/manual/video/spiral-demo.mov)

1. Open [mapper.hyperhyper.org](https://mapper.hyperhyper.org/) in a recent
   version of Chrome on your phone or computer.
2. Open the three-dot menu and choose **Upload video**. If the camera is
   unavailable, use the **Upload video** button instead.
3. Select the downloaded example MP4. The video replays while Mapper3D
   analyzes it; then the processing screen appears. Keep the tab open until
   the model appears.
4. Rotate and inspect the model. The intended result for the example is all
   LEDs reconstructed, although results can vary between devices and runs.
5. Open the model's three-dot menu and choose **Export Pixelblaze Map** to
   download a simple list of coordinates. See [Export](#export-your-coordinates)
   for other formats.

# Results

Tree during mapping and the resulting model:

<img src="https://yorenschriever.github.io/pixelmapper3d/docs/manual/images/tree.png" width="50%">

Same tree displaying horizontal and vertical patterns:

<img src="https://yorenschriever.github.io/pixelmapper3d/docs/manual/images/tree-show1.jpeg" width="50%"><img src="https://yorenschriever.github.io/pixelmapper3d/docs/manual/images/tree-show2.jpeg" width="50%">

The upload requires a non-fragmented MP4 with a codec the browser can decode.
If your device struggles, copy the file to a more powerful computer and
process it there. Processing happens locally in the browser; the video is not
sent to a server for analysis.

## Map your own project

### 1. Prepare the LEDs and controller

You will need:

- An ESP32, a USB data cable, and a computer for flashing firmware.
- An individually addressable LED strand, such as WS2812B, assembled in its
  final shape. Mapper3D works best with distinct, small LEDs separated by
  visible gaps. Diffused strips and pixels placed very close together can be
  difficult to distinguish.
- A power supply suitable for the LED voltage and total current, with wiring
  and connectors rated for the load.
- A phone or camera to record the project, and a device running a supported
  browser to process it.

Connect the ESP32 data GPIO to the strand's **data input**, not its output.
Connect the ESP32 ground and LED power-supply ground together, and provide
appropriate data-level shifting where needed. Power the LEDs from their
suitable supply, not from the ESP32 board. Large installations may need
multiple power injection points and appropriately sized wiring. Disconnect
power before changing connections, check polarity and voltage, and follow
the LED and power-supply manufacturers' safety guidance.

Install the Mapper3D beacon firmware using one of these guides:

- [Arduino IDE or PlatformIO](arduino.md)
- [ESP-IDF](esp-idf.md) — used for the 500-LED test described below
- For WLED controllers, the [WLED UDP beacon](docs/manual/wled-udp.md) streams
the same symbols over UDP without the need to flash firmware.

Set the correct LED count and data GPIO for your project. By default, the
firmware flashes all LEDs **red, green, then blue** at startup, before the
strand cycles through changing colors. If the startup colors appear in a
different order, check the firmware's color-order setting and reflash. See
your firmware guide for details: the ESP-IDF setting affects the startup
flash only, not the normal beacon output.

The browser does not need a wired or wireless connection to the ESP32: it
reads the IDs and LED count from the lights.

### 2. Capture the project

Choose either live scanning or a separate recording. In both cases, leave the
project powered and running the beacon firmware throughout filming.

To get useful depth, move the camera **sideways** between viewpoints, rather
than only rotating it in place. Move slowly, keep some of the same LEDs in
view as you move, and film around accessible sides of the project. Make
hidden LEDs visible from another angle where possible. Avoid changing the
shape of the project during the capture.

Make the LEDs stand out from the background, but avoid bright blobs that
overlap or look white: their colors need to remain visible. Reflections can
look like extra lights. Adjust LED brightness, camera exposure, lighting or
distance if needed.

#### Scan live

1. Open [mapper.hyperhyper.org](https://mapper.hyperhyper.org/) on your phone
   in Chrome. Allow camera access and choose the camera if necessary.
2. Point it at the project, check that the LED colors are visible, and tap
   the record button. If offered, motion permission helps warn you when you
   move too quickly; scanning still works without it.
3. Hold the camera still until the LED count is identified, then move slowly
   sideways while keeping overlapping lights in view. Follow the on-screen
   guidance.
4. Tap the button again to stop and start processing. Keep the tab open until
   the result appears.

The identified-light count is a live estimate, not the number of final 3D
positions. A green bar or a checkmark for enough viewpoints does not
guarantee every LED will be reconstructed accurately. You can stop even if
the count is incomplete.

#### Record now, process later

Record a video using your camera app while moving as described above. Save it
as a supported MP4, then choose **Upload video** in Mapper3D, either on the
same device or after copying the file to another computer.

One tested recording used ISO 100, a 2 ms (1/500 s) shutter, 6000 K white
balance and an f/1.8 aperture. Treat these as a starting point, not a
requirement: available settings and lighting vary. Check the recording for
clear, separate colored LEDs. Very short exposures can capture only part of
an LED's brightness cycle and distort its color; if colors flicker or decode
poorly, try a longer exposure without introducing motion blur.

### 3. Inspect the result

Drag to rotate, pinch or use the mouse wheel to zoom, and use two fingers or
shift-drag to pan. Tap a light to see its index. The three-dot menu can show
or hide the string, indices and camera path.

The result reports both decoded IDs and reconstructed lights. An ID can be
decoded without having enough usable viewpoints to calculate its 3D
position. If the result says **Approximate flat projection**, reconstruction
could not find a suitable 3D starting pair: this is a single-view fallback
without recovered depth or corrected perspective. Capture again from more
distinct viewpoints if you need 3D.

In one test with 500 WS2812B LEDs, an ESP32 and Chrome on a Samsung S22+,
about 97% of the positions were reconstructed; the remaining exported
positions were interpolated. Occlusion was a likely contributor. This is an
example, not a guarantee of coverage or accuracy.

### 4. Export your coordinates

Open the model's three-dot menu:

- **Export JSON** downloads the full model data, including the reconstructed
  points and camera information, rather than a filled-in coordinate list. This is the richest data format. These files can be opened by the mapper again to view the model again and run new exports.
- **Export Hyperion** downloads `mapper3d.hpp` with a C++ `PixelMap3d`
  initializer when positions were reconstructed in 3D, or a 2D `PixelMap`
  initializer with only `x` and `y` when only a flat projection was recovered.
- **Export Pixelblaze Map** downloads a JSON array of `[x, y, z]` positions in
  LED index order. This is also a convenient format to adapt for your own
  software. See the [Pixelblaze mapping documentation](https://github.com/simap/pixelblaze/blob/master/README.mapper.md)
  for using a map in Pixelblaze.
- **Export xLights Model** downloads a compressed custom `.xmodel` for
  xLights 2024.13 or newer. In xLights, create a custom model and import the
  file. Choose low, medium or high resolution in the export panel; Mapper3D
  recommends the smallest option meeting its adjustment target, or the option
  with the smallest maximum adjustment if none meets it. The table shows grid
  dimensions, cell count, the largest position adjustment as a percentage of
  typical nearest-neighbor spacing, and how many colliding LEDs were moved to
  another cell. More cells generally mean less grid distortion but more xLights
  memory use and rendering work. Choose an option and download, or cancel to
  keep inspecting. **Export as 2D model** discards depth after applying the
  preview's rotation, producing an orthographic view with one xLights layer.
  It is enabled and locked for an approximate flat projection.
  The grid is limited to 1,000,000 cells, with at most 1,000 cells per axis;
  this is a provisional budget, not an xLights guarantee. The exporter aims
  for at most 25% of typical spacing in position adjustment and warns if that
  target cannot be met; this does not measure scan accuracy. Inspect the
  result in xLights, especially after a warning. A model with multiple
  completely coincident positions and no
  spatial extent cannot be exported.
- **Export WLED Map** downloads a `ledmap.json` for WLED's 2D matrix effects.
  The current preview rotation is flattened orthographically: depth is lost.
  Choose low, medium or high resolution in the same grid-options panel.
  It shows grid dimensions, cells, maximum adjustment relative to typical
  spacing and collision moves, and recommends an option. Every LED is assigned
  its own cell; `-1` marks gaps. A higher resolution can improve accuracy but
  uses more controller memory and effect processing time. Choices can coincide
  at the budget limits. The provisional limit is 1,536 cells and 128 per axis,
  not a guarantee that a particular WLED device can handle the map. Some
  firmware or devices have smaller memory or matrix limits; use a lower
  resolution or a smaller model if loading or effects fail. Models exceeding
  the cell budget, or multiple LEDs with no projected spatial extent, cannot
  be exported.
  In WLED configure the physical LED count and enable a 2D matrix with the
  selected width and height, then upload `ledmap.json` through the device's
  `/edit` page and restart WLED. Check the matrix segment and 2D effects.
  The physical LED order must match the scanned indices. See
  [WLED mapping](https://kno.wled.ge/advanced/mapping/).
- **Export FastLED** downloads one file at a time:
  - **ScreenMap** offers C++ `vec2f` or JSON for FastLED's 2D visualization.
    The C++ header includes an example of attaching the map with
    `setScreenMap`. The JSON uses the named `mapper3d` map accepted by
    `fl::ScreenMap::ParseJson` in FastLED versions that support that API.
    ScreenMaps do not automatically make physical LED effects spatial.
  - **Raw coordinates** offers 2D or 3D C++ arrays in LED index order for
    custom effects; 3D is unavailable for a flat-only scan. Choose `float`,
    `int8_t`, or `uint8_t`. A 32-bit float typically needs four bytes per
    coordinate; integers need one byte but round positions and can give nearby
    LEDs the same coordinates. Values remain separate per LED. The integer
    headers provide `mapper3dStep` and `mapper3dOffset`: recover an approximate
    normalized coordinate as `stored * mapper3dStep + mapper3dOffset`.
    All axes share the same scale. Signed values use -127 to 127 and keep zero;
    unsigned values use 0 to 255 and may round zero to a nearby value.
    Integer arithmetic may require wider types, and RAM versus flash storage
    depends on the controller and toolchain.

  Both use the current preview rotation. ScreenMap and 2D coordinates discard
  rotated depth without perspective; the viewing angle can therefore have a
  large effect. For ScreenMap, `x` points right and `y` down to match the
  visualizer. For raw 2D coordinates `x` points right and `y` up; in 3D
  `x` points right, `y` is depth and `z` points up.


The Pixelblaze, Hyperion, xLights, WLED and FastLED exports provide one position per configured LED.
Missing positions are estimated by interpolation along LED index, or
extrapolated at the ends; they are not measured positions and can be
misleading on irregular shapes. The model JSON retains only reconstructed
points. Check the reconstructed count before relying on a complete-looking
export. xLights and WLED additionally quantize positions to integer grids, so
they cannot preserve exact floating-point coordinates.

Spatial exports are centered and leveled, with the farthest reconstructed
light at distance 1; they are not in meters. Their orientation matches the
model's current rotation on screen when you export; panning and zooming do not
change the coordinates. For another export format, contact
[yoren@ocelot.nl](mailto:yoren@ocelot.nl).

## Troubleshooting

| Problem | Try this |
| --- | --- |
| LEDs do not light or show the wrong colors | Disconnect power and check supply voltage, ground, data input, GPIO, LED count, chipset and color order. Check the firmware's serial output. |
| Camera will not open | Use the HTTPS hosted site, allow camera permission, and check whether another app is using the camera. You can still choose **Upload video** if no camera is available. |
| LED count is not found | Hold still for several seconds. Check that the beacon is running and that LEDs are distinct, colorful and contrasted against the background. Reduce exposure or LED brightness if they are clipped to white. |
| Few lights are reconstructed | Reveal occluded lights, move slowly through more viewpoints with overlap, and avoid reflections and motion blur. Decoding an ID alone is not enough for 3D. |
| Only a flat projection appears | Move the camera sideways through more distinct viewpoints, keeping shared lights visible. A nearly flat arrangement or too little parallax can make 3D reconstruction difficult. |
| xLights export warns about position adjustments | Inspect the imported model. Closely spaced or interpolated LEDs may need more grid resolution than the budget allows; recapture missing lights or use a coordinate export if accuracy is essential. |
| WLED map does not load or effects are slow | Check the physical LED count, 2D matrix dimensions and segment, then try a lower-resolution map. Firmware and available memory may limit usable matrix size. |
| Video cannot be opened | Try current Chrome and a non-fragmented MP4 with a supported codec. A file extension alone does not guarantee codec support. |
| Processing is slow or runs out of memory | Keep the tab open, close other apps, or process a saved recording on a more powerful machine. Dense scenes and long recordings need more resources. |

The firmware protocol allows up to 10,000 LEDs, but that count has **not**
been tested. Large installations are experimental: timing, memory, power,
and detection limits may prevent them from working. Some detection settings
may need changes in `web/config.js` in a locally run copy; they cannot be
changed through the hosted viewer's interface.
