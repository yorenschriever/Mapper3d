# Mapper3D: decoding and reconstruction algorithm

This document describes the **implemented protocol v2 and moving-camera scan**,
not an idealized or guaranteed-accurate 3D scanner. It is intended as a
language-independent implementation guide. The browser implementation is the
reference when this description and the code disagree. Important entry points
are [`web/scan.js`](web/scan.js), [`web/decode2.js`](web/decode2.js),
[`web/reconstruct.js`](web/reconstruct.js), and [`web/sfm.js`](web/sfm.js).
The firmware protocol is in
[`firmware/esp-idf/main/protocol.c`](firmware/esp-idf/main/protocol.c).

## 1. Overview and terminology

The LEDs repeatedly transmit their zero-based index and the total LED count
using color. A moving camera observes many overlapping subsets of the lights.
The scanner:

1. Obtains timestamped images and detects bright, spatially localized spots.
2. Measures a color descriptor for each suitable spot and links detections
   across frames into **tracklets**. A tracklet is a continuous image-space
   observation, not an LED identity; many tracklets can describe the same LED.
3. Rejects poor candidates, learns the recording's color appearance and
   shared code phase, decodes IDs and the count, and verifies confidence.
4. Combines compatible observations of each decoded ID by frame, estimates
   camera poses and a sparse 3D model, and triangulates other lights.
5. Optionally recovers further IDs using the now-known count. If geometry cannot
   be initialized, a flat fallback can be shown; it is not a 3D reconstruction.

All timestamps used for color decoding must be on the same continuous
millisecond clock. Image coordinates are pixels, with x increasing right and y
increasing down. Firmware and camera are **not synchronized**: the decoder
searches the unknown phase. The code period is fixed; this is not a generic
variable-rate decoder.

Important distinctions:

* A detection can be useful for geometry without having a usable color.
* Decoding an ID does not imply enough views exist to triangulate it.
* A decoded reflection can carry a correct ID but the wrong 3D location.
* Camera positions and object coordinates are relative; monocular geometry
  cannot determine absolute metric scale without an external reference.
* The RGB colors are learned per recording, not assumed to be the nominal
  values emitted by the LEDs.

## 2. Optical encoder and shared clock

### 2.1 LED colors and timing

There are five colors, represented by integers `0..4`:

| Number | Color | RGB channels on |
|---:|---|---|
| 0 | red | R |
| 1 | green | G |
| 2 | blue | B |
| 3 | yellow | R, G |
| 4 | magenta | R, B |

These are distinct chromatic patterns built from ordinary RGB LEDs. Five
colors give 25 ordered two-color pairs, enough to encode 23 field elements.
All LEDs stay illuminated, which allows spot tracking even while transmitting
different symbols. Cyan, white and off are not protocol colors. The code does
not establish experimentally that this particular palette is optimal; in
practice cameras may clip the core to white or merge colors, so the scanner
learns the observed colors and uses the surrounding glow.

Every LED changes color once every **60 ms**. All LEDs share the same position
in a **28-slot**, 1,680 ms repeating frame. There is no synchronization marker.
Slots 0–19 encode an individual LED index and slots 20–27 encode the common
strip count. Count is 1–10,000, and index is 0 through count minus one.
The firmware precomputes the words and advances all LEDs together. The
ESP-IDF implementation stops if generating and transmitting a frame exceeds
the 60 ms deadline; long strips and hardware timing must therefore be tested.
Startup RGB flashes, if enabled, are not part of the code.

### 2.2 Reed–Solomon evaluation code

Arithmetic is modulo the prime 23, i.e. in GF(23), **not** the more common
GF(256) byte-oriented Reed–Solomon implementation. For an integer `v`, let

```
d0 = v % 23
d1 = floor(v / 23) % 23
d2 = floor(v / 529) % 23
p(x) = d0 + d1*x + d2*x*x  (mod 23)
offset = [17, 3, 11, 20, 6, 14, 1, 9, 22, 12, 5, 18, 8, 15]
```

For the index, emit `symbol[j] = (p(j+1) + offset[j]) % 23`
for `j = 0..9`. For the count, evaluate its own polynomial at `j+1` for
`j = 0..3` and add `offset[10+j]`. For each symbol `s`, emit first
`floor(s/5)`, then `s%5`. Thus pairs representing 23 and 24 never occur.
The offsets are fixed whitening: they avoid long constant-color runs for low
indices; remove them before ordinary polynomial interpolation.

An unoffset quadratic is determined by any three distinct evaluations.
Distinct index words differ in at least 8 of 10 symbols (minimum distance 8);
the four-symbol count word has minimum distance 2. This describes the
underlying code, **not** a promise that the actual soft decoder always
corrects a given number of color errors. The implementation scores all
permitted words instead of calling a generic Reed–Solomon library.

Interoperability test vector for index 0, count 1:

```
index symbols: 17 3 11 20 6 14 1 9 22 12
count symbols:  6 19 9 16
28 colors:      3 2 0 3 2 1 4 0 1 1 2 4 0 1 1 4 4 2 2 2 1 1 3 4 1 4 3 1
```

The field has `23^3 = 12,167` possible quadratic coefficient triples; only
indices `0..9999` and counts `1..10000` are valid protocol values. Tests compare
the browser and C encoders in [`test/code.test.js`](test/code.test.js).

## 3. Image input and per-frame observations

Images are timestamped RGBA frames. The main moving scan analyzes each frame
once, retains compact detections and descriptors rather than whole images, and
tracks in timestamp order. Video files use a sequential MP4/WebCodecs
demux/decode path; browser camera capture and file replay have different
acquisition constraints. See the capture and concurrency chapters below.
The separate `scanStationary` API in [`web/scan.js`](web/scan.js) is a
different two-pass algorithm: find fixed candidates from the entire stationary
recording, then reread every frame to sample each candidate. It is not the
normal moving-camera tracking pipeline.

### 3.1 Spot detection

The moving scanner uses [`web/analyze.js`](web/analyze.js). For each full-size
RGBA pixel calculate `level = R + G + B + 3*min(R,G,B)`. Average each 2x2
block into a half-resolution float image, discarding an odd trailing row or
column. Separable box-blur that image with radii 1 and 5 (3x3 and 11x11),
clamping at image boundaries. Contrast is small blur minus large blur.

