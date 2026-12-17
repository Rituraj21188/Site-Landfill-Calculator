import { evaluateTargetRL, pointInPolygon, sampleDEM } from "./volume-engine.js";
import { latLonToUTM, utmToLatLon, transformCadPoint } from "./cad-kml-loader.js";

/**
 * MapLibre GL JS Hybrid Satellite Viewport
 * Georeferences transparent Drone Orthomosaic, DEM Hillshade, QGIS Contours,
 * Road Alignment, Cut/Fill Heatmap, KML/CAD Overlays, and Polygon Editing
 * onto Esri World Imagery + Hybrid Roads & Labels.
 */
export class MapViewport {
  constructor(container, callbacks) {
    this.container = container;
    this.cb = callbacks;

    this.survey = null;
    this.contoursGeoJSON = null;
    this.layers = {
      satellite: true,
      ortho: true,
      orthoOpacity: 1.0,
      dem: false,
      demOpacity: 0.65,
      contours: true,
      contourLabels: true,
      road: true,
      heatmap: true,
      heatmapOpacity: 0.58,
      cad: true,
      kml: true
    };

    this.tool = "inspect";
    this.polygon = [];
    this.draftPolygon = [];
    this.sectionLine = null;
    this.draftSectionStart = null;
    this.datum = null;
    this.cadOverlay = null;
    this.kmlOverlay = null;

    this.vertexMarkers = [];
    this.sectionMarkers = [];
    this.isReady = false;
    this._pendingInit = false;

    this._initMap();
  }

  _initMap() {
    if (!window.maplibregl) {
      throw new Error("MapLibre GL JS failed to load.");
    }

    this.map = new window.maplibregl.Map({
      container: this.container,
      preserveDrawingBuffer: true, // Needed for PDF Report snapshot
      maxZoom: 21,
      style: {
        version: 8,
        glyphs: "https://demotiles.maplibre.org/font/{fontstack}/{range}.pbf",
        sources: {
          "esri-satellite": {
            type: "raster",
            tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"],
            tileSize: 256,
            maxzoom: 19,
            attribution: "Tiles © Esri"
          },
          "esri-roads": {
            type: "raster",
            tiles: ["https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}"],
            tileSize: 256,
            maxzoom: 19
          },
          "esri-labels": {
            type: "raster",
            tiles: ["https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}"],
            tileSize: 256,
            maxzoom: 19
          }
        },
        layers: [
          { id: "bg-dark", type: "background", paint: { "background-color": "#0b111a" } },
          { id: "sat-base", type: "raster", source: "esri-satellite" },
          { id: "sat-roads", type: "raster", source: "esri-roads", paint: { "raster-opacity": 0.78 } },
          { id: "sat-labels", type: "raster", source: "esri-labels", paint: { "raster-opacity": 0.9 } }
        ]
      },
      center: [94.6938, 27.4582],
      zoom: 15.5
    });

    this.map.addControl(new window.maplibregl.NavigationControl({ showCompass: true }), "top-right");
    this.map.addControl(new window.maplibregl.ScaleControl({ maxWidth: 110, unit: "metric" }), "bottom-right");

    this.map.on("load", () => {
      this.isReady = true;
      this._ensureLayers();
      if (this._pendingInit) {
        this._pendingInit = false;
        this._syncSurveyToMap();
      }
    });

    this._bindEvents();
  }

  toLngLat(pt) {
    const dem = this.survey?.dem;
    if (!dem) return [94.6938, 27.4582];
    if (dem.utmZone) {
      return utmToLatLon(pt.x, pt.y, dem.utmZone, false);
    }
    // Local fallback (Synthetic Demo): anchor around (94.693, 27.458)
    const lat0 = 27.458;
    const lon0 = 94.693;
    return [
      lon0 + pt.x / (111319.9 * Math.cos((lat0 * Math.PI) / 180)),
      lat0 + pt.y / 111132.92
    ];
  }

