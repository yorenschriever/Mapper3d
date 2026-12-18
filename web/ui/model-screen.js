import { html, useEffect, useMemo, useRef, useState } from "../vendor/preact.js";
import { download, toHyperion, toPixelblaze, xmodelOptions } from "./export.js";
import { createModelView, prepareModel } from "./model-view.js";
import { BackIcon, CloseIcon, DownloadIcon, KebabMenu } from "./widgets.js";

function XlightsDialog({ raw, orientation, onClose }) {
  const dialog = useRef(null);
  const isProjection = raw.kind === "projection";
  const [flatten, setFlatten] = useState(isProjection);
  const [result, setResult] = useState(null), [selected, setSelected] = useState(0), [error, setError] = useState(null);
  useEffect(() => {
    dialog.current.showModal();
  }, []);
  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        const prepared = xmodelOptions(raw, orientation, { flatten });
        setResult(prepared);
        setSelected(prepared.recommended);
      } catch (error) {
        console.error("xLights export failed:", error);
        setError(error instanceof Error ? error.message : String(error));
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [flatten]);
  const labels = ["Low", "Medium", "High"];
  return html`
    <dialog ref=${dialog} class="xmodel-dialog" aria-labelledby="xmodel-title"
      onCancel=${event => { event.preventDefault(); onClose(); }}
      onKeyDown=${event => { if (event.key === "Escape") { event.preventDefault(); onClose(); } }}>
      <div class="xmodel-heading">
        <div><span class="xmodel-eyebrow">EXPORT MODEL</span><h2 id="xmodel-title">Export to xLights</h2></div>
        <button type="button" class="xmodel-close" aria-label="Close" onClick=${onClose}><${CloseIcon} /></button>
      </div>
      <p class="xmodel-intro">Choose the grid resolution that works best for your model.</p>
      <label class="xmodel-flat">
        <input type="checkbox" checked=${flatten} disabled=${isProjection} onChange=${event => {
          setResult(null);
          setError(null);
          setFlatten(event.currentTarget.checked);
        }} />
        <span><strong>Export as 2D model</strong>
          <small>${isProjection ? "Required for a flat projection; depth was not reconstructed." :
            "Flatten the rotated preview onto the screen plane; depth is discarded."}</small></span>
      </label>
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
            <p>More cells usually preserve positions more closely, but can use more memory and slow xLights rendering.
              Fewer cells are lighter, but may move LEDs further from their scanned positions.</p>
            <p>Adjustment is the largest movement relative to typical LED spacing, including collision moves.
              It measures grid rounding, not scan accuracy. All LEDs retain separate cells.</p>
            <p>Recommended is the smallest option at or below 25% adjustment; if none qualifies, it has the lowest adjustment.</p>
          </div>
          ${!result.options[selected].meetsTarget && html`<p class="xmodel-warning" role="status">
            This option exceeds the 25% grid-adjustment target. Inspect the result in xLights.</p>`}
          <p class="xmodel-note">Up to 1,000,000 cells · xLights 2024.13 or newer · Missing LEDs are estimated</p>
        `}
      <div class="xmodel-actions">
        <button type="button" class="xmodel-cancel" onClick=${onClose}>Cancel</button>
        <button type="button" class="xmodel-download" disabled=${!result} onClick=${() => {
          download("mapper3d.xmodel", result.options[selected].xml, "application/xml");
          onClose();
        }}><${DownloadIcon} /> Download .xmodel</button>
      </div>
    </dialog>`;
}

export function ModelScreen({ model: raw, onBack }) {
  const canvas = useRef(null), view = useRef(null);
  const [options, setOptions] = useState({ lines: true, labels: true, cameras: false });
  const [xmodelOrientation, setXmodelOrientation] = useState(null);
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
    { label: "Export xLights Model", icon: html`<${DownloadIcon} />`, onSelect: () => setXmodelOrientation(view.current.getOrientation()) },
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
      ${xmodelOrientation && html`<${XlightsDialog} raw=${raw} orientation=${xmodelOrientation} onClose=${() => setXmodelOrientation(null)} />`}
    </div>`;
}
