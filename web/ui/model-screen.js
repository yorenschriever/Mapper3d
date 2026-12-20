import { html, useEffect, useMemo, useRef, useState } from "../vendor/preact.js";
import { download, toFastled, toHyperion, toPixelblaze, wledOptions, xmodelOptions } from "./export.js";
import { createModelView, prepareModel } from "./model-view.js";
import { BackIcon, CloseIcon, DownloadIcon, KebabMenu } from "./widgets.js";

function GridExportDialog({ raw, orientation, format, onClose }) {
  const dialog = useRef(null);
  const isWled = format === "wled";
  const target = isWled ? "WLED" : "xLights";
  const isProjection = raw.kind === "projection";
  const [flatten, setFlatten] = useState(isProjection);
  const [result, setResult] = useState(null), [selected, setSelected] = useState(0), [error, setError] = useState(null);
  useEffect(() => {
    dialog.current.showModal();
  }, []);
  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        const prepared = isWled ? wledOptions(raw, orientation) : xmodelOptions(raw, orientation, { flatten });
        setResult(prepared);
        setSelected(prepared.recommended);
      } catch (error) {
        console.error(`${target} export failed:`, error);
        setError(error instanceof Error ? error.message : String(error));
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [flatten, format]);
  const labels = ["Low", "Medium", "High"];
  return html`
    <dialog ref=${dialog} class="xmodel-dialog" aria-labelledby="xmodel-title"
      onCancel=${event => { event.preventDefault(); onClose(); }}
      onKeyDown=${event => { if (event.key === "Escape") { event.preventDefault(); onClose(); } }}>
      <div class="xmodel-body">
      <div class="xmodel-heading">
        <div><span class="xmodel-eyebrow">EXPORT MODEL</span><h2 id="xmodel-title">Export to ${target}</h2></div>
        <button type="button" class="xmodel-close" aria-label="Close" onClick=${onClose}><${CloseIcon} /></button>
      </div>
      <p class="xmodel-intro">The export uses the current preview orientation. To change it, cancel and rotate the model
        before reopening this dialog. Orientation has a major impact on 2D exports: flattening depth can cause LEDs to overlap.</p>
      <p class="xmodel-intro">Choose the grid resolution that works best for your model.</p>
      ${isWled ? html`<p class="xmodel-intro">WLED uses a 2D map: the rotated preview is flattened without perspective, so depth is lost.</p>` : html`<label class="xmodel-flat">
        <input type="checkbox" checked=${flatten} disabled=${isProjection} onChange=${event => {
          setResult(null);
          setError(null);
          setFlatten(event.currentTarget.checked);
        }} />
        <span><strong>Export as 2D model</strong>
          <small>${isProjection ? "Required for a flat projection; depth was not reconstructed." :
            "Flatten the rotated preview onto the screen plane; depth is discarded."}</small></span>
      </label>`}
      ${error ? html`<p class="xmodel-warning" role="alert">Cannot export this model: ${error}</p>`
        : !result ? html`<p role="status">Preparing grid options…</p>`
        : html`
          <p class="xmodel-scroll-hint">Swipe to see all measurements →</p>
          <div class="xmodel-table-wrap" tabindex="0" aria-label="Grid options, scroll horizontally for all measurements">
            <table class="xmodel-table">
              <thead><tr><th scope="col">Resolution</th><th scope="col">Grid size</th><th scope="col">Cells</th>
                <th scope="col">Max adjustment</th><th scope="col">Collisions moved</th></tr></thead>
              <tbody>${result.options.map((option, index) => html`
                <tr class=${index === selected ? "selected" : ""} key=${index}>
                  <th scope="row"><label class="xmodel-choice">
                    <input type="radio" name="xmodel-resolution" checked=${index === selected} onChange=${() => setSelected(index)} />
                    <span><strong>${labels[index]}</strong>${index === result.recommended && html`<small>Recommended</small>`}</span>
                  </label></th>
                  <td>${option.dimensions.join(" × ")}</td>
                  <td>${option.cells.toLocaleString()}</td>
                  <td>${option.spacing ? `${(100 * option.maxError / option.spacing).toFixed(1)}%` : "—"}</td>
                  <td>${option.adjusted}</td>
                </tr>`)}
              </tbody>
            </table>
          </div>
          <div class="xmodel-explanation">
            <strong>Accuracy vs. performance</strong>
            <p>More cells usually preserve positions more closely, but can use more memory and slow ${target} rendering.
              Fewer cells are lighter, but may move LEDs further from their scanned positions.</p>
            <p>Adjustment is the largest movement relative to typical LED spacing, including collision moves.
              It measures grid rounding, not scan accuracy. All LEDs retain separate cells.</p>
            <p>Recommended is the smallest option at or below 25% adjustment; if none qualifies, it has the lowest adjustment.</p>
          </div>
          ${!result.options[selected].meetsTarget && html`<p class="xmodel-warning" role="status">
            This option exceeds the 25% grid-adjustment target. Inspect the result in ${target}.</p>`}
          ${isWled ? html`
            <p class="xmodel-note">Up to 1,536 cells and 128 per axis · Missing LEDs are estimated.
              Device memory and firmware limits may require a smaller grid.</p>
            <p class="xmodel-note">In WLED, configure the physical LED count and enable a 2D matrix with the selected
              dimensions. Upload ledmap.json via /edit, restart WLED, and check the matrix segment and 2D effects.</p>
          ` : html`<p class="xmodel-note">Up to 1,000,000 cells · xLights 2024.13 or newer · Missing LEDs are estimated</p>`}
        `}
      </div>
      <div class="xmodel-actions">
        <button type="button" class="xmodel-cancel" onClick=${onClose}>Cancel</button>
        <button type="button" class="xmodel-download" disabled=${!result} onClick=${() => {
          const option = result.options[selected];
          download(isWled ? "ledmap.json" : "mapper3d.xmodel", isWled ? option.json : option.xml,
            isWled ? "application/json" : "application/xml");
          onClose();
        }}><${DownloadIcon} /> Download ${isWled ? "ledmap.json" : ".xmodel"}</button>
      </div>
    </dialog>`;
}