  toWorld(lngLat) {
    const dem = this.survey?.dem;
    if (!dem) return { x: 0, y: 0 };
    if (dem.utmZone) {
      const u = latLonToUTM(lngLat.lat, lngLat.lng, dem.utmZone);
      return { x: u.easting, y: u.northing };
    }
    const lat0 = 27.458;
    const lon0 = 94.693;
    return {
      x: (lngLat.lng - lon0) * (111319.9 * Math.cos((lat0 * Math.PI) / 180)),
      y: (lngLat.lat - lat0) * 111132.92
    };
  }

  _boundsToCorners(b) {
    return [
      this.toLngLat({ x: b.minX, y: b.maxY }),
      this.toLngLat({ x: b.maxX, y: b.maxY }),
      this.toLngLat({ x: b.maxX, y: b.minY }),
      this.toLngLat({ x: b.minX, y: b.minY })
    ];
  }

  _emptyFC() {
    return { type: "FeatureCollection", features: [] };
  }

  _ensureLayers() {
    const m = this.map;
    if (m.getSource("ortho-img")) return;

    const dummyPng = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
    const dummyCoords = [[94.688, 27.463], [94.699, 27.463], [94.699, 27.453], [94.688, 27.453]];

    m.addSource("ortho-img", { type: "image", url: dummyPng, coordinates: dummyCoords });
    m.addLayer({ id: "ortho-layer", type: "raster", source: "ortho-img", paint: { "raster-opacity": this.layers.orthoOpacity, "raster-fade-duration": 0 } });

    m.addSource("ortho-tiles", {
      type: "raster",
      tiles: ["./data/ortho_tiles/{z}/{x}/{y}.webp"],
      tileSize: 256,
      minzoom: 15,
      maxzoom: 20,
      bounds: [94.688102, 27.453198, 94.699585, 27.463246]
    });
    m.addLayer({
      id: "ortho-tiles-layer",
      type: "raster",
      source: "ortho-tiles",
      layout: { visibility: "none" },
      paint: { "raster-opacity": this.layers.orthoOpacity, "raster-fade-duration": 0 }
    });

    m.addSource("dem-img", { type: "image", url: dummyPng, coordinates: dummyCoords });
    m.addLayer({ id: "dem-layer", type: "raster", source: "dem-img", layout: { visibility: this.layers.dem ? "visible" : "none" }, paint: { "raster-opacity": this.layers.demOpacity, "raster-fade-duration": 0 } });

    m.addSource("heatmap-img", { type: "image", url: dummyPng, coordinates: dummyCoords });
    m.addLayer({ id: "heatmap-layer", type: "raster", source: "heatmap-img", paint: { "raster-opacity": this.layers.heatmapOpacity, "raster-fade-duration": 0 } });

    m.addSource("contours-src", { type: "geojson", data: this._emptyFC() });
    m.addLayer({
      id: "contours-minor",
      type: "line",
      source: "contours-src",
      filter: ["!=", ["%", ["round", ["get", "ELEV"]], 5], 0],
      paint: { "line-color": "#fbbf24", "line-width": 0.9, "line-opacity": 0.45 }
    });
    m.addLayer({
      id: "contours-major",
      type: "line",
      source: "contours-src",
      filter: ["==", ["%", ["round", ["get", "ELEV"]], 5], 0],
      paint: { "line-color": "#fde047", "line-width": 1.65, "line-opacity": 0.85 }
    });
    m.addLayer({
      id: "contours-labels",
      type: "symbol",
      source: "contours-src",
      minzoom: 15.2,
      layout: {
        "symbol-placement": "line",
        "symbol-spacing": 240,
        "text-field": ["concat", ["to-string", ["get", "ELEV"]], "m"],
        "text-size": 10.5,
        "text-font": ["Open Sans Semibold"]
      },
      paint: {
        "text-color": "#fef08a",
        "text-halo-color": "rgba(11, 17, 26, 0.9)",
        "text-halo-width": 1.6
      }
    });

    m.addSource("road-src", { type: "geojson", data: this._emptyFC() });
    m.addLayer({
      id: "road-line",
      type: "line",
      source: "road-src",
      paint: { "line-color": "#f97316", "line-width": 3, "line-dasharray": [3, 2] }
    });

    m.addSource("road-pts-src", { type: "geojson", data: this._emptyFC() });
    m.addLayer({
      id: "road-pts-circle",
      type: "circle",
      source: "road-pts-src",
      paint: { "circle-radius": 4, "circle-color": "#fb923c", "circle-stroke-width": 1.5, "circle-stroke-color": "#0b111a" }
    });
    m.addLayer({
      id: "road-pts-label",
      type: "symbol",
      source: "road-pts-src",
      layout: {
        "text-field": ["get", "label"],
        "text-size": 10.5,
        "text-offset": [1.1, 0],
        "text-anchor": "left",
        "text-font": ["Open Sans Semibold"]
      },
      paint: {
        "text-color": "#fed7aa",
        "text-halo-color": "rgba(11, 17, 26, 0.92)",
        "text-halo-width": 1.8
      }
    });

    m.addSource("kml-src", { type: "geojson", data: this._emptyFC() });
    m.addLayer({ id: "kml-fill", type: "fill", source: "kml-src", paint: { "fill-color": "#c084fc", "fill-opacity": 0.14 } });
    m.addLayer({ id: "kml-line", type: "line", source: "kml-src", paint: { "line-color": "#c084fc", "line-width": 2.2, "line-dasharray": [4, 2] } });

    m.addSource("cad-src", { type: "geojson", data: this._emptyFC() });
    m.addLayer({ id: "cad-line", type: "line", source: "cad-src", paint: { "line-color": ["coalesce", ["get", "color"], "#22d3ee"], "line-width": 1.6 } });

    m.addSource("poly-src", { type: "geojson", data: this._emptyFC() });
    m.addLayer({ id: "poly-fill", type: "fill", source: "poly-src", paint: { "fill-color": "#38bdf8", "fill-opacity": 0.08 } });
    m.addLayer({ id: "poly-outline", type: "line", source: "poly-src", paint: { "line-color": "#38bdf8", "line-width": 2.5 } });

    m.addSource("draft-src", { type: "geojson", data: this._emptyFC() });
    m.addLayer({ id: "draft-line", type: "line", source: "draft-src", paint: { "line-color": "#fde047", "line-width": 2.2, "line-dasharray": [3, 2] } });

    m.addSource("section-src", { type: "geojson", data: this._emptyFC() });
    m.addLayer({ id: "section-line", type: "line", source: "section-src", paint: { "line-color": "#ec4899", "line-width": 2.6 } });
  }

