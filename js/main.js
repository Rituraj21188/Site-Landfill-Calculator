import { createDemoSurvey } from "./demo-survey.js";
import { loadBogibeelSurvey } from "./bogibeel-loader.js";
import { extractContours } from "./contours.js";
import {
  calculatePolygonVolumes,
  evaluateTargetRL,
  nearestRoadInfo,
  polygonCentroid,
  sampleCrossSection,
  sampleDEM
} from "./volume-engine.js";
import { MapViewport } from "./map-viewport.js";
import { renderCrossSection, Terrain3DViewer } from "./charts-and-3d.js";
import { parseDXF, parseKML, transformCadPoint } from "./cad-kml-loader.js";
import { loadContoursGeoJSON, loadDemGeoTIFF, loadOrthoFile, loadRoadGeoJSON } from "./geotiff-loader.js";
import { exportCSVReport, exportGeoJSONPolygon, openPrintableReport } from "./report-export.js";

const TOOL_HINTS = {
  inspect: "Drag to pan, scroll to zoom. Drag polygon corners to reshape. Hover anywhere for Ground RL & Fill Depth.",
  polygon: "Click vertices to mark a custom landfill area. Double-click or click the first vertex to close.",
  rect: "Click and drag across the site to mark a rectangular area.",
  pickRoad: "Click on the road to sample Road Crown RL from the DEM.",
  pickContour: "Click any contour or ground point to set Target Finish RL.",
  section: "Click start (A) and end (B) points to inspect Ground DEM vs. Fill Level cross-section.",
  measure: "Click points to measure distance (m). Double-click to clear.",
  moveCad: "Drag anywhere on the map to position your AutoCAD drawing over the drone survey."
};

const state = {
  survey: null,
  contours: [],
  contourInterval: 1.0,
  polygon: [],
  sectionLine: null,
  sectionPts: [],
  datum: {
    mode: "road",
    roadRL: 104.50,
    roadOffset: 0.30,
    followRoadProfile: true,
    targetRL: 104.00,
    slopeStartRL: 104.30,
    slopeEndRL: 105.10,
    crossSlopePct: -0.5,
    slopeP1: { x: 30, y: 30 },
    slopeP2: { x: 40, y: 150 }
  },
  slopePickStep: 0,
  bulkingFactor: 1.20,
  truckCapacity: 16,
  lastResult: null,
  savedZones: [],
  cadOverlay: null,
  kmlOverlay: null
};

const el = (id) => document.getElementById(id);

let viewport;
let viewer3D;

function formatNum(v, decimals = 1) {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  return v.toLocaleString(undefined, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals
  });
}

function updateDemLegends() {
  const dem = state.survey.dem;
  el("demMinLabel").textContent = `${dem.minZ.toFixed(1)} m`;
  el("demMidLabel").textContent = `${((dem.minZ + dem.maxZ) * 0.5).toFixed(1)} m`;
  el("demMaxLabel").textContent = `${dem.maxZ.toFixed(1)} m`;

  const tMin = Math.floor(dem.minZ - 0.5);
  const tMax = Math.ceil(dem.maxZ + 3.0);
  const rng = el("rngTargetRL");
  rng.min = tMin;
  rng.max = tMax;
  el("lblTargetMin").textContent = `${tMin.toFixed(1)} m`;
  el("lblTargetMax").textContent = `${tMax.toFixed(1)} m`;

  // Populate contour snap dropdown
  const sel = el("selContourSnap");
  sel.innerHTML = "";
  for (const c of state.contours) {
    const opt = document.createElement("option");
    opt.value = c.level;
    opt.textContent = `${c.level.toFixed(2)} m${c.isMajor ? " (Major Contour)" : ""}`;
    sel.appendChild(opt);
  }
}

function syncDatumUI() {
  const d = state.datum;
  document.querySelectorAll("#datumTabs .mode-tab").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.mode === d.mode);
  });
  el("datumRoadPanel").classList.toggle("hidden", d.mode !== "road");
  el("datumContourPanel").classList.toggle("hidden", d.mode !== "contour");
  el("datumSlopedPanel").classList.toggle("hidden", d.mode !== "sloped");

  el("inpRoadRL").value = d.roadRL.toFixed(2);
  el("chkFollowRoadProfile").checked = d.followRoadProfile;
  el("rngRoadOffset").value = d.roadOffset;
  el("valRoadOffset").textContent = `${d.roadOffset >= 0 ? "+" : ""}${d.roadOffset.toFixed(2)} m`;
  document.querySelectorAll(".quick-pills .pill").forEach((p) => {
    p.classList.toggle("active", Math.abs(parseFloat(p.dataset.offset) - d.roadOffset) < 0.01);
  });

  el("inpTargetRL").value = d.targetRL.toFixed(2);
  el("rngTargetRL").value = d.targetRL;
  el("inpSlopeStartRL").value = d.slopeStartRL.toFixed(2);
  el("inpSlopeEndRL").value = d.slopeEndRL.toFixed(2);
  el("inpCrossSlope").value = d.crossSlopePct;
}

