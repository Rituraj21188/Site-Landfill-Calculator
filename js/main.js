import { loadBogibeelSurvey } from "./bogibeel-loader.js";
import { createDemoSurvey } from "./demo-survey.js";
import { extractContours } from "./contours.js";
import {
  calculatePolygonVolumes,
  evaluateTargetRL,
  sampleCrossSection,
  sampleDEM
} from "./volume-engine.js";
import { MapViewport } from "./map-viewport.js";
import { renderCrossSection, Terrain3DViewer } from "./charts-and-3d.js";
import { parseDXF, parseKML, transformCadPoint, utmToLatLon } from "./cad-kml-loader.js";
import { loadContoursGeoJSON, loadDemGeoTIFF, loadOrthoFile, loadRoadGeoJSON } from "./geotiff-loader.js";
import { exportCSVReport, openPrintableReport } from "./report-export.js";

const state = {
  survey: null,
  contoursGeoJSON: null,
  polygon: [],
  sectionLine: null,
  sectionPts: [],
  datum: {
    mode: "road",
    roadRL: 100.10,
    roadOffset: 0.30,
    followRoadProfile: true,
    targetRL: 100.00,
    slopeStartRL: 99.90,
    slopeEndRL: 100.40,
    crossSlopePct: -0.5,
    slopeP1: null,
    slopeP2: null
  },
  bulkingFactor: 1.20,
  truckCapacity: 16,
  lastResult: null,
  cadOverlay: null
};

const el = (id) => document.getElementById(id);
let viewport;
let viewer3D;