For each half-resolution pixel at least two pixels from the image boundary,
accept a candidate if contrast is at least **40** and its small-blur value is
not smaller than any of its four axial neighbors. Sort by decreasing
contrast; greedily keep at most **1,000**, rejecting a candidate when both
`abs(dx) < 5` and `abs(dy) < 5` relative to a kept candidate. This is a
square separation test, not a Euclidean radius. These defaults are
configurable in [`web/config.js`](web/config.js).

Refine each kept position in the full-size image: search the clipped rectangle
`[2*x-4,2*x+5] x [2*y-4,2*y+5]` for minimum and maximum `level`. Let
`threshold = min + 0.7*(max-min)`. Average coordinates weighted by
`max(level-threshold,0)`; fall back to `(2*x,2*y)` if the weight is zero.
This handles saturated flat-topped highlights better than choosing one pixel.
Keep contrast and full-resolution floating-point coordinates.

### 3.2 Decide whether a color descriptor is usable

A detection is retained for tracking even if its color is unusable, in which
case `features` is null. For an isolated spot, sample a grid every 2 pixels
within a square of radius 12 around the rounded center. Using Chebyshev
distance, take near pixels at distances 3–6 and far pixels at distances 7–12.
Subtract mean far RGB from mean near RGB. If the norm is below 8 or either
ring has no pixels, colorfulness is zero; otherwise subtract the vector's
mean channel and divide the residual norm by the original norm. Require
colorfulness **>= 0.08**. This rejects grey glints while retaining location
observations.

If another detected spot is within **20 full-resolution pixels**, normal
glow rings risk mixing two LEDs. Instead average RGB in a clipped 5x5 core,
require the same 0.08 normalized chroma test, and create a 10-component
descriptor consisting of normalized RGB, `min(R,G,B)/max(R,G,B)`, then
normalized RGB twice more. This is less informative but limits cross-talk.

### 3.3 Isolated-spot color descriptor

The full descriptor has 10 floating-point components. Its implementation is
[`web/stationary.js`](web/stationary.js); its geometry is deliberately based
on the glow, because a bright center is often clipped to white.

1. Estimate a sampling scale. Use `max(R,G,B)` in a 3x3 neighborhood as the
   peak. Sample 16 equally spaced directions on each integer radius, rounding
   positions and ignoring out-of-image points. The median at radius 24 is
   background. If peak minus background is below 20, scale is 1. Otherwise,
   from radii 1 through 24, stop at the first ring with fewer than 8 valid
   samples or median below `background + 0.6*(peak-background)`; use the last
   passing radius divided by 4, clamped to `[1,4]`.
2. Read a 31x31 RGB patch centered at the rounded spot, with coordinates
   spaced by that scale. Use direct pixels for scale 1, bilinear interpolation
   otherwise, and mark out-of-image pixels invalid. Values are stored as bytes.
3. Find the largest RGB sum in the central 13x13 region. Within distance 8 of
   that pixel, find pixels whose minimum RGB channel is at least 170. Their
   minimum-channel-weighted centroid is the highlight center; their maximum
   distance from the initial peak is its radius. If none qualify, use the
   peak and radius zero.
4. Within distance 6 of the highlight center, take the six valid pixels with
   highest RGB sum and average each channel to obtain `peakRGB`. Components
   0–2 are `peakRGB / norm(peakRGB)`, with a zero-safe divisor; component 3
   is `min(peakRGB)/max(peakRGB)`, also zero-safe.
5. Estimate local background separately per channel as the median in the
   annulus from `highlightRadius+9` to `highlightRadius+12`. Empty medians
   are zero. Relative to the highlight boundary, compute average RGB minus
   background in the inner ring `[0,3)`, excluding pixels with any channel
   >= 250, and the outer ring `[3,7)` without that exclusion. Normalize each
   3-vector to unit length, using divisor 1 for a zero vector. These are
   components 4–6 and 7–9.

Keep negative background-subtracted components; they are part of the feature
space. Clipping, nearby LEDs, autofocus, exposure and white balance can all
change the measured descriptor, which is why calibration is per recording.

## 4. Tracklet preselection for decoding

Tracking itself is described below. Each tracklet contains chronological
samples `{time, x, y, features?}`. Only samples with descriptors participate
in color decoding; samples without descriptors still provide image positions.
The normal final scan requires at least **30 described samples**. Tracks ending
before this minimum can be discarded immediately rather than retained.

To reject clutter before applying the track cap, measure whether descriptors
repeat at the 1,680 ms code cycle:

* If fewer than two colored samples or duration is less than `1.2*1680 =
  2016 ms`, return the neutral score 1: the track is **not proven** to repeat.
* Otherwise sample an 8 ms grid from the first to the last observation, using
  the first observation at or after each grid time. Compute the global mean
  of each feature across the grid. Compare the mean-centered grid to itself
  shifted by `round(1680/8) = 210` positions. Score is the dot product divided
  by the product of the two vector norms, summed across all pairs and feature
  dimensions; return -1 if either norm is zero.
* Retain a long-enough track only if score >= **0.1**. A higher **0.2** score
  marks candidates eligible for loose missing-ID filling. A **0.35** score is
  used for calibration retries. A short track's score of 1 is neutral, not
  real repeat evidence.

Tracklets are ranked by number of colored samples. To estimate count, decode
up to the best **32**. If live guidance already has a count, that can supply
the budget instead. Retain up to `max(4000, 10*count)` candidates when count
is valid, or 4,000 when it is unknown. Normally decode at most `10*count`
when the count is known, otherwise 4,000. For a known-count budget, take the
best 75% by sample count and spread the remaining 25% evenly over the start
times of the other tracks, preserving later viewpoints. Live-evidence tracks
are added even if this exceeds the cap. If the selected tracks do not confirm
the proposed count, retry with the ordinary 4,000-track limit, again retaining
live evidence. See [`web/scan.js`](web/scan.js) for the exact selection.

## 5. Fold samples and calibrate colors and phase

### 5.1 Phase folding

For each tracklet, fold descriptor samples using absolute capture time:

```
cycle = 28 * 60 = 1680 ms
phase = ((time % cycle) + cycle) % cycle
bin = floor(phase / cycle * 224)
```