  _bindEvents() {
    this.map.on("mousemove", (e) => {
      const wp = this.toWorld(e.lngLat);
      this.cb.onHover?.(wp, e.lngLat);

      if (this.tool === "polygon" && this.draftPolygon.length > 0) {
        this._updateDraftLine(wp);
      } else if (this.tool === "section" && this.draftSectionStart) {
        this._updateSectionGeoJSON([this.draftSectionStart, wp]);
      }
    });

    this.map.on("click", (e) => {
      const wp = this.toWorld(e.lngLat);

      if (this.tool === "polygon") {
        this.draftPolygon.push(wp);
        this.cb.onDraftPolygonChange?.(this.draftPolygon.length);
        this._updateDraftLine(wp);
        return;
      }

      if (this.tool === "pickRoad") {
        this.cb.onPickRoad?.(wp);
        return;
      }

      if (this.tool === "pickContour") {
        this.cb.onPickContour?.(wp);
        return;
      }

      if (this.tool === "section") {
        if (!this.draftSectionStart) {
          this.draftSectionStart = wp;
        } else {
          this.sectionLine = [this.draftSectionStart, wp];
          this.draftSectionStart = null;
          this._updateSectionGeoJSON(this.sectionLine);
          this.cb.onSectionComplete?.(this.sectionLine);
        }
      }
    });

    this.map.on("dblclick", (e) => {
      if (this.tool === "polygon" && this.draftPolygon.length >= 3) {
        e.preventDefault();
        // Remove the extra click added by the second click of dblclick
        if (this.draftPolygon.length > 3) this.draftPolygon.pop();
        this.finishDraftPolygon();
      }
    });
  }

  setSurvey(survey, contoursGeoJSON) {
    this.survey = survey;
    this.contoursGeoJSON = contoursGeoJSON;
    if (!this.isReady) {
      this._pendingInit = true;
      return;
    }
    this._syncSurveyToMap();
  }