function FastledDialog({ raw, orientation, onClose }) {
  const dialog = useRef(null);
  const isProjection = raw.kind === "projection";
  const [kind, setKind] = useState("screenmap");
  const [format, setFormat] = useState("cpp");
  const [dimensions, setDimensions] = useState(isProjection ? 2 : 3);
  const [precision, setPrecision] = useState("float");
  const [error, setError] = useState(null);
  useEffect(() => { dialog.current.showModal(); }, []);
  const change = setter => event => { setError(null); setter(event.currentTarget.value); };
  return html`
    <dialog ref=${dialog} class="xmodel-dialog fastled-dialog" aria-labelledby="fastled-title"
      onCancel=${event => { event.preventDefault(); onClose(); }}
      onKeyDown=${event => { if (event.key === "Escape") { event.preventDefault(); onClose(); } }}>
      <div class="xmodel-body">
      <div class="xmodel-heading">
        <div><span class="xmodel-eyebrow">EXPORT MODEL</span><h2 id="fastled-title">Export to FastLED</h2></div>
        <button type="button" class="xmodel-close" aria-label="Close" onClick=${onClose}><${CloseIcon} /></button>
      </div>
      <p class="xmodel-intro">The export uses the current preview orientation. Cancel and rotate the model to change it.
        Orientation has a major impact on 2D exports because depth is discarded.</p>
      <div class="fastled-fields">
        <label>Export type
          <select value=${kind} onChange=${change(setKind)}>
            <option value="screenmap">ScreenMap (2D visualization)</option>
            <option value="coordinates">Raw coordinates (custom effects)</option>
          </select>
        </label>
        ${kind === "screenmap" ? html`
          <label>ScreenMap format
            <select value=${format} onChange=${change(setFormat)}>
              <option value="cpp">C++ (vec2f)</option>
              <option value="json">JSON</option>
            </select>
          </label>
          <p class="xmodel-note">ScreenMap describes a 2D projection for visualization; it does not make effects spatial.</p>
        ` : html`
          ${isProjection ? html`<p class="xmodel-note">Only 2D coordinates are available: depth was not reconstructed.</p>` : html`
            <label>Dimensions
              <select value=${String(dimensions)} onChange=${event => { setError(null); setDimensions(Number(event.currentTarget.value)); }}>
                <option value="3">3D (x, y, z)</option>
                <option value="2">2D (x, y)</option>
              </select>
            </label>`}
          <label>Coordinate type
            <select value=${precision} onChange=${change(setPrecision)}>
              <option value="float">Float</option>
              <option value="int8">Signed 8-bit integer (int8_t)</option>
              <option value="uint8">Unsigned 8-bit integer (uint8_t)</option>
            </select>
          </label>
          <div class="xmodel-explanation">
            <strong>Precision vs. memory</strong>
            <p>Floats preserve more detail and typically use 4 bytes per coordinate. 8-bit integers use 1 byte
              per coordinate, but rounding can give nearby LEDs identical coordinates. Both retain every LED.</p>
            <p>Signed values are centered at zero; unsigned values use 0–255. A shared scale preserves proportions.
              Integer headers include conversion metadata; use wider types for arithmetic.</p>
          </div>
        `}
      </div>
      <p class="xmodel-note">One coordinate per LED in wiring order · Missing LEDs are estimated · 2D has no perspective</p>
      ${error && html`<p class="xmodel-warning" role="alert">Cannot export this model: ${error}</p>`}
      </div>
      <div class="xmodel-actions">
        <button type="button" class="xmodel-cancel" onClick=${onClose}>Close</button>
        <button type="button" class="xmodel-download" onClick=${() => {
          try {
            const result = toFastled(raw, orientation, { kind, format, dimensions, precision });
            download(result.name, result.text, result.type);
            setError(null);
          } catch (error) {
            console.error("FastLED export failed:", error);
            setError(error instanceof Error ? error.message : String(error));
          }
        }}><${DownloadIcon} /> Download file</button>
      </div>
    </dialog>`;
}