There are **8 bins per slot**, hence 224 bins. Average each descriptor
dimension within each bin; an empty bin is null, not a zero observation.
To represent slot `s` for proposed rotation `r`, average its occupied central
bins `(r + 8*s + b) % 224` for `b=2,3,4,5`. Averaging the center reduces
color transitions and rolling exposure effects. Missing slots contribute no
color preference later. Phase is shared across lights, so even tracklets at
different times can contribute.

### 5.2 Five clusters and candidate color assignments

Pool all nonempty folded bins from the calibration tracklets. Run 5-means in
the 10-dimensional descriptor space, with squared Euclidean distance,
k-means++ seeding, at most **30 iterations**, and **6** deterministic
pseudorandom restarts; retain the least total squared error. Empty clusters
keep their previous center. A second candidate uses hue initialization:

* Let `r=f[4]+f[7]`, `g=f[5]+f[8]`, `b=f[6]+f[9]`. Compute hue with
  `atan2(sqrt(3)*(g-b), 2*r-g-b)` in degrees modulo 360, and chroma divided
  by RGB-vector norm. Require ratio > 0.3 and at least 15 colorful points.
* Cluster hues circularly for 15 iterations from nominal centers
  `[0,120,240,60,300]` degrees. Average sine and cosine to update each center.
  Initialize each full descriptor center using the mean of colorful points
  less than 20 degrees from that hue, or all colorful points if none qualify.
  Run 5-means on all descriptors from those centers.

Neither clustering alone identifies which cluster means which protocol color.
For each candidate model, try all **224 rotations** and all **120
permutations** mapping cluster labels to colors, using the first at most
**12** calibration tracks, which should be ordered by reliability. For each
track, classify the 20 index slots by nearest center. An empty slot is
temporarily assigned cluster 0 for this search. Score each 20-color sequence
by its best agreement with an index codeword; sum agreement over tracks.
Choose the highest-scoring model, rotation and permutation. Ties keep the
first encountered candidate.

The agreement calculation converts each pair to `5*a+b`, rejects 23 and 24,
subtracts its offset modulo 23, and enumerates all `C(10,3)=120` triples.
Lagrange interpolation determines a quadratic from every valid triple.
Count identical quadratics; a polynomial agreeing at `k` positions generates
`C(k,3)` identical triples. Return the largest corresponding `k` in 3..10,
or zero if no valid triple. The code uses precomputed interpolation weights
and stamped arrays to make the large hypothesis search feasible.

If the count cannot be established, decoding may retry calibration using
only tracks spanning at least 2,016 ms with repeat score >= 0.35. If fewer
than three tracks decode, it may retry with all score >= 0.35, including
short tracks. A retry needs at least three tracks and must be a proper subset.
Prefer a result with known count, then the one with more accepted tracks;
every track is still decoded, only the calibration subset changes.

## 6. Soft ID decoding and count consensus

### 6.1 Classifier and likelihoods

Map cluster centers to the five colors. Fit one shared diagonal variance:
for each nonempty calibration bin, assign it to the nearest color mean and
accumulate squared residuals per dimension, divided by the number of bins.
Floor each variance at **0.001**. For a slot descriptor `f`, color `c` has
relative log likelihood

```
L(c | f) = -sum_d((f[d]-mean[c][d])^2 / (2*variance[d])) / 3
```

The divisor 3 is the default temperature. Gaussian normalizers are common
across colors and omitted. An empty slot gets five zeros: no evidence for
or against any color. This diagonal Gaussian is a pragmatic model, not a
guarantee that real camera noise is Gaussian.

### 6.2 Score every valid word

For a symbol value `v=0..22` in position `j`, score the pair as
`L(slot 2j, floor(v/5)) + L(slot 2j+1, v%5)`. Precompute the protocol
symbols for all `23^3` values. For each index candidate `0..9999`, sum its
ten symbol scores and choose the largest. Confidence is **best score minus
second-best score**; ties have margin zero. This is soft-decision maximum
likelihood over valid candidate words, not hard correction of the nearest
color sequence. Count candidates `1..10000` are scored analogously using
the last four symbols; likelihoods may be summed across tracks.

The scorer can avoid finishing some candidates without changing this
maximum-likelihood result. When every possible score for each of the last
four symbols is nonpositive, the sum after six symbols is an upper bound on
the final score. If that partial score is strictly below the current
second-best score, skip the last four symbols: the candidate cannot change
either winner or runner-up. Do not skip on equality, because ties matter.
The scorer uses this bound only for candidate ranges of at least 2,048; it
samples the first 512 candidates and continues pruning only if at least 60%
were skipped. Otherwise it finishes by ordinary exhaustive scoring, because
branch overhead can outweigh saved work. Positive tail scores also force
ordinary scoring. Shuffled-slot decodes use the same exact procedure.

### 6.3 Empirical acceptance threshold and iterative calibration

A high score alone can arise from random clutter. For each track, shuffle the
first 20 slot likelihood vectors four times using the deterministic seed 7,
decode each shuffled sequence, and sort the resulting margins. The default
threshold is the element at `min(n-1, floor(0.999*n))`; a real track is
accepted only if its margin is **strictly greater**. The count slots remain
unchanged. This is an empirical null for this recording, not a formally
calibrated probability.

From accepted tracks, decode the count independently and discard count votes
with nonpositive margin or count <= the decoded index. Group by decoded index
so fragments of a single LED cannot multiply its vote. Each group contributes
one vote for its most frequent count; a tie in that group contributes none.
The winner must have strictly more than half of all groups and normally needs
at least two distinct index groups. For a one-LED strip only, index 0/count 1
may be accepted from one group if its count margin exceeds all 32 margins
from shuffled count slots. If consensus fails, count is unknown. If known,
reject accepted indices >= count.

Refit the color means using descriptors at index slots whose expected colors
are known from accepted IDs. Each class mean is shrunk toward its previous
mean with weight 5; recompute shared per-dimension variance from residuals,
floored at 0.001. At least 20 training descriptors are required. Recompute
likelihoods, null threshold, IDs and consensus. Stop when accepted-ID
assignments stop changing or after **5 refits** (initial pass plus up to five
additional passes). This self-training leverages the code for calibration,
but an incorrect accepted ID can contaminate the learned model.