function recalculateAll() {
  viewport.setDatum({ ...state.datum });

  const roadRef = state.survey.roadSegments || state.survey.roadLine;
  const res = calculatePolygonVolumes(
    state.survey.dem,
    state.polygon,
    state.datum,
    roadRef,
    {
      bulkingFactor: state.bulkingFactor,
      truckCapacity: state.truckCapacity
    }
  );
  state.lastResult = res;

  if (!res) {
    ["kpiFillVol", "kpiCutVol", "kpiNetVol", "kpiArea", "metPerimeter", "metSurfaceArea",
      "metAreaUnits", "metGroundMinMax", "metGroundMean", "metTargetMean", "metMeanFill",
      "metMaxFill", "metMaxCut", "metLooseFill", "metTruckTrips"].forEach((id) => {
      el(id).textContent = "—";
    });
    el("kpiAreaSub").textContent = "Mark an area on the map";
    el("depthBandsBody").innerHTML = `<tr><td colspan="3" class="empty-note">Mark an area to compute bands</td></tr>`;
  } else {
    el("kpiFillVol").textContent = `${formatNum(res.fillVolume, 1)} m³`;
    el("kpiCutVol").textContent = `${formatNum(res.cutVolume, 1)} m³`;
    el("kpiNetVol").textContent = `${res.netVolume >= 0 ? "+" : ""}${formatNum(res.netVolume, 1)} m³`;
    el("kpiArea").textContent = `${formatNum(res.planarArea, 1)} m²`;
    el("kpiAreaSub").textContent = `${(res.planarArea * 10.7639).toFixed(0)} sq.ft`;

    el("metPerimeter").textContent = `${formatNum(res.perimeter, 2)} m`;
    el("metSurfaceArea").textContent = `${formatNum(res.surfaceArea3D, 1)} m²`;
    el("metAreaUnits").textContent = `${(res.planarArea / 4046.856).toFixed(3)} ac / ${(res.planarArea / 10000).toFixed(3)} ha`;
    el("metGroundMinMax").textContent = `${res.minGroundZ.toFixed(2)} / ${res.maxGroundZ.toFixed(2)} m`;
    el("metGroundMean").textContent = `${res.meanGroundZ.toFixed(2)} m`;
    el("metTargetMean").textContent = `${res.meanTargetZ.toFixed(2)} m`;
    el("metMeanFill").textContent = `${res.meanFillDepth.toFixed(2)} m`;
    el("metMaxFill").textContent = `${res.maxFillDepth.toFixed(2)} m`;
    el("metMaxCut").textContent = `${res.maxCutDepth.toFixed(2)} m`;

    el("metLooseFill").textContent = `${formatNum(res.looseFillVolume, 0)} m³`;
    el("metTruckTrips").textContent = `${res.truckTrips.toLocaleString()} trips`;

    el("depthBandsBody").innerHTML = res.bands
      .map((b) => `
        <tr>
          <td class="${b.isCut ? "accent-red" : ""}">${b.label}</td>
          <td class="num">${formatNum(b.area, 1)}</td>
          <td class="num">${formatNum(b.vol, 1)}</td>
        </tr>`)
      .join("");
  }

  // Update cross-section chart
  if (state.sectionLine && state.sectionLine.length === 2) {
    state.sectionPts = sampleCrossSection(
      state.survey.dem,
      state.sectionLine[0],
      state.sectionLine[1],
      state.datum,
      state.survey.roadSegments || state.survey.roadLine
    );
    const len = Math.hypot(
      state.sectionLine[1].x - state.sectionLine[0].x,
      state.sectionLine[1].y - state.sectionLine[0].y
    );
    el("sectionMeta").textContent = `Length ${len.toFixed(1)} m • Ground DEM vs. Target Datum`;
  } else {
    state.sectionPts = [];
  }
  renderCrossSection(el("sectionCanvas"), state.sectionPts);

  if (!el("modal3D").classList.contains("hidden")) {
    viewer3D.setState({
      survey: state.survey,
      polygon: state.polygon,
      datum: state.datum,
      evaluateTarget: evaluateTargetRL,
      pointInPoly: (x, y, poly) => {
        let inside = false;
        for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
          const xi = poly[i].x, yi = poly[i].y, xj = poly[j].x, yj = poly[j].y;
          if (((yi > y) !== (yj > y)) && (x < ((xj - xi) * (y - yi)) / ((yj - yi) || 1e-12) + xi)) inside = !inside;
        }
        return inside;
      }
    });
    viewer3D.render();
  }
}

function setActiveTool(toolName) {
  viewport.setTool(toolName);
  document.querySelectorAll("#toolGrid .tool-btn[data-tool]").forEach((b) => {
    b.classList.toggle("active", b.dataset.tool === toolName);
  });
  el("toolHint").textContent = TOOL_HINTS[toolName] || "";
  el("drawActionBanner").classList.toggle("hidden", toolName !== "polygon");
  el("drawBannerText").textContent = "Click points on the map to mark fill boundary…";
}

function applyPresetZone(presetKey) {
  const preset = state.survey?.presets?.[presetKey];
  if (!preset) return;
  state.polygon = preset.polygon.map((p) => ({ ...p }));
  state.sectionLine = preset.section.map((p) => ({ ...p }));

  if (preset.mode === "road") {
    state.datum.mode = "road";
    state.datum.roadOffset = preset.roadOffset ?? 0.3;
    state.datum.followRoadProfile = preset.followRoadProfile ?? true;
  } else if (preset.mode === "contour") {
    state.datum.mode = "contour";
    state.datum.targetRL = preset.targetRL ?? 103.5;
  }

  viewport.setPolygon(state.polygon);
  viewport.setSectionLine(state.sectionLine);
  syncDatumUI();
  recalculateAll();
}

