/**
 * Exports earthwork & landfilling measurement reports as CSV, GeoJSON, or Printable HTML.
 */

function downloadBlob(content, filename, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportCSVReport(state) {
  const { survey, polygon, datum, result, bulkingFactor, truckCapacity } = state;
  if (!result) return;

  const lines = [
    ["TerraFill Drone Survey — Landfilling Volume Report"],
    ["Site", survey.name],
    ["Generated", new Date().toISOString()],
    ["Datum Basis", datum.mode],
    ["Compaction / Bulking Factor", bulkingFactor.toFixed(2)],
    ["Dumper Capacity (m3)", truckCapacity],
    [],
    ["Metric", "Value", "Unit"],
    ["Land Fill Volume (Compacted)", result.fillVolume.toFixed(2), "m3"],
    ["Loose Borrow Earth Required", result.looseFillVolume.toFixed(2), "m3"],
    ["Estimated Dumper Trips", result.truckTrips, "trips"],
    ["Cut / Excavation Volume", result.cutVolume.toFixed(2), "m3"],
    ["Net Fill Volume (Fill - Cut)", result.netVolume.toFixed(2), "m3"],
    ["Planar Marked Area", result.planarArea.toFixed(2), "m2"],
    ["Planar Area (Hectares)", (result.planarArea / 10000).toFixed(4), "ha"],
    ["Planar Area (Acres)", (result.planarArea / 4046.856).toFixed(4), "acres"],
    ["3D Surface Area", result.surfaceArea3D.toFixed(2), "m2"],
    ["Perimeter", result.perimeter.toFixed(2), "m"],
    ["Existing Ground Min RL", result.minGroundZ.toFixed(3), "m"],
    ["Existing Ground Max RL", result.maxGroundZ.toFixed(3), "m"],
    ["Existing Ground Mean RL", result.meanGroundZ.toFixed(3), "m"],
    ["Design / Target Mean RL", result.meanTargetZ.toFixed(3), "m"],
    ["Mean Fill Depth", result.meanFillDepth.toFixed(3), "m"],
    ["Max Fill Depth", result.maxFillDepth.toFixed(3), "m"],
    ["Max Cut Depth", result.maxCutDepth.toFixed(3), "m"],
    [],
    ["Depth Band", "Area (m2)", "Volume (m3)"]
  ];

  for (const b of result.bands) {
    lines.push([b.label, b.area.toFixed(2), b.vol.toFixed(2)]);
  }

  lines.push([]);
  lines.push(["Polygon Vertex #", "X / Easting (m)", "Y / Northing (m)"]);
  polygon.forEach((p, i) => lines.push([i + 1, p.x.toFixed(3), p.y.toFixed(3)]));

  const csv = lines.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n");
  downloadBlob(csv, "landfill-volume-report.csv", "text/csv;charset=utf-8");
}

export function exportGeoJSONPolygon(state) {
  const { polygon, result, datum } = state;
  if (!polygon || polygon.length < 3 || !result) return;

  const ring = [...polygon.map((p) => [p.x, p.y]), [polygon[0].x, polygon[0].y]];
  const gj = {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: {
          datum_mode: datum.mode,
          area_m2: Number(result.planarArea.toFixed(2)),
          perimeter_m: Number(result.perimeter.toFixed(2)),
          fill_volume_m3: Number(result.fillVolume.toFixed(2)),
          cut_volume_m3: Number(result.cutVolume.toFixed(2)),
          net_volume_m3: Number(result.netVolume.toFixed(2)),
          loose_borrow_m3: Number(result.looseFillVolume.toFixed(2)),
          mean_ground_rl_m: Number(result.meanGroundZ.toFixed(3)),
          mean_target_rl_m: Number(result.meanTargetZ.toFixed(3)),
          max_fill_depth_m: Number(result.maxFillDepth.toFixed(3))
        },
        geometry: {
          type: "Polygon",
          coordinates: [ring]
        }
      }
    ]
  };

  downloadBlob(JSON.stringify(gj, null, 2), "marked-fill-area.geojson", "application/geo+json");
}