The initial round searches all 10,000 IDs. When that round or a later round
establishes a count from consensus, the next refit round first searches only
IDs `0..count-1` for counts 2 through 9,999. It also recomputes the shuffled
null distribution under that same restricted range; the threshold and
accepted IDs can therefore differ from an unrestricted round. Recheck count
consensus on those results. If the count is missing or disagrees, discard the
restricted results and repeat that round over all 10,000 IDs. Count 1 is not
used as a restricted search limit because a single candidate has no
runner-up; count 10,000 gives no reduction. A provisional live or probe count
alone does not trigger this optimization.

### 6.4 Recover weak or missing IDs using the count

For a confirmed count between **2 and 2,000**, rescore against indices
`0..count-1` instead of 10,000 possibilities. Recompute the four-shuffle
null distribution under the restricted candidate set. First accept previously
rejected tracks whose best margin exceeds its 99.9th percentile. Then, for
each still-missing index, consider only rejected tracks whose top choice is
that index, whose repeat score is >= 0.2, and whose margin exceeds the 95th
percentile; take at most **2** by decreasing margin. These are marked
`restricted` and `filled`. This is color-code recovery, not a geometric
search for unseen image spots. Count 1 or count > 2,000 skips this pass.

If accepted IDs exist but count cannot be determined, the normal final solve
reports an error instead of pretending the strip has a known size. A special
preview/probe mode permits unknown count. Multiple accepted tracks with the
same ID are retained for reconstruction; do not simply choose the highest
margin. The separate stationary scan instead keeps the brightest candidate
per ID, on the assumption the direct light is brighter than its reflections.

## 7. Capturing frames and constructing tracklets

### 7.1 Camera and video input

The browser camera requests 60 analyzed frames per second. It receives
`requestVideoFrameCallback` notifications, takes a timestamp from
`captureTime` when available (otherwise callback time), and skips frames
closer together than `1000/60 - 4` ms. The displayed preview need not have
the same frame rate. A two-second idle check retries playback and raises an
error after five idle checks. Real camera frame rates and timestamps can
vary: preserve the actual timestamps rather than substituting a constant
frame number.

The normal file path accepts supported, non-fragmented MP4 and uses MP4Box.js
and WebCodecs. It reads the container incrementally in 1 MiB chunks, checks
the sample layout and codec support, decodes sequentially with at most eight
queued samples, applies the display transform, and emits presentation-time
frames as RGBA. A separate video-element helper can seek through a file in
order after probing its frame duration; it is not the normal MP4 upload path.
Sources: [`web/capture.js`](web/capture.js),
[`web/file-video.js`](web/file-video.js), and
[`web/scan-app.js`](web/scan-app.js).

Exposure and white balance matter because the decoder assumes comparable
colors over time. Where the browser permits, the app requests manual 2.5 ms
exposure adjusted to the supported range and steps, caps manual exposure at
the shorter of 1/60 s and the camera maximum, and fixes white balance at
6000 K. Otherwise it uses supported automatic controls and warns when
appropriate. The app attempts to freeze exposure while recording. Support
varies across cameras; these settings are not properties of the optical
protocol. Before moving, hold the camera still until the count is recognized,
then move slowly sideways with overlapping views and real parallax.

### 7.2 Tracklet association

Each active track stores a unique track ID, latest position, missed-step
count, described-sample count and ordered samples. The tracker estimates a
single shared per-frame 2D motion vector for the scene. This is a cheap
approximation, not optical flow or 3D motion estimation.

For each new frame, predict each active track's location using that shared
motion and the elapsed number of nominal frame steps. Index detections in a
spatial grid so each predicted location only needs nearby grid cells rather
than testing every detection. Generate track–spot pairs within a **10-pixel**
Euclidean gate, sort by distance, and greedily accept pairs only if neither
track nor spot has already been used. With at least three matched tracks,
update shared motion to the component-wise median displacement per nominal
step; this makes the estimate less sensitive to outliers. Append matched
samples, including null descriptors; create a new track for each unmatched
spot. Predict unmatched tracks forward and increment their missed-step count.
Expire a track after more than **4** missed nominal frames. The tracker uses
the median of up to **31** recent frame intervals to estimate elapsed steps,
so dropped frames do not behave exactly like a single normal frame.

More exactly, add each positive `time-lastTime` to the rolling interval list,
discarding the oldest above 31; set `steps=max(1,round(interval/median))`.
For non-increasing time use one step. Grid cell width equals the gate:
bucket spot `(x,y)` into `(floor(x/gate),floor(y/gate))`, and inspect the
3x3 cells around `track.position + steps*motion`. Generate edges whose
Euclidean distance is <= gate. For each accepted match, its motion
contribution is `(spot.position - oldTrack.position)/steps`; update motion
only after gathering all matches. Track IDs increase monotonically. An
unmatched expired track is retained only if it has enough color descriptors.
At the end, merge active and finished tracks, filter by descriptor count and
sort descending by that count.

The association is local and greedy. Occlusion, fast camera movement,
crossing lights, uneven depth and similar nearby LEDs can cause a track to
split or jump; repeat screening and later decoding reduce but do not
eliminate such failures. Tracking is always committed in frame order even
when per-frame detection finishes out of order.

## 8. Processing already performed during live capture

The capture pipeline does not wait until recording stops. A separate live
feedback worker processes bounded snapshots while frame analysis and tracking
continue. Its output is provisional guidance, not a substitute for the final
solve. See [`web/live-guidance.js`](web/live-guidance.js),
[`web/live-feedback-worker.js`](web/live-feedback-worker.js), and
[`web/scan-app.js`](web/scan-app.js).

1. After at least one 1,680 ms message cycle and when capture processing is
   less than two seconds behind, schedule checks no more often than one cycle.
2. Queue changed tracklets that have at least 30 described samples, span a
   guidance cycle and pass the 0.1 repeat filter. Work is bounded to **128**
   tracklets per batch and **4,096** deferred tracks. An unsuccessful track is
   retried after more observations or relevant count/clock changes rather
   than being decoded repeatedly without new evidence.
3. Use at most the latest **five cycles** for a snapshot. Downsample to
   approximately 600 positions and 300 color samples per track; require at
   least 15 color samples. The first check can prioritize color variation;
   before count is known, reliably repeating tracks can be preferred.
4. Calibrate colors and phase, decode IDs and count, and reuse cached
   calibration where appropriate. Retain up to 24 anchor tracks and bound the
   known-track cache at 4,096. Recheck periodically after five cycles. A
   changing count or revised evidence can change previous estimates.