function loadSurveyIntoApp(survey) {
  state.survey = survey;
  const dem = survey.dem;

  if (survey.customContours) {
    state.contours = survey.customContours;
  } else {
    state.contours = extractContours(dem, state.contourInterval);
  }

  const w = dem.bounds.maxX - dem.bounds.minX;
  const h = dem.bounds.maxY - dem.bounds.minY;
  el("siteMetaLabel").textContent = `${survey.name} • ${w.toFixed(0)}m × ${h.toFixed(0)}m • ${dem.cellSizeX.toFixed(2)}m DEM`;

  // Default slope points
  state.datum.slopeP1 = { x: dem.bounds.minX + w * 0.15, y: dem.bounds.minY + h * 0.15 };
  state.datum.slopeP2 = { x: dem.bounds.minX + w * 0.18, y: dem.bounds.minY + h * 0.85 };
  const midZ = (dem.minZ + dem.maxZ) * 0.5;
  state.datum.targetRL = Math.round((midZ + 1.0) * 10) / 10;
  state.datum.roadRL = Math.round((dem.maxZ - 0.5) * 10) / 10;
  state.datum.slopeStartRL = state.datum.roadRL - 0.3;
  state.datum.slopeEndRL = state.datum.roadRL + 0.5;

  viewport.setSurvey(survey, state.contours);
  updateDemLegends();

  if (survey.presets?.plotA) {
    el("presetZoneSelect").value = "plotA";
    applyPresetZone("plotA");
  } else {
    // Default central rectangle for uploaded custom DEM
    state.polygon = [
      { x: dem.bounds.minX + w * 0.25, y: dem.bounds.minY + h * 0.25 },
      { x: dem.bounds.minX + w * 0.75, y: dem.bounds.minY + h * 0.25 },
      { x: dem.bounds.minX + w * 0.75, y: dem.bounds.minY + h * 0.75 },
      { x: dem.bounds.minX + w * 0.25, y: dem.bounds.minY + h * 0.75 }
    ];
    state.sectionLine = [
      { x: dem.bounds.minX + w * 0.1, y: dem.bounds.minY + h * 0.5 },
      { x: dem.bounds.minX + w * 0.9, y: dem.bounds.minY + h * 0.5 }
    ];
    viewport.setPolygon(state.polygon);
    viewport.setSectionLine(state.sectionLine);
    syncDatumUI();
    recalculateAll();
  }
}

function renderSavedZones() {
  const wrap = el("savedZonesList");
  if (state.savedZones.length === 0) {
    wrap.innerHTML = `<div class="empty-note">No saved zones yet. Mark an area and save to compare multiple plots.</div>`;
    return;
  }
  wrap.innerHTML = state.savedZones
    .map((z, idx) => `
      <div class="zone-card" data-idx="${idx}">
        <div>
          <div class="zone-card-title">${z.name}</div>
          <div class="zone-card-meta">${formatNum(z.area, 0)} m² • Fill ${formatNum(z.fill, 0)} m³</div>
        </div>
        <button class="btn-link-danger" data-del="${idx}" title="Delete">×</button>
      </div>`)
    .join("");

  wrap.querySelectorAll(".zone-card").forEach((card) => {
    card.addEventListener("click", (e) => {
      if (e.target.dataset.del !== undefined) {
        state.savedZones.splice(Number(e.target.dataset.del), 1);
        renderSavedZones();
        return;
      }
      const z = state.savedZones[Number(card.dataset.idx)];
      if (!z) return;
      state.polygon = z.polygon.map((p) => ({ ...p }));
      state.datum = { ...z.datum };
      viewport.setPolygon(state.polygon);
      syncDatumUI();
      recalculateAll();
    });
  });
}

// --- AutoCAD (.dxf / image) Overlay Helpers ---
function setupCadOverlay(cadData, labelName) {
  const b = state.survey.dem.bounds;
  const siteCx = (b.minX + b.maxX) * 0.5;
  const siteCy = (b.minY + b.maxY) * 0.5;

  // Check if CAD already sits inside DEM bounds; if not, auto-center on site!
  const cb = cadData.bounds;
  const overlapsSite =
    cb.maxX >= b.minX && cb.minX <= b.maxX &&
    cb.maxY >= b.minY && cb.minY <= b.maxY;

  const placement = {
    scale: 1,
    rotationDeg: 0,
    offsetX: overlapsSite ? 0 : (siteCx - cb.cx),
    offsetY: overlapsSite ? 0 : (siteCy - cb.cy),
    opacity: 0.92
  };

  state.cadOverlay = {
    kind: cadData.kind,
    dxfData: cadData.kind === "dxf" ? cadData : null,
    image: cadData.kind === "image" ? cadData.image : null,
    bounds: cb,
    placement
  };

  el("cadControlsBox").classList.remove("hidden");
  el("lblCadName").textContent = labelName;
  el("chkCadVisible").checked = true;
  el("selCadScale").value = "1";
  el("inpCadRot").value = "0";
  el("inpCadOffX").value = placement.offsetX.toFixed(1);
  el("inpCadOffY").value = placement.offsetY.toFixed(1);

  const polys = cadData.closedPolygons || [];
  el("btnCadToFillArea").classList.toggle("hidden", polys.length === 0);
  el("cadPolySelectWrap").classList.toggle("hidden", polys.length === 0);
  if (polys.length > 0) {
    el("selCadPolygon").innerHTML = polys
      .map((p, i) => `<option value="${i}">Layer "${p.layer}" (${p.pts.length} pts)</option>`)
      .join("");
  }

  viewport.layers.cad = true;
  viewport.setCadOverlay(state.cadOverlay);
}