export function ModelScreen({ model: raw, onBack }) {
  const canvas = useRef(null), view = useRef(null);
  const [options, setOptions] = useState({ lines: true, labels: true, cameras: false });
  const [gridExport, setGridExport] = useState(null);
  const model = useMemo(() => prepareModel(raw), [raw]);

  useEffect(() => {
    view.current = createModelView(canvas.current);
    return () => view.current.destroy();
  }, []);
  useEffect(() => view.current.setModel(model), [model]);
  useEffect(() => view.current.setOptions(options), [options]);

  const toggle = key => ({ keepOpen: true, checked: options[key], onSelect: () => setOptions(o => ({ ...o, [key]: !o[key] })) });
  const items = [
    { label: "String", ...toggle("lines") },
    { label: "Indices", ...toggle("labels") },
    { label: "Camera path", ...toggle("cameras") },
    "-",
    { label: "Export JSON", icon: html`<${DownloadIcon} />`, onSelect: () => download("mapper3d-model.json", JSON.stringify(raw), "application/json") },
    { label: "Export Hyperion", icon: html`<${DownloadIcon} />`, onSelect: () => download("mapper3d.hpp", toHyperion(raw, view.current.getOrientation()), "text/plain") },
    { label: "Export Pixelblaze Map", icon: html`<${DownloadIcon} />`, onSelect: () => download("pixelblaze-map.json", toPixelblaze(raw, view.current.getOrientation()), "application/json") },
    { label: "Export xLights Model", icon: html`<${DownloadIcon} />`, onSelect: () => setGridExport({ format: "xlights", orientation: view.current.getOrientation() }) },
    { label: "Export WLED Map", icon: html`<${DownloadIcon} />`, onSelect: () => setGridExport({ format: "wled", orientation: view.current.getOrientation() }) },
    { label: "Export FastLED", icon: html`<${DownloadIcon} />`, onSelect: () => setGridExport({ format: "fastled", orientation: view.current.getOrientation() }) },
  ];
  return html`
    <div class="screen model">
      <canvas ref=${canvas}></canvas>
      <div class="top-bar">
        <button class="round-button" aria-label="New scan" onClick=${onBack}><${BackIcon} /></button>
        <div class="top-right"><${KebabMenu} items=${items} /></div>
      </div>
      <div class="bottom-bar">
        ${raw.kind === "projection"
          ? html`<div class="chip"><b>Approximate flat projection</b> · ${raw.points.length} of ${raw.count} shown · ${raw.decodedCount != null ? `${raw.decodedCount} decoded · ` : ""}single view; depth and perspective are not recovered</div>`
          : html`<div class="chip"><b>${raw.points.length}</b> of ${raw.count} reconstructed · ${raw.decodedCount != null ? `${raw.decodedCount} decoded · ` : ""}${raw.cameras.length} camera poses · ${(raw.medianError ?? raw.rms).toFixed(1)} px</div>`}
      </div>
      ${gridExport && (gridExport.format === "fastled"
        ? html`<${FastledDialog} raw=${raw} orientation=${gridExport.orientation} onClose=${() => setGridExport(null)} />`
        : html`<${GridExportDialog} raw=${raw} orientation=${gridExport.orientation} format=${gridExport.format} onClose=${() => setGridExport(null)} />`)}
    </div>`;
}