5. Accumulate distinct identified IDs and retain a bounded set of older
   viewpoints. A geometric starting-pair test estimates whether enough
   viewpoint change exists. It is an indication that a pair passed a test,
   not a guarantee of successful reconstruction for all IDs.

The scheduling condition is inspected every fifth analyzed frame; never start
another live job while one is already in flight. Initial pending tracks are
ranked by summed feature variance, excluding feature 3; later batches are
FIFO. Deferred tracks wait at least another cycle unless a reconsideration
is triggered. When count is not yet known, if at least three tracks actually
span 1.2 cycles and repeat with score >= 0.35, use only those reliable tracks
in the snapshot. Tracks excluded during snapshot filtering and tracks
returned for retry are deferred rather than silently forgotten.

The worker fully recalibrates if no calibration exists, the count is outside
2–2,000, or five cycles have passed since its last calibration attempt;
otherwise it can use the cached classifier and phase. A known track is due
for verification after five cycles. Up to 24 best-margin per-ID anchors can
seed recalibration; at least three are required to make an anchor-only
calibration subset. A count or phase-rotation change clears known IDs,
anchors, retained views and the saved starting pair. If a previously known
track no longer verifies, or is evicted from the bounded cache, the geometry
may need invalidation. The history records exact supporting track/time ranges,
grouped by count and index, so a revised ID can remove conflicting evidence
without deleting unrelated time ranges. If a check cannot recover a count
while an older one exists, the UI keeps the old estimate and marks it stale.

For the provisional geometry check, retain at most 128 subsampled views,
composed of the oldest 32 and newest 96. Require at least six distinct known
IDs before attempting the same starting-pair geometry checks as the final
solve. The cached result is a pair of frame times and relative pose, not a
fully reconstructed model.

Guidance can also flag clipped highlights (at least 60% of valid pixels in
the 7x7 neighborhood have every channel >= 250), report slow movement, and
suggest possible causes when count is still unknown after roughly 5.5 seconds.
Motion sensors, if available and permitted, inform movement guidance only;
visual observations determine geometric readiness.

Final processing retains tracklets referenced by live evidence even beyond the
usual caps. It recalibrates on full tracks, then independently re-decodes the
saved live time intervals. Recovered intervals are usable only if the
re-decoded index and count match the live evidence and the final count.
Full-track decodes take precedence; conflicting overlapping observations are
not reused. A proposed live starting pair is also revalidated against final
observations; otherwise the final solve searches anew. This protects against
promoting provisional UI guesses into an authoritative result.

## 9. Preparing decoded observations for geometry

The input consists of accepted tracks `{index, margin, samples}`, where each
sample now needs only `{time,x,y}`. Several tracklets can have the same ID:
they can arise from fragmented tracking, separate visits to the same light,
or reflections. Group observations by frame time and ID; when one frame has
multiple observations for the same ID, the initial frame representation
selects the highest decode-margin tracklet. Later robust triangulation can
consider alternative candidates from the same frame rather than assuming
that this selection is always the direct light.

By default, the geometric solve retains every **fourth distinct sample time**
and can additionally include requested times such as a live-proposed starting
pair. This reduces camera count and computation but is not equivalent to
averaging all observations over four frames. Sort times consistently; keep
image dimensions and centered principal point together with the observations.

Reconstructing every LED in joint bundle adjustment is expensive. Select at
most **50** IDs by a greedy coverage heuristic over all retained frames,
favoring points appearing in underrepresented cells of a **4x4 image grid**
across time. The selected IDs form the bundle-adjusted backbone. Other
accepted IDs can be triangulated after camera poses have been recovered. The
limit is `MAX_BUNDLE_POINTS` in [`web/config.js`](web/config.js), not a limit
on the number of LEDs in the final model. Spatial and temporal coverage
matters more than merely picking the highest-margin lights: clustered
features yield weak camera geometry.

Precisely, if there are no more than 50 distinct IDs, keep them all.
Otherwise each observation of an ID contributes a token
`frameIndex*16 + cellY*4 + cellX`, with each cell computed by clamping
`floor(4*x/width)` or `floor(4*y/height)` to 0..3. Initially all token
coverage counts are zero. Repeatedly choose the unselected ID maximizing
`sum(1/(1+coverage[token]))` over its tokens, then increment those tokens'
counts. Ties follow input/map order. Each frame retains all candidates for
later robust handling; its initially chosen observation for an ID is the one
with strictly highest margin, so ties retain the earlier observation.

## 10. Camera and point model

For a world-space point `X`, a camera stores rotation `R` and translation `t`
with camera coordinates `q = R*X + t`. All frames share one focal length `f`
in pixels and principal point `(width/2,height/2)`. Project

```
u = cx + f*q.x/q.z
v = cy + f*q.y/q.z
```

with positive `q.z` in front of the camera. Thus the image y axis points
down in camera coordinates. Camera center is `-transpose(R)*t`. The model
does not estimate lens distortion or per-frame intrinsics. The first camera
fixes the reference coordinate system; absolute scale is not observable.
Use sufficient floating-point precision and normalize rotations when updating
them. The implementation and conventions are in
[`web/sfm.js`](web/sfm.js).

## 11. Starting the 3D reconstruction

Known decoded IDs supply 2D correspondences: no generic image-feature
descriptor matching is required. Search for a pair of frames with many shared
IDs and sufficient disparity. Try frames at every other retained frame index
and gaps **6, 12, 24, 40, 60, 90, 130, 200**, in increasingly relaxed
quality levels:

| Level | Minimum shared IDs | Minimum median disparity | Minimum well-separated triangulations | Maximum RMS reprojection |
|---:|---:|---:|---:|---:|
| 1 | 10 | 20 px | 8 | 3 px |
| 2 | 8 | 10 px | 6 | 4 px |
| 3 | 6 | 5 px | 5 | 6 px |

Candidates are evaluated in batches of up to **16**, potentially in
parallel. For a candidate with enough correspondences, estimate an essential
matrix with eight-point RANSAC (**150 iterations**, **3 px** Sampson-error
threshold in the production starting-pair jobs). Refit on the best inliers,
enforce the essential matrix constraints, decompose into the four possible
rotation/translation-sign solutions, triangulate, and choose the physically
plausible solution by positive depth. Check parallax and reprojection quality
against the current level. A proposed live pair must pass the final
observations' geometric checks before reuse.