  _syncSurveyToMap() {
    if (!this.survey || !this.isReady) return;
    const m = this.map;

    // 1. Ortho (high-res XYZ WebP tiles if present, otherwise single image source)
    const ortho = this.survey.ortho;
    if (ortho && ortho.tilesUrl) {
      m.setLayoutProperty("ortho-layer", "visibility", "none");
      m.setLayoutProperty("ortho-tiles-layer", "visibility", this.layers.ortho ? "visible" : "none");
    } else if (ortho && (ortho.url || ortho.image)) {
      m.setLayoutProperty("ortho-tiles-layer", "visibility", "none");
      const url = ortho.url || (ortho.image.toDataURL ? ortho.image.toDataURL("image/webp", 0.9) : ortho.image.src);
      const coords = ortho.wgs84Corners || this._boundsToCorners(ortho.bounds);
      m.getSource("ortho-img").updateImage({ url, coordinates: coords });
      m.setLayoutProperty("ortho-layer", "visibility", this.layers.ortho ? "visible" : "none");
    } else {
      m.setLayoutProperty("ortho-tiles-layer", "visibility", "none");
      m.setLayoutProperty("ortho-layer", "visibility", "none");
    }

    // 2. DEM raster overlay
    this._buildDemDataUrl();

    // 3. Contours
    this.setContoursGeoJSON(this.contoursGeoJSON);

    // 4. Road
    this._syncRoad();

    // 5. Fit map bounds cleanly to survey
    this.fitToSite();
  }

  _buildDemDataUrl() {
    if (!this.survey?.dem || !this.isReady) return;
    const dem = this.survey.dem;
    const { width, height, data, minZ, maxZ, noData, cellSizeX, cellSizeY } = dem;
    const c = document.createElement("canvas");
    c.width = width;
    c.height = height;
    const g = c.getContext("2d");
    const img = g.createImageData(width, height);
    const px = img.data;
    const span = Math.max(0.1, maxZ - minZ);
    const valid = (v) => Number.isFinite(v) && (noData === null || v !== noData);

    for (let r = 0; r < height; r++) {
      for (let col = 0; col < width; col++) {
        const idx = r * width + col;
        const z = data[idx];
        const p = idx * 4;
        if (!valid(z)) { px[p + 3] = 0; continue; }
        const zR = col + 1 < width && valid(data[idx + 1]) ? data[idx + 1] : z;
        const zD = r + 1 < height && valid(data[idx + width]) ? data[idx + width] : z;
        const dzdx = (zR - z) / cellSizeX;
        const dzdy = (z - zD) / cellSizeY;
        const hill = 0.78 + Math.max(-0.3, Math.min(0.3, (-dzdx * 0.5 + dzdy * 0.5) * 0.65));
        const t = Math.max(0, Math.min(1, (z - minZ) / span));
        const R = Math.min(255, (30 + t * 210) * hill);
        const G = Math.min(255, (85 + (1 - Math.abs(t - 0.5)) * 145) * hill);
        const B = Math.min(255, (215 - t * 170) * hill);
        px[p] = R; px[p + 1] = G; px[p + 2] = B; px[p + 3] = 225;
      }
    }
    g.putImageData(img, 0, 0);
    const coords = this._boundsToCorners(dem.bounds);
    this.map.getSource("dem-img").updateImage({ url: c.toDataURL("image/png"), coordinates: coords });
  }

  setContoursGeoJSON(gj) {
    this.contoursGeoJSON = gj;
    if (!this.isReady) return;
    this.map.getSource("contours-src").setData(gj || this._emptyFC());
  }