function formatNum(v, decimals = 1) {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  return v.toLocaleString(undefined, { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

function contoursToGeoJSON(levels, dem) {
  const toLL = (x, y) => {
    if (dem.utmZone) return utmToLatLon(x, y, dem.utmZone, false);
    const lat0 = 27.458, lon0 = 94.693;
    return [lon0 + x / (111319.9 * Math.cos((lat0 * Math.PI) / 180)), lat0 + y / 111132.92];
  };
  const features = [];
  for (const grp of levels) {
    const s = grp.segments;
    for (let i = 0; i < s.length; i += 4) {
      features.push({
        type: "Feature",
        properties: { ELEV: grp.level },
        geometry: { type: "LineString", coordinates: [toLL(s[i], s[i + 1]), toLL(s[i + 2], s[i + 3])] }
      });
    }
  }
  return { type: "FeatureCollection", features };
}

function updateContourSelector() {
  const dem = state.survey.dem;
  el("lblTargetRange").textContent = `${dem.minZ.toFixed(0)}–${dem.maxZ.toFixed(0)} m`;
  el("rngTargetRL").min = Math.floor(dem.minZ);
  el("rngTargetRL").max = Math.ceil(dem.maxZ + 2);

  const elevs = new Set();
  for (const ft of state.contoursGeoJSON?.features || []) {
    const v = Number(ft.properties?.ELEV);
    if (Number.isFinite(v)) elevs.add(Math.round(v * 100) / 100);
  }
  const sorted = Array.from(elevs).sort((a, b) => a - b);
  const sel = el("selContourSnap");
  sel.innerHTML = "";
  for (const lvl of sorted) {
    const opt = document.createElement("option");
    opt.value = lvl;
    opt.textContent = `${lvl.toFixed(1)} m`;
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
    { bulkingFactor: state.bulkingFactor, truckCapacity: state.truckCapacity }
  );
  state.lastResult = res;

  if (!res) {
    ["kpiFillVol", "kpiCutVol", "kpiNetVol", "kpiArea", "metPerimeter", "metAreaUnits",
      "metGroundMinMax", "metGroundMean", "metTargetMean", "metFillDepths",
      "metMaxCut", "metLooseFill", "metTruckTrips"].forEach((id) => (el(id).textContent = "—"));
    el("kpiAreaSub").textContent = "Mark an area on map";
    el("depthBandsBody").innerHTML = "";
  } else {
    el("kpiFillVol").textContent = `${formatNum(res.fillVolume, 1)} m³`;
    el("kpiCutVol").textContent = `${formatNum(res.cutVolume, 1)} m³`;
    el("kpiNetVol").textContent = `${res.netVolume >= 0 ? "+" : ""}${formatNum(res.netVolume, 1)} m³`;
    el("kpiArea").textContent = `${formatNum(res.planarArea, 0)} m²`;
    el("kpiAreaSub").textContent = `${(res.planarArea / 4046.856).toFixed(2)} acres`;

    el("metPerimeter").textContent = `${formatNum(res.perimeter, 1)} m`;
    el("metAreaUnits").textContent = `${(res.planarArea / 4046.856).toFixed(2)} ac / ${(res.planarArea / 10000).toFixed(2)} ha`;
    el("metGroundMinMax").textContent = `${res.minGroundZ.toFixed(2)} / ${res.maxGroundZ.toFixed(2)} m`;
    el("metGroundMean").textContent = `${res.meanGroundZ.toFixed(2)} m`;
    el("metTargetMean").textContent = `${res.meanTargetZ.toFixed(2)} m`;
    el("metFillDepths").textContent = `${res.meanFillDepth.toFixed(2)} / ${res.maxFillDepth.toFixed(2)} m`;
    el("metMaxCut").textContent = `${res.maxCutDepth.toFixed(2)} m`;

    el("metLooseFill").textContent = `${formatNum(res.looseFillVolume, 0)} m³`;
    el("metTruckTrips").textContent = `${res.truckTrips.toLocaleString()} trips`;

    el("depthBandsBody").innerHTML = res.bands
      .map((b) => `
        <tr>
          <td class="${b.isCut ? "accent-red" : ""}">${b.label}</td>
          <td class="num">${formatNum(b.area, 0)}</td>
          <td class="num">${formatNum(b.vol, 0)}</td>
        </tr>`)
      .join("");
  }

  if (state.sectionLine && state.sectionLine.length === 2) {
    state.sectionPts = sampleCrossSection(state.survey.dem, state.sectionLine[0], state.sectionLine[1], state.datum, roadRef);
    const len = Math.hypot(state.sectionLine[1].x - state.sectionLine[0].x, state.sectionLine[1].y - state.sectionLine[0].y);
    el("sectionMeta").textContent = `${len.toFixed(0)} m`;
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
  document.querySelectorAll("#toolGrid .pill-tool[data-tool]").forEach((b) => {
    b.classList.toggle("active", b.dataset.tool === toolName);
  });
  el("drawActionBanner").classList.toggle("hidden", toolName !== "polygon");
  el("drawBannerText").textContent = "Click vertices on map…";
}

function applyPresetZone(key) {
  const preset = state.survey?.presets?.[key];
  if (!preset) return;
  state.polygon = preset.polygon.map((p) => ({ ...p }));
  state.sectionLine = null;
  if (preset.mode === "road") {
    state.datum.mode = "road";
    state.datum.roadOffset = preset.roadOffset ?? 0.30;
    state.datum.followRoadProfile = preset.followRoadProfile ?? true;
  } else if (preset.mode === "contour") {
    state.datum.mode = "contour";
    state.datum.targetRL = preset.targetRL ?? 100.0;
  }
  viewport.setPolygon(state.polygon);
  viewport.setSectionLine(state.sectionLine);
  syncDatumUI();
  recalculateAll();
}

function loadSurveyIntoApp(survey) {
  state.survey = survey;
  const dem = survey.dem;
  state.contoursGeoJSON = survey.contoursGeoJSON || contoursToGeoJSON(extractContours(dem, 1.0), dem);

  const w = dem.bounds.maxX - dem.bounds.minX;
  const h = dem.bounds.maxY - dem.bounds.minY;
  el("siteMetaLabel").textContent = `${survey.name} • ${w.toFixed(0)}m × ${h.toFixed(0)}m • UTM 46N`;

  state.datum.slopeP1 = { x: dem.bounds.minX + w * 0.5, y: dem.bounds.minY + h * 0.2 };
  state.datum.slopeP2 = { x: dem.bounds.minX + w * 0.7, y: dem.bounds.minY + h * 0.8 };
  state.datum.roadRL = 100.10;
  state.datum.targetRL = Math.round(((dem.minZ + dem.maxZ) * 0.5) * 10) / 10;

  viewport.setSurvey(survey, state.contoursGeoJSON);
  updateContourSelector();

  if (survey.presets?.plotA) {
    el("presetZoneSelect").value = "plotA";
    applyPresetZone("plotA");
  } else {
    state.polygon = [
      { x: dem.bounds.minX + w * 0.25, y: dem.bounds.minY + h * 0.25 },
      { x: dem.bounds.minX + w * 0.75, y: dem.bounds.minY + h * 0.25 },
      { x: dem.bounds.minX + w * 0.75, y: dem.bounds.minY + h * 0.75 },
      { x: dem.bounds.minX + w * 0.25, y: dem.bounds.minY + h * 0.75 }
    ];
    state.sectionLine = null;
    viewport.setPolygon(state.polygon);
    viewport.setSectionLine(state.sectionLine);
    syncDatumUI();
    recalculateAll();
  }
}

function bindUI() {
  document.querySelectorAll("#toolGrid .pill-tool[data-tool]").forEach((btn) => {
    btn.addEventListener("click", () => setActiveTool(btn.dataset.tool));
  });

  el("btnClearPolygon").addEventListener("click", () => {
    state.polygon = [];
    state.sectionLine = null;
    viewport.setPolygon([]);
    viewport.setSectionLine(null);
    el("sectionDrawer").classList.add("collapsed");
    el("btnToggleSection").textContent = "Expand";
    el("sectionMeta").textContent = "";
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

  el("presetZoneSelect").addEventListener("change", (e) => {
    if (e.target.value) applyPresetZone(e.target.value);
  });

  // Compact layer chips
  el("chkSatellite").addEventListener("change", (e) => {
    viewport.layers.satellite = e.target.checked;
    viewport.updateLayerVisibility();
  });
  el("chkOrtho").addEventListener("change", (e) => {
    viewport.layers.ortho = e.target.checked;
    viewport.updateLayerVisibility();
  });
  el("rngOrthoOpacity").addEventListener("input", (e) => {
    viewport.layers.orthoOpacity = Number(e.target.value) / 100;
    viewport.updateLayerVisibility();
  });
  el("chkContours").addEventListener("change", (e) => {
    viewport.layers.contours = e.target.checked;
    viewport.updateLayerVisibility();
  });
  el("chkRoad").addEventListener("change", (e) => {
    viewport.layers.road = e.target.checked;
    viewport.updateLayerVisibility();
  });
  el("chkHeatmap").addEventListener("change", (e) => {
    viewport.layers.heatmap = e.target.checked;
    viewport.rebuildHeatmap();
    viewport.updateLayerVisibility();
  });
  el("chkDem").addEventListener("change", (e) => {
    viewport.layers.dem = e.target.checked;
    viewport.updateLayerVisibility();
  });
  el("btnFitSite").addEventListener("click", () => viewport.fitToSite());

  // Datum tabs
  document.querySelectorAll("#datumTabs .mode-tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      state.datum.mode = tab.dataset.mode;
      syncDatumUI();
      recalculateAll();
    });
  });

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

  el("inpBulking").addEventListener("input", (e) => {
    state.bulkingFactor = Math.max(1, Number(e.target.value) || 1.2);
    recalculateAll();
  });
  el("inpTruckCap").addEventListener("input", (e) => {
    state.truckCapacity = Math.max(1, Number(e.target.value) || 16);
    recalculateAll();
  });

  // Cross-section toggle
  el("btnToggleSection").addEventListener("click", () => {
    const drawer = el("sectionDrawer");
    drawer.classList.toggle("collapsed");
    el("btnToggleSection").textContent = drawer.classList.contains("collapsed") ? "Expand" : "Collapse";
    setTimeout(() => {
      viewport.map.resize();
      renderCrossSection(el("sectionCanvas"), state.sectionPts);
    }, 120);
  });

  // Upload Modal (KML + AutoCAD DXF + GeoTIFF)
  el("btnOpenUpload").addEventListener("click", () => {
    el("uploadError").classList.add("hidden");
    el("uploadModal").classList.remove("hidden");
  });
  el("btnCloseUpload").addEventListener("click", () => el("uploadModal").classList.add("hidden"));

  el("quickKmlFile").addEventListener("change", async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      const kml = parseKML(await f.text(), state.survey.dem);
      viewport.setKmlOverlay(kml);
      const list = el("kmlZonesList");
      list.innerHTML = (kml.polygons || []).map((p, i) => `
        <div class="kml-item">
          <span>${p.name}</span>
          <button class="btn btn-small btn-primary" data-kml="${i}">Use Area</button>
        </div>`).join("");
      list.querySelectorAll("button[data-kml]").forEach((b) => {
        b.addEventListener("click", () => {
          const poly = kml.polygons[Number(b.dataset.kml)];
          state.polygon = poly.pts.map((pt) => ({ x: pt.x, y: pt.y }));
          viewport.setPolygon(state.polygon);
          recalculateAll();
          el("uploadModal").classList.add("hidden");
        });
      });
      if (kml.polygons?.length) {
        state.polygon = kml.polygons[0].pts.map((pt) => ({ x: pt.x, y: pt.y }));
        viewport.setPolygon(state.polygon);
        recalculateAll();
      }
    } catch (err) {
      el("uploadError").textContent = err.message;
      el("uploadError").classList.remove("hidden");
    }
    e.target.value = "";
  });

  el("quickCadFile").addEventListener("change", async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      const dxf = parseDXF(await f.text());
      const b = state.survey.dem.bounds;
      const cb = dxf.bounds;
      const overlaps = cb.maxX >= b.minX && cb.minX <= b.maxX && cb.maxY >= b.minY && cb.minY <= b.maxY;
      const placement = {
        scale: 1,
        rotationDeg: 0,
        offsetX: overlaps ? 0 : (b.minX + b.maxX) * 0.5 - cb.cx,
        offsetY: overlaps ? 0 : (b.minY + b.maxY) * 0.5 - cb.cy
      };
      state.cadOverlay = { dxfData: dxf, bounds: cb, placement };
      el("cadControlsBox").classList.remove("hidden");
      el("inpCadOffX").value = placement.offsetX.toFixed(1);
      el("inpCadOffY").value = placement.offsetY.toFixed(1);
      const polys = dxf.closedPolygons || [];
      el("btnCadToFillArea").classList.toggle("hidden", polys.length === 0);
      el("selCadPolygon").classList.toggle("hidden", polys.length === 0);
      el("selCadPolygon").innerHTML = polys.map((p, i) => `<option value="${i}">${p.layer} (${p.pts.length} pts)</option>`).join("");
      viewport.setCadOverlay(state.cadOverlay);
    } catch (err) {
      el("uploadError").textContent = err.message;
      el("uploadError").classList.remove("hidden");
    }
    e.target.value = "";
  });

  const syncCad = () => {
    if (!state.cadOverlay) return;
    state.cadOverlay.placement.scale = Number(el("selCadScale").value) || 1;
    state.cadOverlay.placement.rotationDeg = Number(el("inpCadRot").value) || 0;
    state.cadOverlay.placement.offsetX = Number(el("inpCadOffX").value) || 0;
    state.cadOverlay.placement.offsetY = Number(el("inpCadOffY").value) || 0;
    viewport.setCadOverlay(state.cadOverlay);
  };
  ["selCadScale", "inpCadRot", "inpCadOffX", "inpCadOffY"].forEach((id) => el(id).addEventListener("input", syncCad));

  el("btnCenterCad").addEventListener("click", () => {
    if (!state.cadOverlay) return;
    const b = state.survey.dem.bounds;
    state.cadOverlay.placement.offsetX = (b.minX + b.maxX) * 0.5 - state.cadOverlay.bounds.cx;
    state.cadOverlay.placement.offsetY = (b.minY + b.maxY) * 0.5 - state.cadOverlay.bounds.cy;
    el("inpCadOffX").value = state.cadOverlay.placement.offsetX.toFixed(1);
    el("inpCadOffY").value = state.cadOverlay.placement.offsetY.toFixed(1);
    viewport.setCadOverlay(state.cadOverlay);
  });

  el("btnCadToFillArea").addEventListener("click", () => {
    if (!state.cadOverlay?.dxfData?.closedPolygons?.length) return;
    const idx = Number(el("selCadPolygon").value) || 0;
    const poly = state.cadOverlay.dxfData.closedPolygons[idx];
    state.polygon = poly.pts.map((p) => transformCadPoint(p, state.cadOverlay.bounds, state.cadOverlay.placement));
    viewport.setPolygon(state.polygon);
    recalculateAll();
    el("uploadModal").classList.add("hidden");
  });

  el("btnResetBogibeel").addEventListener("click", async () => {
    loadSurveyIntoApp(await loadBogibeelSurvey());
    el("uploadModal").classList.add("hidden");
  });

  el("btnApplySurvey").addEventListener("click", async () => {
    const errBox = el("uploadError");
    errBox.classList.add("hidden");
    const demFile = el("fileDem").files?.[0];
    if (!demFile) {
      errBox.textContent = "Please choose a DEM GeoTIFF (.tif) file.";
      errBox.classList.remove("hidden");
      return;
    }
    try {
      const dem = await loadDemGeoTIFF(demFile);
      const orthoFile = el("fileOrtho").files?.[0];
      const ortho = orthoFile ? await loadOrthoFile(orthoFile, dem.bounds) : null;
      const contoursFile = el("fileContours").files?.[0];
      let contoursGeoJSON = null;
      if (contoursFile) contoursGeoJSON = JSON.parse(await contoursFile.text());
      const roadFile = el("fileRoad").files?.[0];
      const roadLine = roadFile ? await loadRoadGeoJSON(roadFile, dem) : [];
      loadSurveyIntoApp({
        name: demFile.name.replace(/\.(tif|tiff)$/i, ""),
        utmZone: dem.utmZone,
        dem,
        ortho,
        roadLine,
        contoursGeoJSON,
        presets: null
      });
      el("uploadModal").classList.add("hidden");
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.remove("hidden");
    }
  });

  // 3D Modal
  el("btnToggle3D").addEventListener("click", () => {
    el("modal3D").classList.remove("hidden");
    recalculateAll();
  });
  el("btnClose3D").addEventListener("click", () => el("modal3D").classList.add("hidden"));
  el("chk3DFillPlane").addEventListener("change", (e) => { viewer3D.showFillPlane = e.target.checked; viewer3D.render(); });
  el("rng3DExag").addEventListener("input", (e) => {
    viewer3D.exag = Number(e.target.value);
    el("val3DExag").textContent = `${viewer3D.exag.toFixed(1)}×`;
    viewer3D.render();
  });

  // Reports
  el("btnExportReport").addEventListener("click", () => openPrintableReport({ ...state, result: state.lastResult }, viewport.getSnapshotCanvas()));
  el("btnExportCSV").addEventListener("click", () => exportCSVReport({ ...state, result: state.lastResult }));
}