The initial focal guess is **0.66 times image width**. Candidate traversal
uses `a=0,2,4,...`, then the listed gaps in order. Disparity is the upper
middle of the sorted shared-ID pixel displacements. The pose estimator itself
requires at least **nine** correspondences even though later relaxation
levels permit six or eight at the prefilter; such smaller candidates cannot
produce a new pose. For each positive-depth inlier, a wide triangulation has
view-ray angle > **0.06 radians**. RMS is
`sqrt(sum(errorA²+errorB²)/(2*positiveDepthCount))`. Within one level,
evaluate all eligible candidates and choose the largest
`wideCount*min(disparity,150)/(1+RMS)`; try the next level only if none
passed. To reuse a live pair, require both exact times, distinct frames,
at least six shared IDs, at least 5 px median disparity, five wide points
and RMS <= 6 px.

### 11.1 Essential-matrix estimation in detail

For each pixel point use `(x,y)=((u-cx)/f,(v-cy)/f)`. In each RANSAC
iteration draw eight distinct correspondences. For each corresponding pair
`a=(xa,ya,1)`, `b=(xb,yb,1)`, form the row

```
q = [xb*xa, xb*ya, xb, yb*xa, yb*ya, yb, xa, ya, 1]
```

Accumulate `sum(outer(q,q))` and reshape its smallest-eigenvalue eigenvector
into a 3x3 matrix `E`. There is no additional Hartley centering/scaling
beyond camera normalization. Enforce the essential constraint by obtaining
`V` from the eigenvectors of `transpose(E)*E`, ordered by decreasing
eigenvalue, computing the first two columns of `U` from `E*v_i/sigma_i`,
and the third as their cross product. Replace `E` with
`U*diag(1,1,0)*transpose(V)`.

Classify a correspondence as an inlier if the following distance multiplied
by `f` is strictly below 3 pixels:

```
abs(transpose(b)*E*a) /
sqrt((E*a).x^2 + (E*a).y^2 + (transpose(E)*b).x^2 + (transpose(E)*b).y^2)
```

Use `1e-12` for a zero denominator squared. Retain the hypothesis with the
most inliers, preserving the earlier one on a tie; fail below eight inliers
and otherwise refit `E` on the best inlier set. For decomposition, use

```
W = [[0,-1,0], [1,0,0], [0,0,1]]
R1 = U*W*transpose(V)
R2 = U*transpose(W)*transpose(V)
t  = U's third column
```

If a rotation has negative determinant multiply it by -1. Test `(R1,+t)`,
`(R1,-t)`, `(R2,+t)` and `(R2,-t)`; choose the one with the greatest number
of inlier triangulations in front of both cameras. Ties keep the earlier
solution. Sequential reconstruction uses a deterministic pseudorandom
generator seeded with 1; parallel jobs receive random draws generated by the
parent so worker scheduling does not change the sampling. The symmetric
Jacobi eigensolver uses at most 60 sweeps and stops when the squared
off-diagonal sum is below `1e-24`.

If no pair succeeds, choose the frame with the most decoded lights and output
an explicitly flagged flat fallback: point coordinates are
`[x-cx, cy-y, 0]`; there are no reconstructed camera poses or error metrics.
It is a visualization of that frame, not recovered depth, and omits lights
not visible there.
If there are no observations at all, report an error rather than emitting an
empty fallback.

## 12. Triangulation, camera registration and refinement

### 12.1 Multi-view triangulation

Given a projection matrix for each known camera and a 2D observation, form
the two standard homogeneous linear projection equations per view. Accumulate
their outer products into a symmetric 4x4 normal matrix. Its smallest
eigenvector is the homogeneous 3D point; divide its first three coordinates
by the fourth. Reject invalid or behind-camera solutions. With near-parallel
rays the result is poorly constrained even if image residuals are small.

When an ID has multiple candidate observations, robustly reconcile
tracklets and possible reflections: try **80** random pairs of candidates in
different cameras, triangulate each hypothesis, and for every camera select
its lowest-error candidate with positive depth and reprojection error under
**6 px**. Require at least `max(2, 70% of views)` good reprojections and a
maximum viewing-ray angle greater than **0.04 radians**. Refine the chosen
point from its accepted observations. Alternative same-ID fragments add
viewpoints; they should not be averaged blindly in image space.
The best hypothesis is the one supported by the most cameras, with ties
keeping the earlier hypothesis. Re-triangulate using its selected observations
before the final support and angle tests. For normalized image coordinates
and a normalized-camera projection matrix `P`, the two rows per observation
are `x*P[2]-P[0]` and `y*P[2]-P[1]`; if homogeneous `w` is zero, the
point is invalid.

### 12.2 Register more cameras

Each unregistered frame needs at least **6** known 3D-to-2D correspondences.
Try initial poses from up to six nearby registered frames and a
constant-velocity extrapolation, refine each pose by minimizing reprojection
error, and accept a candidate only if at least
`max(6, 60% of known points)` are within **6 px**. Registration proceeds in
neighbor-first rounds, at most **8**, interleaved with triangulation and
bundle adjustment. Frames with insufficient overlap or a poor pose are
skipped; a decoded tracklet does not guarantee its frame can be registered.

Initialize the first camera as identity and the second from the selected
relative pose, with arbitrary translation scale. Seed points and run 15
fixed-focal bundle-adjustment iterations. The extrapolated start uses the
two closest registered frame indices in frame-index order:
`p2 + (p2-p1)*(k-c2)/(c2-c1)`, applied to rotation-vector and translation
components. Each starting pose gets up to 40 camera-only refinement
iterations; choose the one explaining the most points under 6 px. Sweep
pending frames in order of distance from the closest registered frame; after
each successful registration, try triangulating new points. Every ten added
cameras run six fixed-focal bundle iterations. After each productive sweep
run eight fixed-focal iterations, stopping after eight rounds or a sweep
that adds nothing.