function generateSampleDxfText() {
  // Realistic commercial site layout DXF in meters matching demo plot
  return [
    "0", "SECTION", "2", "TABLES",
    "0", "TABLE", "2", "LAYER",
    "0", "LAYER", "2", "PLOT_BOUNDARY", "62", "4",
    "0", "LAYER", "2", "BUILDING_FOOTPRINT", "62", "2",
    "0", "LAYER", "2", "INTERNAL_ROAD", "62", "1",
    "0", "LAYER", "2", "DRAIN_LINE", "62", "3",
    "0", "ENDTAB", "0", "ENDSEC",
    "0", "SECTION", "2", "ENTITIES",
    // Outer Plot Boundary (closed LWPOLYLINE)
    "0", "LWPOLYLINE", "8", "PLOT_BOUNDARY", "70", "1",
    "10", "58", "20", "40",
    "10", "168", "20", "40",
    "10", "168", "20", "126",
    "10", "66", "20", "126",
    // Warehouse / Commercial Block A
    "0", "LWPOLYLINE", "8", "BUILDING_FOOTPRINT", "70", "1",
    "10", "76", "20", "62",
    "10", "118", "20", "62",
    "10", "118", "20", "110",
    "10", "76", "20", "110",
    // Warehouse Block B
    "0", "LWPOLYLINE", "8", "BUILDING_FOOTPRINT", "70", "1",
    "10", "126", "20", "56",
    "10", "158", "20", "56",
    "10", "158", "20", "98",
    "10", "126", "20", "98",
    // Internal Approach Road from Highway
    "0", "LINE", "8", "INTERNAL_ROAD", "10", "38", "20", "50", "11", "166", "21", "50",
    "0", "LINE", "8", "INTERNAL_ROAD", "10", "38", "20", "58", "11", "76", "21", "58",
    // Storm Drain
    "0", "LINE", "8", "DRAIN_LINE", "10", "56", "20", "42", "11", "56", "21", "124",
    // Labels
    "0", "TEXT", "8", "BUILDING_FOOTPRINT", "10", "82", "20", "86", "40", "3.2", "1", "CAD: BLOCK A (FFL +0.3m)",
    "0", "TEXT", "8", "BUILDING_FOOTPRINT", "10", "130", "20", "76", "40", "3.0", "1", "CAD: BLOCK B",
    "0", "TEXT", "8", "INTERNAL_ROAD", "10", "90", "20", "53", "40", "2.5", "1", "PROPOSED 8m ACCESS",
    "0", "ENDSEC", "0", "EOF"
  ].join("\n");
}