  _syncRoad() {
    if (!this.isReady || !this.survey) return;
    const segments = this.survey.roadSegments?.length
      ? this.survey.roadSegments
      : this.survey.roadLine?.length >= 2
      ? [this.survey.roadLine]
      : [];

    const lineFeatures = segments.map((seg) => ({
      type: "Feature",
      geometry: { type: "LineString", coordinates: seg.map((p) => this.toLngLat(p)) }
    }));
    this.map.getSource("road-src").setData({ type: "FeatureCollection", features: lineFeatures });

    const ptFeatures = [];
    for (const seg of segments) {
      const step = Math.max(1, Math.floor(seg.length / 6));
      for (let i = 0; i < seg.length; i += step) {
        const p = seg[i];
        ptFeatures.push({
          type: "Feature",
          properties: { label: `RD ${p.rl.toFixed(2)}m` },
          geometry: { type: "Point", coordinates: this.toLngLat(p) }
        });
      }
    }
    this.map.getSource("road-pts-src").setData({ type: "FeatureCollection", features: ptFeatures });
  }

  fitToSite() {
    if (!this.survey || !this.isReady) return;
    const b = this.survey.dem.bounds;
    const sw = this.toLngLat({ x: b.minX, y: b.minY });
    const ne = this.toLngLat({ x: b.maxX, y: b.maxY });
    this.map.fitBounds([sw, ne], { padding: 36, duration: 400 });
  }

  setTool(tool) {
    this.tool = tool;
    this.draftPolygon = [];
    this.draftSectionStart = null;
    if (this.isReady) this.map.getSource("draft-src").setData(this._emptyFC());
    this.map.getCanvas().style.cursor = tool === "inspect" ? "" : "crosshair";
    if (tool === "polygon") this.map.doubleClickZoom.disable();
    else this.map.doubleClickZoom.enable();
  }

  finishDraftPolygon() {
    if (this.draftPolygon.length >= 3) {
      this.setPolygon(this.draftPolygon);
      this.draftPolygon = [];
      this.map.getSource("draft-src").setData(this._emptyFC());
      this.cb.onPolygonChanged?.(this.polygon);
      this.cb.onDraftPolygonChange?.(0);
    }
  }

  undoDraftVertex() {
    if (this.draftPolygon.length > 0) {
      this.draftPolygon.pop();
      this._updateDraftLine();
      this.cb.onDraftPolygonChange?.(this.draftPolygon.length);
    }
  }

  cancelDraft() {
    this.draftPolygon = [];
    if (this.isReady) this.map.getSource("draft-src").setData(this._emptyFC());
    this.cb.onDraftPolygonChange?.(0);
  }

  _updateDraftLine(hoverPt = null) {
    if (!this.isReady) return;
    const pts = [...this.draftPolygon];
    if (hoverPt) pts.push(hoverPt);
    if (pts.length < 2) {
      this.map.getSource("draft-src").setData(this._emptyFC());
      return;
    }
    this.map.getSource("draft-src").setData({
      type: "FeatureCollection",
      features: [{
        type: "Feature",
        geometry: { type: "LineString", coordinates: pts.map((p) => this.toLngLat(p)) }
      }]
    });
  }

  setPolygon(poly) {
    this.polygon = poly ? poly.map((p) => ({ ...p })) : [];
    this._syncPolygonLayer();
    this.rebuildHeatmap();
  }

  _syncPolygonLayer() {
    if (!this.isReady) return;
    for (const mk of this.vertexMarkers) mk.remove();
    this.vertexMarkers = [];

    if (!this.polygon || this.polygon.length < 3) {
      this.map.getSource("poly-src").setData(this._emptyFC());
      return;
    }

    const coords = this.polygon.map((p) => this.toLngLat(p));
    coords.push(coords[0]);
    this.map.getSource("poly-src").setData({
      type: "FeatureCollection",
      features: [{ type: "Feature", geometry: { type: "Polygon", coordinates: [coords] } }]
    });

    // Add draggable vertex handles only when polygon has <= 20 vertices so 49-pt boundary stays crisp
    if (this.polygon.length <= 20) {
      this.polygon.forEach((p, idx) => {
        const el = document.createElement("div");
        el.className = "map-vertex-handle";
        const mk = new window.maplibregl.Marker({ element: el, draggable: true })
          .setLngLat(this.toLngLat(p))
          .addTo(this.map);
        mk.on("drag", () => {
          this.polygon[idx] = this.toWorld(mk.getLngLat());
          this._syncPolygonGeometryOnly();
          this.rebuildHeatmap();
          this.cb.onPolygonChanged?.(this.polygon);
        });
        this.vertexMarkers.push(mk);
      });
    }
  }