export function openPrintableReport(state, mapCanvas) {
  const { survey, datum, result, bulkingFactor, truckCapacity } = state;
  if (!result) return;

  const snapUrl = mapCanvas ? mapCanvas.toDataURL("image/png") : "";
  const datumSummary =
    datum.mode === "road"
      ? `Road Height Basis (${datum.followRoadProfile ? "Dynamic Nearest Road Profile" : `Fixed Road RL ${datum.roadRL.toFixed(2)}m`}, Offset ${datum.roadOffset >= 0 ? "+" : ""}${datum.roadOffset.toFixed(2)}m)`
      : datum.mode === "contour"
      ? `Uniform Target / Contour RL: ${datum.targetRL.toFixed(2)} m`
      : `Sloped Road Grade: ${datum.slopeStartRL.toFixed(2)}m → ${datum.slopeEndRL.toFixed(2)}m (Cross-slope ${datum.crossSlopePct}%)`;

  const bandRows = result.bands
    .map((b) => `<tr><td>${b.label}</td><td style="text-align:right">${b.area.toFixed(1)}</td><td style="text-align:right">${b.vol.toFixed(1)}</td></tr>`)
    .join("");

  const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Landfilling Volume Engineering Report</title>
  <style>
    body { font-family: Arial, sans-serif; color: #0f172a; margin: 28px; font-size: 13px; }
    h1 { margin: 0 0 4px; font-size: 20px; }
    .sub { color: #475569; margin-bottom: 16px; font-size: 12px; }
    .grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin-bottom: 16px; }
    .card { border: 1px solid #cbd5e1; border-radius: 6px; padding: 10px; }
    .lbl { font-size: 10px; color: #64748b; font-weight: 700; text-transform: uppercase; }
    .val { font-size: 18px; font-weight: 700; margin-top: 4px; }
    .cols { display: grid; grid-template-columns: 1.1fr 0.9fr; gap: 18px; align-items: start; }
    table { width: 100%; border-collapse: collapse; margin-bottom: 14px; }
    th, td { border-bottom: 1px solid #e2e8f0; padding: 6px 4px; text-align: left; }
    th { font-size: 11px; color: #475569; }
    img { width: 100%; border: 1px solid #cbd5e1; border-radius: 6px; }
    @media print { button { display: none; } }
  </style>
</head>
<body>
  <div style="display:flex;justify-content:space-between;align-items:center">
    <div>
      <h1>Site Landfilling &amp; Earthwork Volume Report</h1>
      <div class="sub">Survey: ${survey.name} | ${datumSummary} | Generated ${new Date().toLocaleString()}</div>
    </div>
    <button onclick="window.print()" style="padding:8px 14px;cursor:pointer">Print / Save PDF</button>
  </div>
  <div class="grid">
    <div class="card"><div class="lbl">Fill Volume (Compacted)</div><div class="val">${result.fillVolume.toLocaleString(undefined, { maximumFractionDigits: 1 })} m³</div></div>
    <div class="card"><div class="lbl">Cut Volume</div><div class="val">${result.cutVolume.toLocaleString(undefined, { maximumFractionDigits: 1 })} m³</div></div>
    <div class="card"><div class="lbl">Net Fill Balance</div><div class="val">${result.netVolume.toLocaleString(undefined, { maximumFractionDigits: 1 })} m³</div></div>
    <div class="card"><div class="lbl">Marked Area</div><div class="val">${result.planarArea.toLocaleString(undefined, { maximumFractionDigits: 1 })} m²</div></div>
  </div>
  <div class="cols">
    <div>
      ${snapUrl ? `<img src="${snapUrl}" alt="Site Map Snapshot" />` : ""}
    </div>
    <div>
      <table>
        <tr><th colspan="2">Area &amp; Elevation Summary</th></tr>
        <tr><td>Area (Hectares / Acres)</td><td style="text-align:right">${(result.planarArea / 10000).toFixed(3)} ha / ${(result.planarArea / 4046.856).toFixed(3)} ac</td></tr>
        <tr><td>3D Terrain Surface Area</td><td style="text-align:right">${result.surfaceArea3D.toFixed(1)} m²</td></tr>
        <tr><td>Perimeter</td><td style="text-align:right">${result.perimeter.toFixed(1)} m</td></tr>
        <tr><td>Existing Ground Min / Max RL</td><td style="text-align:right">${result.minGroundZ.toFixed(2)} / ${result.maxGroundZ.toFixed(2)} m</td></tr>
        <tr><td>Existing Ground Mean RL</td><td style="text-align:right">${result.meanGroundZ.toFixed(2)} m</td></tr>
        <tr><td>Design Target Mean RL</td><td style="text-align:right">${result.meanTargetZ.toFixed(2)} m</td></tr>
        <tr><td>Mean / Max Fill Depth</td><td style="text-align:right">${result.meanFillDepth.toFixed(2)} / ${result.maxFillDepth.toFixed(2)} m</td></tr>
        <tr><td>Loose Borrow Soil (×${bulkingFactor.toFixed(2)})</td><td style="text-align:right">${result.looseFillVolume.toFixed(0)} m³ (${result.truckTrips} × ${truckCapacity}m³ trips)</td></tr>
      </table>
      <table>
        <thead><tr><th>Depth Band</th><th style="text-align:right">Area (m²)</th><th style="text-align:right">Volume (m³)</th></tr></thead>
        <tbody>${bandRows}</tbody>
      </table>
    </div>
  </div>
</body>
</html>`;

  const w = window.open("", "_blank");
  if (w) {
    w.document.write(html);
    w.document.close();
  }
}