The camera stores rotation as a three-component axis-angle vector: direction
is the axis and magnitude is the angle in radians. Convert to `R` with
Rodrigues' formula. Optimize the six rotation-vector and translation
parameters with fixed points and focal length. For pixel residual norm `e`,
the objective contributes `e²` for `e<=4`, otherwise `8e-16`; a point with
depth <= `1e-9` costs `1e6`. Use forward-difference Jacobians with step
`1e-6` and IRLS weight 1 for `e<=4`, else `4/e`; points behind the camera
are skipped when building normal equations. With `H=JᵀWJ` and `g=JᵀWr`,
solve `(H + lambda*diag(Hii+1e-6))*delta = -g`. Start `lambda=1e-3`;
try at most eight damped steps per iteration. Accept only strictly lower
cost, divide lambda by 3 with floor `1e-9`, otherwise multiply it by 4.
Stop if no trial improves. Ties in the final inlier count keep the earlier
starting pose.

### 12.3 Bundle adjustment

Jointly minimize robust reprojection error for the selected 3D points and
registered camera poses. The implementation uses numerical finite-difference
Jacobians, a **4 px Huber** loss, damped Gauss–Newton/Levenberg–Marquardt,
and fixes camera 0 as the gauge anchor. Eliminate per-camera blocks using a
Schur complement, solve the remaining point/focal system, back-substitute
camera updates, and accept improving steps while adapting damping. Later
rounds can also refine the shared focal length, constrained to values above
100 px. A final camera-registration pass uses the refined focal length.

The finite-difference step is `1e-6` for camera and point parameters and
`1e-3` for focal length. Initial damping is `1e-3`; try up to eight damped
steps per iteration, multiplying damping by four after rejection and dividing
it by three after an improving accepted step. After the first registration
stage, use 20 focal-refining bundle iterations, then twice reselect among
same-ID candidates by model reprojection error and run 15 focal-refining
iterations. Retry registration for up to eight rounds, with 15 focal-refining
iterations after each productive sweep and another 15 if candidate
reselection changed observations.

Finally triangulate new points from all decoded IDs, not only the backbone,
against the recovered cameras; reselect candidates against the resulting
model. There is no further bundle adjustment after this last triangulation.
Output error is based on reprojection, not externally measured world-space
accuracy. Sparse, nearly planar or poor-parallax scenes can produce low
reprojection errors yet inaccurate depth.

### 12.4 Default offline keyframe mapper

The viewer's final reconstruction uses `reconstructSlamParallel`, an
experimental SLAM-style variant of this solver. It does not implement a
separate loop-closure detector. First keep
alternate reconstruction frames and the last frame, then restore additional
frames as needed when an ID has fewer than two selected observations; retain
the times of a supplied initial pair as well. It uses
the same starting-pair search, point matching, robust triangulation and
registration as the standard solver. Every ten added cameras, its six
fixed-focal bundle iterations use at most the 20 registered cameras nearest
the new camera and their observed backbone points. The first camera in that
window is fixed, unless the original reference camera is present. Later
global bundle adjustment and shared LED IDs help align the map, but there is
no guarantee that local optimization preserves global consistency.
If the keyframe attempt cannot initialize a 3D model and returns a flat
projection, report a retry and run the full-frame SfM solver on the original
frames. If that also fails to initialize, use its flat projection from the
best original frame. Do not report the failed keyframe projection as complete:
continue the retry from the progress already reported, scaling its work into
the remaining range.

The final solve's progress is an estimate, calibrated from the mean decoding
and reconstruction durations of the four regression recordings: decoding gets
37% and reconstruction 63%. Within reconstruction, allocate 12% to finding
and initializing the starting pair, 23% to initial camera registration, 7%
to refinement, 48% to registering remaining viewpoints, and 10% to
finalization. The remaining-viewpoint allocation is deliberately generous:
each additional registration round receives half of the unused portion, and
unused progress is completed immediately when registration finishes early.
Cap intermediate worker reports below the rounding threshold for 100%; only
the completed model reports 100%. Different devices, live evidence and scene
geometry can change the relative costs, so this is not an ETA.

Run `COMPARE_RECONSTRUCTION=1 node --test test/regression.test.js` to measure
the default keyframe mapper and full-frame SfM on the same decoded observations. Each
reports exclusive stage wall times, including shared frame grouping, plus
coverage and reprojection on common observations. Reconstruction quality and
runtime are workload dependent; neither reprojection error nor speed alone
demonstrates accurate 3D geometry.

## 13. Output, limits and implementation considerations

The viewer centers and normalizes the model, levels it using the least-spread
direction, and scales it so the farthest light is distance 1. This changes
the coordinate frame and scale for presentation; it does not make the result
metric. Output can include decoded IDs without 3D coordinates, reconstructed
coordinates, camera path and a flat-fallback indication. Some spatial export
formats interpolate missing positions along LED index; interpolated entries
are not measurements.

The xLights export uses the current viewer rotation and a single uniform
grid spacing for all axes. The optional 2D mode, required for flat fallback
models, discards depth after rotation without applying a perspective projection.
It tests successively finer grids with at most
1,000,000 cells and 1,000 cells per axis, aiming for unique rounded cells and
maximum displacement of 25% of the median nonzero nearest-neighbor distance.
The low and high choices use approximately half and twice the selected grid's
resolution, within the same limits; some choices may coincide at the limits.
Colliding nodes are placed in nearest unoccupied cells and final displacement is
reported for each choice. The smallest choice meeting the target is recommended,
or the choice with the lowest maximum displacement if none meets it. The sparse
`CustomModelCompressed` coordinates use one-based
node numbers, top-to-bottom rows and front-to-back layers; xLights 2024.13 or
newer is required. The cell budget and accuracy threshold are heuristics, not
claims about reconstruction accuracy or xLights performance.

The WLED export uses the same rotated, orthographic 2D grid selection and
collision handling, with a separate provisional budget of 1,536 cells and
128 cells per axis. The grid is at least 2 by 2 and can be padded to make room
for projected collisions. It writes a dense row-major `ledmap.json` with
zero-based physical LED indices and `-1` gaps. WLED firmware, available
memory and matrix configuration impose additional limits; the budget is not
a compatibility guarantee.

FastLED ScreenMaps contain the rotated orthographic 2D projection with
screen-oriented y (down), in JSON or `vec2f` form. Raw 2D coordinates instead
use y up; 3D coordinates retain rotated x, depth and up. Raw arrays use floats,
or a single uniform scale and offset to quantize all axes to signed or unsigned
8-bit values. The exported step and offset recover approximate normalized
coordinates. The scale includes extrapolated LEDs that lie beyond the original
normalized radius, avoiding clipping. Quantization can merge positions but
never removes LED entries.