function generateSampleKmlText() {
  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>Sample Site KML Survey</name>
    <Placemark>
      <name>KML Phase-1 Industrial Yard</name>
      <Polygon>
        <outerBoundaryIs>
          <LinearRing>
            <coordinates>
              93.72000,25.90000,0
              93.72085,25.90000,0
              93.72090,25.90065,0
              93.72005,25.90068,0
              93.72000,25.90000,0
            </coordinates>
          </LinearRing>
        </outerBoundaryIs>
      </Polygon>
    </Placemark>
    <Placemark>
      <name>KML Phase-2 Expansion Pocket</name>
      <Polygon>
        <outerBoundaryIs>
          <LinearRing>
            <coordinates>
              93.72095,25.90010,0
              93.72150,25.90010,0
              93.72150,25.90060,0
              93.72095,25.90060,0
              93.72095,25.90010,0
            </coordinates>
          </LinearRing>
        </outerBoundaryIs>
      </Polygon>
    </Placemark>
  </Document>
</kml>`;
}

function applyKmlText(xmlText) {
  const kml = parseKML(xmlText, state.survey.dem);
  state.kmlOverlay = kml;
  viewport.layers.kml = true;
  viewport.setKmlOverlay(kml);

  el("kmlZonesBox").classList.remove("hidden");
  el("chkKmlVisible").checked = true;

  const list = el("kmlPolygonsList");
  if (kml.polygons.length === 0) {
    list.innerHTML = `<div class="empty-note">Loaded ${kml.lines.length} KML line(s).</div>`;
    return;
  }

  list.innerHTML = kml.polygons
    .map((poly, i) => `
      <div class="kml-item">
        <span>${poly.name}</span>
        <button class="btn btn-small btn-primary" data-kml-idx="${i}">Calc Fill</button>
      </div>`)
    .join("");

  list.querySelectorAll("button[data-kml-idx]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const poly = kml.polygons[Number(btn.dataset.kmlIdx)];
      if (!poly) return;
      state.polygon = poly.pts.map((p) => ({ x: p.x, y: p.y }));
      viewport.setPolygon(state.polygon);
      recalculateAll();
    });
  });

  // Automatically select first KML polygon for immediate landfill calculation
  state.polygon = kml.polygons[0].pts.map((p) => ({ x: p.x, y: p.y }));
  viewport.setPolygon(state.polygon);
  recalculateAll();
}

async function handleCadFile(file) {
  const lower = file.name.toLowerCase();
  if (lower.endsWith(".dxf")) {
    const text = await file.text();
    const dxf = parseDXF(text);
    setupCadOverlay(dxf, file.name);
  } else {
    const url = URL.createObjectURL(file);
    const img = await new Promise((resolve, reject) => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = () => reject(new Error("Could not load CAD image/SVG."));
      im.src = url;
    });
    const b = state.survey.dem.bounds;
    const w = (b.maxX - b.minX) * 0.65;
    const h = w * (img.height / Math.max(1, img.width));
    const cx = (b.minX + b.maxX) * 0.5;
    const cy = (b.minY + b.maxY) * 0.5;
    setupCadOverlay({
      kind: "image",
      image: img,
      closedPolygons: [],
      bounds: { minX: cx - w / 2, maxX: cx + w / 2, minY: cy - h / 2, maxY: cy + h / 2, cx, cy }
    }, file.name);
  }
}

function bindUI() {
  // Tool Buttons
  document.querySelectorAll("#toolGrid .tool-btn[data-tool]").forEach((btn) => {
    btn.addEventListener("click", () => setActiveTool(btn.dataset.tool));
  });

  el("btnClearPolygon").addEventListener("click", () => {
    state.polygon = [];
    viewport.setPolygon([]);
    recalculateAll();
  });

  el("btnFinishDraw").addEventListener("click", () => {
    viewport.finishDraftPolygon();
    setActiveTool("inspect");
  });
  el("btnUndoVertex").addEventListener("click", () => viewport.undoDraftVertex());
  el("btnCancelDraw").addEventListener("click", () => {
    viewport.cancelDraft();
    setActiveTool("inspect");
  });

  // Map Zoom
  el("btnZoomIn").addEventListener("click", () => viewport.zoomBy(1.25));
  el("btnZoomOut").addEventListener("click", () => viewport.zoomBy(0.8));
  el("btnResetView").addEventListener("click", () => viewport.fitToSite());

  // Preset Zones
  el("presetZoneSelect").addEventListener("change", (e) => {
    if (e.target.value === "__demo__") {
      loadSurveyIntoApp(createDemoSurvey());
      return;
    }
    if (e.target.value) applyPresetZone(e.target.value);
  });

  // Layer Controls
  el("chkOrtho").addEventListener("change", (e) => {
    viewport.layers.ortho = e.target.checked;
    viewport.render();
  });
  el("rngOrthoOpacity").addEventListener("input", (e) => {
    viewport.layers.orthoOpacity = Number(e.target.value) / 100;
    el("valOrthoOpacity").textContent = `${e.target.value}%`;
    viewport.render();
  });

  el("chkDem").addEventListener("change", (e) => {
    viewport.layers.dem = e.target.checked;
    viewport.render();
  });
  el("rngDemOpacity").addEventListener("input", (e) => {
    viewport.layers.demOpacity = Number(e.target.value) / 100;
    el("valDemOpacity").textContent = `${e.target.value}%`;
    viewport.render();
  });

  el("chkContours").addEventListener("change", (e) => {
    viewport.layers.contours = e.target.checked;
    viewport.render();
  });
  el("chkContourLabels").addEventListener("change", (e) => {
    viewport.layers.contourLabels = e.target.checked;
    viewport.render();
  });
  el("selContourInterval").addEventListener("change", (e) => {
    state.contourInterval = Number(e.target.value);
    if (state.contourInterval === 1.0 && state.survey.customContours) {
      state.contours = state.survey.customContours;
    } else {
      state.contours = extractContours(state.survey.dem, state.contourInterval);
    }
    viewport.setContours(state.contours);
    updateDemLegends();
  });

  el("chkRoad").addEventListener("change", (e) => {
    viewport.layers.road = e.target.checked;
    viewport.render();
  });
  el("chkHeatmap").addEventListener("change", (e) => {
    viewport.layers.heatmap = e.target.checked;
    viewport.render();
  });
  el("rngHeatmapOpacity").addEventListener("input", (e) => {
    viewport.layers.heatmapOpacity = Number(e.target.value) / 100;
    el("valHeatmapOpacity").textContent = `${e.target.value}%`;
    viewport.render();
  });

  // Datum Mode Tabs
  document.querySelectorAll("#datumTabs .mode-tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      state.datum.mode = tab.dataset.mode;
      syncDatumUI();
      recalculateAll();
    });
  });

  // Road Datum Controls
  el("inpRoadRL").addEventListener("input", (e) => {
    state.datum.roadRL = Number(e.target.value) || 0;
    state.datum.followRoadProfile = false;
    el("chkFollowRoadProfile").checked = false;
    recalculateAll();
  });
  el("chkFollowRoadProfile").addEventListener("change", (e) => {
    state.datum.followRoadProfile = e.target.checked;
    recalculateAll();
  });
  el("btnSampleRoadNearest").addEventListener("click", () => {
    const roadRef = state.survey.roadSegments || state.survey.roadLine;
    if (state.polygon.length >= 3 && roadRef?.length) {
      const c = polygonCentroid(state.polygon);
      const info = nearestRoadInfo(roadRef, c.x, c.y);
      if (info) {
        state.datum.roadRL = Math.round(info.rl * 100) / 100;
        syncDatumUI();
        recalculateAll();
      }
    } else {
      setActiveTool("pickRoad");
    }
  });
  el("rngRoadOffset").addEventListener("input", (e) => {
    state.datum.roadOffset = Number(e.target.value);
    syncDatumUI();
    recalculateAll();
  });
  document.querySelectorAll(".quick-pills .pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      state.datum.roadOffset = Number(pill.dataset.offset);
      syncDatumUI();
      recalculateAll();
    });
  });

  // Contour / Target RL Controls
  el("inpTargetRL").addEventListener("input", (e) => {
    state.datum.targetRL = Number(e.target.value) || 0;
    el("rngTargetRL").value = state.datum.targetRL;
    recalculateAll();
  });
  el("rngTargetRL").addEventListener("input", (e) => {
    state.datum.targetRL = Number(e.target.value);
    el("inpTargetRL").value = state.datum.targetRL.toFixed(2);
    recalculateAll();
  });
  el("selContourSnap").addEventListener("change", (e) => {
    state.datum.targetRL = Number(e.target.value);
    syncDatumUI();
    recalculateAll();
  });
  el("btnPickContourMode").addEventListener("click", () => setActiveTool("pickContour"));

  // Sloped Grade Controls
  el("inpSlopeStartRL").addEventListener("input", (e) => {
    state.datum.slopeStartRL = Number(e.target.value) || 0;
    recalculateAll();
  });
  el("inpSlopeEndRL").addEventListener("input", (e) => {
    state.datum.slopeEndRL = Number(e.target.value) || 0;
    recalculateAll();
  });
  el("inpCrossSlope").addEventListener("input", (e) => {
    state.datum.crossSlopePct = Number(e.target.value) || 0;
    recalculateAll();
  });
  el("btnPickSlopePoints").addEventListener("click", () => {
    state.slopePickStep = 0;
    setActiveTool("pickRoad");
    el("toolHint").textContent = "Click Start Point RL on the road, then click End Point RL.";
  });

  // Bulking & Dumper Capacity
  el("inpBulking").addEventListener("input", (e) => {
    state.bulkingFactor = Math.max(1, Number(e.target.value) || 1.2);
    recalculateAll();
  });
  el("inpTruckCap").addEventListener("input", (e) => {
    state.truckCapacity = Math.max(1, Number(e.target.value) || 16);
    recalculateAll();
  });

  // Saved Zones
  el("btnSaveZone").addEventListener("click", () => {
    if (!state.lastResult || state.polygon.length < 3) return;
    state.savedZones.push({
      name: `Zone ${state.savedZones.length + 1} (${state.datum.mode})`,
      area: state.lastResult.planarArea,
      fill: state.lastResult.fillVolume,
      polygon: state.polygon.map((p) => ({ ...p })),
      datum: { ...state.datum }
    });
    renderSavedZones();
  });

  // Cross-Section Drawer
  el("btnDrawSectionQuick").addEventListener("click", () => setActiveTool("section"));
  el("btnToggleSection").addEventListener("click", () => {
    const drawer = el("sectionDrawer");
    drawer.classList.toggle("collapsed");
    el("btnToggleSection").textContent = drawer.classList.contains("collapsed") ? "Expand" : "Collapse";
    setTimeout(() => {
      viewport.resize();
      renderCrossSection(el("sectionCanvas"), state.sectionPts);
    }, 200);
  });

  el("sectionCanvas").addEventListener("mousemove", (e) => {
    if (!state.sectionPts.length) return;
    const rect = el("sectionCanvas").getBoundingClientRect();
    const padLeft = 52;
    const padRight = 20;
    const pw = rect.width - padLeft - padRight;
    const rel = (e.clientX - rect.left - padLeft) / pw;
    const maxD = state.sectionPts[state.sectionPts.length - 1].dist;
    renderCrossSection(el("sectionCanvas"), state.sectionPts, rel * maxD);
  });
  el("sectionCanvas").addEventListener("mouseleave", () => {
    renderCrossSection(el("sectionCanvas"), state.sectionPts, null);
  });

  // AutoCAD Overlay UI
  el("quickCadFile").addEventListener("change", async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      await handleCadFile(f);
    } catch (err) {
      alert(err.message);
    }
    e.target.value = "";
  });
  el("btnSampleCad").addEventListener("click", () => {
    const dxf = parseDXF(generateSampleDxfText());
    setupCadOverlay(dxf, "Sample_Site_Layout.dxf");
  });
  el("chkCadVisible").addEventListener("change", (e) => {
    viewport.layers.cad = e.target.checked;
    viewport.render();
  });
  el("btnRemoveCad").addEventListener("click", () => {
    state.cadOverlay = null;
    el("cadControlsBox").classList.add("hidden");
    viewport.setCadOverlay(null);
  });
  const syncCadPlacement = () => {
    if (!state.cadOverlay) return;
    state.cadOverlay.placement.scale = Number(el("selCadScale").value) || 1;
    state.cadOverlay.placement.rotationDeg = Number(el("inpCadRot").value) || 0;
    state.cadOverlay.placement.offsetX = Number(el("inpCadOffX").value) || 0;
    state.cadOverlay.placement.offsetY = Number(el("inpCadOffY").value) || 0;
    viewport.render();
  };
  ["selCadScale", "inpCadRot", "inpCadOffX", "inpCadOffY"].forEach((id) => {
    el(id).addEventListener("input", syncCadPlacement);
  });
  el("btnCenterCad").addEventListener("click", () => {
    if (!state.cadOverlay) return;
    const b = state.survey.dem.bounds;
    const cb = state.cadOverlay.bounds;
    state.cadOverlay.placement.offsetX = (b.minX + b.maxX) * 0.5 - cb.cx;
    state.cadOverlay.placement.offsetY = (b.minY + b.maxY) * 0.5 - cb.cy;
    el("inpCadOffX").value = state.cadOverlay.placement.offsetX.toFixed(1);
    el("inpCadOffY").value = state.cadOverlay.placement.offsetY.toFixed(1);
    viewport.render();
  });
  el("btnCadToFillArea").addEventListener("click", () => {
    if (!state.cadOverlay?.dxfData?.closedPolygons?.length) return;
    const idx = Number(el("selCadPolygon").value) || 0;
    const poly = state.cadOverlay.dxfData.closedPolygons[idx];
    if (!poly) return;
    state.polygon = poly.pts.map((p) => transformCadPoint(p, state.cadOverlay.bounds, state.cadOverlay.placement));
    viewport.setPolygon(state.polygon);
    recalculateAll();
  });

  // KML Overlay UI
  el("quickKmlFile").addEventListener("change", async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      const txt = await f.text();
      applyKmlText(txt);
    } catch (err) {
      alert(err.message);
    }
    e.target.value = "";
  });
  el("btnSampleKml").addEventListener("click", () => {
    applyKmlText(generateSampleKmlText());
  });
  el("chkKmlVisible").addEventListener("change", (e) => {
    viewport.layers.kml = e.target.checked;
    viewport.render();
  });
  el("btnRemoveKml").addEventListener("click", () => {
    state.kmlOverlay = null;
    el("kmlZonesBox").classList.add("hidden");
    viewport.setKmlOverlay(null);
  });

  // Upload Survey Modal
  el("btnOpenUpload").addEventListener("click", () => {
    el("uploadError").classList.add("hidden");
    el("uploadModal").classList.remove("hidden");
  });
  el("btnCloseUpload").addEventListener("click", () => el("uploadModal").classList.add("hidden"));
  el("btnResetDemo").addEventListener("click", () => {
    loadSurveyIntoApp(createDemoSurvey());
    el("uploadModal").classList.add("hidden");
  });

  el("fileDem").addEventListener("change", (e) => {
    el("statusDem").textContent = e.target.files?.[0] ? `Selected: ${e.target.files[0].name}` : "Not selected";
  });
  el("fileOrtho").addEventListener("change", (e) => {
    el("statusOrtho").textContent = e.target.files?.[0] ? `Selected: ${e.target.files[0].name}` : "Optional";
  });
  el("fileContours").addEventListener("change", (e) => {
    el("statusContours").textContent = e.target.files?.[0] ? `Selected: ${e.target.files[0].name}` : "Optional";
  });
  el("fileRoad").addEventListener("change", (e) => {
    el("statusRoad").textContent = e.target.files?.[0] ? `Selected: ${e.target.files[0].name}` : "Optional";
  });
  el("fileModalKml").addEventListener("change", (e) => {
    el("statusModalKml").textContent = e.target.files?.[0] ? `Selected: ${e.target.files[0].name}` : "Optional";
  });

  el("btnApplySurvey").addEventListener("click", async () => {
    const errBox = el("uploadError");
    errBox.classList.add("hidden");
    const demFile = el("fileDem").files?.[0];
    const orthoFile = el("fileOrtho").files?.[0];
    const contoursFile = el("fileContours").files?.[0];
    const roadFile = el("fileRoad").files?.[0];
    const kmlOrCadFile = el("fileModalKml").files?.[0];

    try {
      if (!demFile) {
        throw new Error("Please select a DEM GeoTIFF (.tif) file first (or click Restore Built-in Demo Site).");
      }
      el("btnApplySurvey").textContent = "Processing…";
      const dem = await loadDemGeoTIFF(demFile);
      const ortho = orthoFile ? await loadOrthoFile(orthoFile, dem.bounds) : null;
      const customContours = contoursFile ? await loadContoursGeoJSON(contoursFile, dem) : null;
      const roadLine = roadFile ? await loadRoadGeoJSON(roadFile, dem) : [];

      const survey = {
        name: demFile.name.replace(/\.(tif|tiff)$/i, ""),
        isDemo: false,
        coordUnit: "m",
        dem,
        ortho,
        roadLine,
        customContours,
        presets: null
      };

      // If no ortho provided, auto-enable DEM hillshade layer
      if (!ortho) {
        el("chkDem").checked = true;
        viewport.layers.dem = true;
      }

      loadSurveyIntoApp(survey);

      if (kmlOrCadFile) {
        if (kmlOrCadFile.name.toLowerCase().endsWith(".kml")) {
          applyKmlText(await kmlOrCadFile.text());
        } else {
          await handleCadFile(kmlOrCadFile);
        }
      }

      el("uploadModal").classList.add("hidden");
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.remove("hidden");
    } finally {
      el("btnApplySurvey").textContent = "Load Into Web UI";
    }
  });

  // 3D Modal
  el("btnToggle3D").addEventListener("click", () => {
    el("modal3D").classList.remove("hidden");
    recalculateAll();
  });
  el("btnClose3D").addEventListener("click", () => el("modal3D").classList.add("hidden"));
  el("chk3DFillPlane").addEventListener("change", (e) => {
    viewer3D.showFillPlane = e.target.checked;
    viewer3D.render();
  });
  el("rng3DExag").addEventListener("input", (e) => {
    viewer3D.exag = Number(e.target.value);
    el("val3DExag").textContent = `${viewer3D.exag.toFixed(1)}×`;
    viewer3D.render();
  });

  // Reports
  el("btnExportReport").addEventListener("click", () => openPrintableReport({ ...state, result: state.lastResult }, el("mapCanvas")));
  el("btnExportCSV").addEventListener("click", () => exportCSVReport({ ...state, result: state.lastResult }));
  el("btnExportGeoJSON").addEventListener("click", () => exportGeoJSONPolygon({ ...state, result: state.lastResult }));
}

async function init() {
  viewport = new MapViewport(el("mapCanvas"), el("mapContainer"), {
    onHover: (wp) => {
      el("teleCoord").textContent = `${wp.x.toFixed(1)}, ${wp.y.toFixed(1)} m`;
      const gz = sampleDEM(state.survey.dem, wp.x, wp.y);
      if (gz === null) {
        el("teleGroundRL").textContent = "—";
        el("teleTargetRL").textContent = "—";
        el("teleCutFill").textContent = "—";
        el("teleVsRoad").textContent = "—";
        return;
      }
      const roadRef = state.survey.roadSegments || state.survey.roadLine;
      const tz = evaluateTargetRL(wp.x, wp.y, state.datum, roadRef);
      const diff = tz - gz;
      const roadInfo = nearestRoadInfo(roadRef, wp.x, wp.y);

      el("teleGroundRL").textContent = `${gz.toFixed(2)} m`;
      el("teleTargetRL").textContent = `${tz.toFixed(2)} m`;
      el("teleCutFill").textContent = diff >= 0 ? `Fill +${diff.toFixed(2)} m` : `Cut -${Math.abs(diff).toFixed(2)} m`;
      el("teleCutFill").className = `tele-val ${diff >= 0 ? "accent-cyan" : "accent-red"}`;
      if (roadInfo) {
        const vsR = gz - roadInfo.rl;
        el("teleVsRoad").textContent = `${vsR >= 0 ? "+" : ""}${vsR.toFixed(2)} m`;
      } else {
        el("teleVsRoad").textContent = "—";
      }
    },
    onPolygonChanged: (poly) => {
      state.polygon = poly.map((p) => ({ ...p }));
      recalculateAll();
    },
    onDraftPolygonChange: (count) => {
      el("drawBannerText").textContent = count < 3
        ? `Clicked ${count} point(s) — add at least ${3 - count} more`
        : `${count} vertices — click first vertex, double-click, or press Finish Area`;
    },
    onPickRoad: (wp) => {
      const z = sampleDEM(state.survey.dem, wp.x, wp.y);
      if (z === null) return;
      if (state.datum.mode === "sloped") {
        if (state.slopePickStep === 0) {
          state.datum.slopeP1 = wp;
          state.datum.slopeStartRL = Math.round(z * 100) / 100;
          state.slopePickStep = 1;
          el("toolHint").textContent = `Start RL set (${z.toFixed(2)}m). Now click End Point RL on road.`;
        } else {
          state.datum.slopeP2 = wp;
          state.datum.slopeEndRL = Math.round(z * 100) / 100;
          state.slopePickStep = 0;
          setActiveTool("inspect");
        }
      } else {
        state.datum.mode = "road";
        state.datum.followRoadProfile = false;
        state.datum.roadRL = Math.round(z * 100) / 100;
        setActiveTool("inspect");
      }
      syncDatumUI();
      recalculateAll();
    },
    onPickContour: (wp) => {
      const z = sampleDEM(state.survey.dem, wp.x, wp.y);
      if (z === null) return;
      state.datum.mode = "contour";
      state.datum.targetRL = Math.round(z * 20) / 20; // snap to 0.05m
      setActiveTool("inspect");
      syncDatumUI();
      recalculateAll();
    },
    onSectionComplete: (line) => {
      state.sectionLine = line;
      setActiveTool("inspect");
      recalculateAll();
    },
    onCadMoved: (placement) => {
      el("inpCadOffX").value = placement.offsetX.toFixed(1);
      el("inpCadOffY").value = placement.offsetY.toFixed(1);
    }
  });

  viewer3D = new Terrain3DViewer(el("canvas3D"));

  bindUI();
  try {
    const bogibeel = await loadBogibeelSurvey();
    loadSurveyIntoApp(bogibeel);
  } catch (err) {
    console.warn("Falling back to synthetic demo survey:", err);
    loadSurveyIntoApp(createDemoSurvey());
  }
}

window.addEventListener("DOMContentLoaded", () => { init(); });
