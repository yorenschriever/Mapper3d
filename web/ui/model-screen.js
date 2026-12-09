import { html, useEffect, useMemo, useRef, useState } from "../vendor/preact.js";
import { download, toHyperion, toPixelblaze } from "./export.js";
import { createModelView, prepareModel } from "./model-view.js";
import { BackIcon, DownloadIcon, KebabMenu } from "./widgets.js";

export function ModelScreen({ model: raw, onBack }) {
  const canvas = useRef(null), view = useRef(null);
  const [options, setOptions] = useState({ lines: true, labels: true, cameras: false });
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
    </div>`;
}