async function init() {
  viewport = new MapViewport("map", {
    onHover: (wp) => {
      const gz = sampleDEM(state.survey.dem, wp.x, wp.y);
      if (gz === null) {
        el("teleGroundRL").textContent = "—";
        el("teleTargetRL").textContent = "—";
        el("teleCutFill").textContent = "—";
        return;
      }
      const roadRef = state.survey.roadSegments || state.survey.roadLine;
      const tz = evaluateTargetRL(wp.x, wp.y, state.datum, roadRef);
      const diff = tz - gz;
      el("teleGroundRL").textContent = `${gz.toFixed(2)} m`;
      el("teleTargetRL").textContent = `${tz.toFixed(2)} m`;
      el("teleCutFill").textContent = diff >= 0 ? `Fill +${diff.toFixed(2)}m` : `Cut -${Math.abs(diff).toFixed(2)}m`;
      el("teleCutFill").className = `tele-val ${diff >= 0 ? "accent-cyan" : "accent-red"}`;
    },
    onPolygonChanged: (poly) => {
      state.polygon = poly.map((p) => ({ ...p }));
      recalculateAll();
    },
    onDraftPolygonChange: (count) => {
      el("drawBannerText").textContent = count < 3
        ? `${count} point(s) — click at least ${3 - count} more`
        : `${count} vertices — double-click or press Finish`;
    },
    onPickRoad: (wp) => {
      const z = sampleDEM(state.survey.dem, wp.x, wp.y);
      if (z === null) return;
      state.datum.mode = "road";
      state.datum.followRoadProfile = false;
      state.datum.roadRL = Math.round(z * 100) / 100;
      setActiveTool("inspect");
      syncDatumUI();
      recalculateAll();
    },
    onPickContour: (wp) => {
      const z = sampleDEM(state.survey.dem, wp.x, wp.y);
      if (z === null) return;
      state.datum.mode = "contour";
      state.datum.targetRL = Math.round(z * 20) / 20;
      setActiveTool("inspect");
      syncDatumUI();
      recalculateAll();
    },
    onSectionComplete: (line) => {
      state.sectionLine = line;
      setActiveTool("inspect");
      el("sectionDrawer").classList.remove("collapsed");
      el("btnToggleSection").textContent = "Collapse";
      setTimeout(() => { viewport.map.resize(); recalculateAll(); }, 100);
    }
  });

  viewer3D = new Terrain3DViewer(el("canvas3D"));
  bindUI();

  try {
    loadSurveyIntoApp(await loadBogibeelSurvey());
  } catch (err) {
    console.warn("Falling back to demo survey:", err);
    loadSurveyIntoApp(createDemoSurvey());
  }
}

window.addEventListener("DOMContentLoaded", () => { init(); });