Useful language-independent structures:

```
Frame       = { timeMs, width, height, rgba }
Detection   = { x, y, contrast, features: float[10] | null }
Sample      = { timeMs, x, y, features: float[10] | null }
Tracklet    = { id, samples: Sample[], describedCount }
Decoded     = { index, margin, samples: position samples[] }
Observation = { frameTime, index, x, y, margin }
Camera      = { rotation: 3x3, translation: vec3, focal }
Point       = { index, xyz: vec3, observations[] }
```

Use compact contiguous arrays for features and observations if targeting
large scans; maps from track ID and LED ID to integer offsets avoid repeated
searches. A grid from image cell to spot indices accelerates association.
Store frame times once and reference them by integer frame index. Track IDs
must remain stable across live snapshots and final evidence. Preserve null
features separately from zero-valued descriptors. Maintain enough candidate
observations per `(frame, ID)` to resolve reflections during triangulation.
These are recommended data layouts, not a claim that the current JavaScript
already uses all of them.

### 13.1 Concurrency and memory

* The browser uses `max(1,min(hardwareConcurrency || 4,16))` frame-analysis
  workers, with up to worker-count plus two frame jobs in flight. Pixel
  buffers are transferred to workers; a subview is copied first. Transfer
  relinquishes ownership, so do not read the transferred buffer afterward.
  Detection is independent per frame; association is ordered and stateful.
* Live guidance runs in a separate worker on bounded snapshots. It must not
  mutate track state currently owned by capture. The final solve runs off the
  UI thread; independent starting-pose candidates use at most four pose
  workers. Remainder of reconstruction is largely sequential.
* Keep worker queues bounded and propagate worker failures/cancellation.
  Frame ordering must survive parallel completion. Bound file decoder queue
  and release frames/buffers promptly. File extraction naturally backpressures
  on the consumer. In contrast the current live callback pushes qualifying
  frames onto an **unbounded** queue: filtering limits input frame rate but
  does not prevent memory and latency growth if analysis remains slower than
  capture. Live guidance is withheld when lag is >= 2 seconds. Bounded live
  backpressure or a deliberate frame-drop policy would be an improvement,
  not a description of the current implementation.
* Color samples and their per-sample objects dominate long recordings.
  Discard ended tracks below 30 colored samples early, screen repetition
  before the cap, and retain only necessary samples and live evidence.
  Debug mode deliberately keeps all tracklets and may use much more memory.
* Folded tracks cost 224 feature vectors each; avoid keeping duplicate folds
  across unnecessary phases. Precomputed index/count codeword tables and
  interpolation weights trade small fixed memory for speed. The 224 × 120
  calibration search, repeated shuffled decodes, and RANSAC are expensive;
  deterministic seeds, precomputation and batching make them reproducible.
* Bundle adjustment is bounded by the selected 50-point backbone, but its
  dense global system scales with the number of point coordinates and focal
  parameter, and per-camera blocks consume additional memory. Raising the
  point, track or spot limits increases time and memory, and can admit more
  clutter; these limits are quality/performance tradeoffs, not protocol limits.

### 13.2 Opportunities for improvement

These are proposals, **not implemented guarantees**:

* Use better motion prediction or assignment, e.g. optical flow or a robust
  motion model plus optimal matching, to reduce jumps during fast movement
  and crowded scenes. Measure the extra CPU and frame latency.
* Improve separation of adjacent, clipped lights and reflections; model
  saturation, rolling shutter, exposure and lens distortion explicitly.
  Better color calibration and uncertainty handling could reduce self-training
  errors and false acceptance of missing IDs.
* Optimize calibration hypothesis search and soft scoring, preserve
  reproducibility when parallelizing, and test confidence on independent
  recordings rather than interpreting shuffled-slot quantiles as probability.
* Use robust geometric outlier handling and more informative viewpoint
  selection, consider self-calibration or measured intrinsics, and detect
  degenerate or near-planar scenes explicitly. Check triangulation angles,
  uncertainty and multi-view consistency, not just reprojection error.
* Stream or compress samples and exploit typed/packed arrays; keep backpressure
  and clear ownership across worker boundaries. Test dense, long recordings for
  memory growth and responsiveness.
* Validate decoded IDs against ground truth and 3D coordinates against
  external measurements across cameras, exposure settings and LED counts.
  The existing regression suite measures coverage, reprojection and runtime;
  it does not establish absolute 3D accuracy.

## 14. Key default parameters

| Parameter | Default |
|---|---:|
| Protocol slot / cycle | 60 ms / 1,680 ms |
| Colors / index symbols / count symbols | 5 / 10 / 4 |
| Detection max spots / min contrast / separation | 1,000 / 40 / 5 half-resolution px |
| Colorfulness / crowded neighbor distance | 0.08 / 20 full-resolution px |
| Tracker gate / missed nominal frames | 10 px / 4 |
| Minimum colored samples | 30 |
| Repeat score rejection / loose-fill / retry | 0.1 / 0.2 / 0.35 |
| Folds / bins per slot | 224 / 8 |
| K-means restarts / iterations | 6 / 30 |
| Phase hypotheses / color permutations | 224 / 120 |
| Calibration search tracklets | up to 12 |
| Temperature / maximum refits | 3 / 5 |
| Shuffles / strict percentile / loose percentile | 4 / 99.9% / 95% |
| Count probe tracks / tracks per LED / fallback cap | 32 / 10 / 4,000 |
| Missing-ID fill candidates per ID | 2 |
| Geometric frame stride / bundle points | 4 / 50 |
| Starting-pair RANSAC / threshold | 150 / 3 px |
| Robust triangulation trials / reprojection cutoff | 80 / 6 px |
| Minimum ray angle | > 0.04 rad |
| Camera registration minimum points / inlier share | 6 / 60% |
| Bundle-adjustment Huber delta | 4 px |
| Live batch / deferred tracks / history | 128 / 4,096 / 5 cycles |

Many thresholds interact. Changing the code period, colors, field or offsets
requires matching changes in both firmware and decoder; changing selection,
camera assumptions or timing may also require cache-version changes.