  _syncPolygonGeometryOnly() {
    if (!this.isReady || this.polygon.length < 3) return;
    const coords = this.polygon.map((p) => this.toLngLat(p));
    coords.push(coords[0]);
    this.map.getSource("poly-src").setData({
      type: "FeatureCollection",
      features: [{ type: "Feature", geometry: { type: "Polygon", coordinates: [coords] } }]
    });
  }

  setSectionLine(line) {
    this.sectionLine = line ? line.map((p) => ({ ...p })) : null;
    this._updateSectionGeoJSON(this.sectionLine);
  }

  _updateSectionGeoJSON(line) {
    if (!this.isReady) return;
    for (const mk of this.sectionMarkers) mk.remove();
    this.sectionMarkers = [];
    if (!line || line.length < 2) {
      this.map.getSource("section-src").setData(this._emptyFC());
      return;
    }
    this.map.getSource("section-src").setData({
      type: "FeatureCollection",
      features: [{
        type: "Feature",
        geometry: { type: "LineString", coordinates: line.map((p) => this.toLngLat(p)) }
      }]
    });
    ["A", "B"].forEach((lbl, i) => {
      const el = document.createElement("div");
      el.className = "section-pin";
      el.textContent = lbl;
      this.sectionMarkers.push(new window.maplibregl.Marker({ element: el }).setLngLat(this.toLngLat(line[i])).addTo(this.map));
    });
  }

  setDatum(datum) {
    this.datum = datum;
    this.rebuildHeatmap();
  }

  rebuildHeatmap() {
    if (!this.isReady) return;
    if (!this.survey || !this.datum || !this.polygon || this.polygon.length < 3) {
      this.map.setLayoutProperty("heatmap-layer", "visibility", "none");
      return;
    }
    this.map.setLayoutProperty("heatmap-layer", "visibility", this.layers.heatmap ? "visible" : "none");
    if (!this.layers.heatmap) return;

    const dem = this.survey.dem;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of this.polygon) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    minX = Math.max(dem.bounds.minX, minX);
    maxX = Math.min(dem.bounds.maxX, maxX);
    minY = Math.max(dem.bounds.minY, minY);
    maxY = Math.min(dem.bounds.maxY, maxY);
    if (maxX <= minX || maxY <= minY) return;

    const w = 180;
    const h = 180;
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const g = c.getContext("2d");
    const img = g.createImageData(w, h);
    const px = img.data;
    const roadRef = this.survey.roadSegments || this.survey.roadLine;

    for (let r = 0; r < h; r++) {
      const y = maxY - ((r + 0.5) / h) * (maxY - minY);
      for (let col = 0; col < w; col++) {
        const x = minX + ((col + 0.5) / w) * (maxX - minX);
        const p = (r * w + col) * 4;
        if (!pointInPolygon(x, y, this.polygon)) { px[p + 3] = 0; continue; }
        const gz = sampleDEM(dem, x, y);
        if (gz === null) { px[p + 3] = 0; continue; }
        const tz = evaluateTargetRL(x, y, this.datum, roadRef);
        const diff = tz - gz;
        let R, G, B;
        if (Math.abs(diff) <= 0.05) { R = 34; G = 197; B = 94; }
        else if (diff > 0) {
          const t = Math.min(1, diff / 3.5);
          R = 56 * (1 - t) + 29 * t; G = 189 * (1 - t) + 78 * t; B = 248 * (1 - t) + 216 * t;
        } else {
          const t = Math.min(1, (-diff) / 1.5);
          R = 249 * (1 - t) + 239 * t; G = 115 * (1 - t) + 68 * t; B = 22 * (1 - t) + 68 * t;
        }
        px[p] = R; px[p + 1] = G; px[p + 2] = B; px[p + 3] = 215;
      }
    }
    g.putImageData(img, 0, 0);
    this.map.getSource("heatmap-img").updateImage({
      url: c.toDataURL("image/png"),
      coordinates: this._boundsToCorners({ minX, maxX, minY, maxY })
    });
  }

  setKmlOverlay(kmlOverlay) {
    this.kmlOverlay = kmlOverlay;
    if (!this.isReady) return;
    if (!kmlOverlay) {
      this.map.getSource("kml-src").setData(this._emptyFC());
      return;
    }
    const feats = [];
    for (const poly of kmlOverlay.polygons || []) {
      const ring = poly.pts.map((p) => this.toLngLat(p));
      ring.push(ring[0]);
      feats.push({ type: "Feature", properties: { name: poly.name }, geometry: { type: "Polygon", coordinates: [ring] } });
    }
    for (const line of kmlOverlay.lines || []) {
      feats.push({ type: "Feature", geometry: { type: "LineString", coordinates: line.pts.map((p) => this.toLngLat(p)) } });
    }
    this.map.getSource("kml-src").setData({ type: "FeatureCollection", features: feats });
  }

  setCadOverlay(cadOverlay) {
    this.cadOverlay = cadOverlay;
    if (!this.isReady) return;
    if (!cadOverlay || !cadOverlay.dxfData) {
      this.map.getSource("cad-src").setData(this._emptyFC());
      return;
    }
    const dxf = cadOverlay.dxfData;
    const cb = dxf.bounds;
    const pl = cadOverlay.placement;
    const feats = [];
    const toLL = (p) => this.toLngLat(transformCadPoint(p, cb, pl));

    for (const ent of dxf.entities) {
      if (ent.type === "LINE") {
        feats.push({ type: "Feature", properties: { color: ent.color }, geometry: { type: "LineString", coordinates: [toLL({ x: ent.x1, y: ent.y1 }), toLL({ x: ent.x2, y: ent.y2 })] } });
      } else if (ent.type === "LWPOLYLINE" && ent.pts.length >= 2) {
        const coords = ent.pts.map(toLL);
        if (ent.closed) coords.push(coords[0]);
        feats.push({ type: "Feature", properties: { color: ent.color }, geometry: { type: "LineString", coordinates: coords } });
      }
    }
    this.map.getSource("cad-src").setData({ type: "FeatureCollection", features: feats });
  }

  updateLayerVisibility() {
    if (!this.isReady) return;
    const m = this.map;
    const vis = (b) => (b ? "visible" : "none");
    m.setLayoutProperty("sat-base", "visibility", vis(this.layers.satellite));
    m.setLayoutProperty("sat-roads", "visibility", vis(this.layers.satellite));
    m.setLayoutProperty("sat-labels", "visibility", vis(this.layers.satellite));

    const hasTileOrtho = !!this.survey?.ortho?.tilesUrl;
    const hasImgOrtho = !hasTileOrtho && !!this.survey?.ortho;
    m.setLayoutProperty("ortho-tiles-layer", "visibility", vis(this.layers.ortho && hasTileOrtho));
    m.setPaintProperty("ortho-tiles-layer", "raster-opacity", this.layers.orthoOpacity);
    m.setLayoutProperty("ortho-layer", "visibility", vis(this.layers.ortho && hasImgOrtho));
    m.setPaintProperty("ortho-layer", "raster-opacity", this.layers.orthoOpacity);

    m.setLayoutProperty("dem-layer", "visibility", vis(this.layers.dem));
    m.setPaintProperty("dem-layer", "raster-opacity", this.layers.demOpacity);

    m.setLayoutProperty("contours-minor", "visibility", vis(this.layers.contours));
    m.setLayoutProperty("contours-major", "visibility", vis(this.layers.contours));
    m.setLayoutProperty("contours-labels", "visibility", vis(this.layers.contours && this.layers.contourLabels));

    m.setLayoutProperty("road-line", "visibility", vis(this.layers.road));
    m.setLayoutProperty("road-pts-circle", "visibility", vis(this.layers.road));
    m.setLayoutProperty("road-pts-label", "visibility", vis(this.layers.road));

    m.setLayoutProperty("heatmap-layer", "visibility", vis(this.layers.heatmap && this.polygon?.length >= 3));
    m.setPaintProperty("heatmap-layer", "raster-opacity", this.layers.heatmapOpacity);
  }

  getSnapshotCanvas() {
    return this.map.getCanvas();
  }
}
