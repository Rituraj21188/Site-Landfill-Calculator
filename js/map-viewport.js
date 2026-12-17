import { evaluateTargetRL, pointInPolygon, sampleDEM, nearestRoadInfo } from "./volume-engine.js";
import { transformCadPoint } from "./cad-kml-loader.js";

/**
 * Interactive 2D Geo-referenced Engineering Canvas Viewport
 * Handles Orthomosaic, DEM Hillshade, Contours, Cut/Fill Heatmap,
 * Road Alignment, Polygon Drawing & Vertex Dragging, Cross-Section & Distance Tools.
 */
export class MapViewport {
  constructor(canvas, container, callbacks) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.container = container;
    this.cb = callbacks;

    this.survey = null;
    this.contours = [];
    this.layers = {
      ortho: true,
      orthoOpacity: 1.0,
      dem: false,
      demOpacity: 0.7,
      contours: true,
      contourLabels: true,
      road: true,
      heatmap: true,
      heatmapOpacity: 0.65,
      cad: true,
      kml: true
    };

    this.cadOverlay = null;
    this.kmlOverlay = null;
    this.draggingCad = null;

    this.tool = "inspect";
    this.polygon = [];
    this.draftPolygon = [];
    this.rectStart = null;
    this.rectEnd = null;
    this.sectionLine = null;
    this.draftSectionStart = null;
    this.measurePts = [];
    this.datum = null;

    // Camera: world (wx, wy) -> screen (sx, sy)
    this.cam = { cx: 120, cy: 90, pxPerMeter: 3.5 };
    this.mouseWorld = null;
    this.hoverVertexIdx = -1;
    this.draggingVertexIdx = -1;
    this.isPanning = false;
    this.panStart = null;

    // Cached offscreen rasters
    this.demCanvas = null;
    this.heatmapCanvas = null;
    this.heatmapBounds = null;

    this._bindEvents();
    this.resize();
  }

  setSurvey(survey, contours) {
    this.survey = survey;
    this.contours = contours || [];
    this._buildDemRaster();
    this.fitToSite();
  }

  setContours(contours) {
    this.contours = contours || [];
    this.render();
  }

  setPolygon(poly) {
    this.polygon = poly ? poly.map((p) => ({ ...p })) : [];
    this.rebuildHeatmap();
    this.render();
  }

  setSectionLine(line) {
    this.sectionLine = line ? line.map((p) => ({ ...p })) : null;
    this.render();
  }

  setDatum(datum) {
    this.datum = datum;
    this.rebuildHeatmap();
    this.render();
  }

  setTool(tool) {
    this.tool = tool;
    this.draftPolygon = [];
    this.rectStart = null;
    this.rectEnd = null;
    this.draftSectionStart = null;
    if (tool !== "measure") this.measurePts = [];
    this.container.classList.toggle("tool-crosshair", tool !== "inspect");
    this.render();
  }

  fitToSite() {
    if (!this.survey) return;
    const b = this.survey.dem.bounds;
    const w = b.maxX - b.minX;
    const h = b.maxY - b.minY;
    const cw = this.canvas.clientWidth || 800;
    const ch = this.canvas.clientHeight || 500;
    this.cam.cx = (b.minX + b.maxX) / 2;
    this.cam.cy = (b.minY + b.maxY) / 2;
    this.cam.pxPerMeter = Math.min((cw * 0.88) / w, (ch * 0.86) / h);
    this.render();
  }

  zoomBy(factor, screenPt) {
    const before = screenPt ? this.screenToWorld(screenPt.x, screenPt.y) : { x: this.cam.cx, y: this.cam.cy };
    this.cam.pxPerMeter = Math.max(0.4, Math.min(45, this.cam.pxPerMeter * factor));
    if (screenPt) {
      const after = this.screenToWorld(screenPt.x, screenPt.y);
      this.cam.cx += before.x - after.x;
      this.cam.cy += before.y - after.y;
    }
    this.render();
  }

  resize() {
    const dpr = window.devicePixelRatio || 1;
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    if (w === 0 || h === 0) return;
    this.canvas.width = Math.floor(w * dpr);
    this.canvas.height = Math.floor(h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.render();
  }

  worldToScreen(wx, wy) {
    const cw = this.canvas.clientWidth;
    const ch = this.canvas.clientHeight;
    return {
      x: cw / 2 + (wx - this.cam.cx) * this.cam.pxPerMeter,
      y: ch / 2 - (wy - this.cam.cy) * this.cam.pxPerMeter
    };
  }

  screenToWorld(sx, sy) {
    const cw = this.canvas.clientWidth;
    const ch = this.canvas.clientHeight;
    return {
      x: this.cam.cx + (sx - cw / 2) / this.cam.pxPerMeter,
      y: this.cam.cy - (sy - ch / 2) / this.cam.pxPerMeter
    };
  }

  _buildDemRaster() {
    if (!this.survey) return;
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

    // Hypsometric ramp stops: deep blue -> emerald -> yellow -> orange -> white
    const ramp = (t) => {
      const stops = [
        [0.0, [29, 78, 216]],
        [0.3, [16, 185, 129]],
        [0.6, [234, 179, 8]],
        [0.85, [234, 88, 12]],
        [1.0, [248, 250, 252]]
      ];
      for (let i = 0; i < stops.length - 1; i++) {
        const [t0, c0] = stops[i];
        const [t1, c1] = stops[i + 1];
        if (t <= t1) {
          const k = (t - t0) / (t1 - t0);
          return [
            c0[0] + (c1[0] - c0[0]) * k,
            c0[1] + (c1[1] - c0[1]) * k,
            c0[2] + (c1[2] - c0[2]) * k
          ];
        }
      }
      return stops[stops.length - 1][1];
    };

    for (let r = 0; r < height; r++) {
      for (let col = 0; col < width; col++) {
        const idx = r * width + col;
        const z = data[idx];
        const p = idx * 4;
        if (!valid(z)) {
          px[p + 3] = 0;
          continue;
        }
        const zR = col + 1 < width && valid(data[idx + 1]) ? data[idx + 1] : z;
        const zD = r + 1 < height && valid(data[idx + width]) ? data[idx + width] : z;
        const dzdx = (zR - z) / cellSizeX;
        const dzdy = (z - zD) / cellSizeY;
        const hill = 0.72 + Math.max(-0.35, Math.min(0.35, (-dzdx * 0.55 + dzdy * 0.55) * 0.7));

        const t = Math.max(0, Math.min(1, (z - minZ) / span));
        const rgb = ramp(t);
        px[p] = Math.min(255, rgb[0] * hill);
        px[p + 1] = Math.min(255, rgb[1] * hill);
        px[p + 2] = Math.min(255, rgb[2] * hill);
        px[p + 3] = 255;
      }
    }
    g.putImageData(img, 0, 0);
    this.demCanvas = c;
  }

  rebuildHeatmap() {
    if (!this.survey || !this.datum || !this.polygon || this.polygon.length < 3) {
      this.heatmapCanvas = null;
      this.heatmapBounds = null;
      return;
    }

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
    if (maxX <= minX || maxY <= minY) {
      this.heatmapCanvas = null;
      return;
    }

    const maxRes = 240;
    const w = Math.min(maxRes, Math.max(40, Math.ceil((maxX - minX) / dem.cellSizeX)));
    const h = Math.min(maxRes, Math.max(40, Math.ceil((maxY - minY) / dem.cellSizeY)));
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const g = c.getContext("2d");
    const img = g.createImageData(w, h);
    const px = img.data;

    for (let r = 0; r < h; r++) {
      const y = maxY - ((r + 0.5) / h) * (maxY - minY);
      for (let col = 0; col < w; col++) {
        const x = minX + ((col + 0.5) / w) * (maxX - minX);
        const p = (r * w + col) * 4;
        if (!pointInPolygon(x, y, this.polygon)) {
          px[p + 3] = 0;
          continue;
        }
        const gz = sampleDEM(dem, x, y);
        if (gz === null) {
          px[p + 3] = 0;
          continue;
        }
        const tz = evaluateTargetRL(x, y, this.datum, this.survey.roadSegments || this.survey.roadLine);
        const diff = tz - gz; // + = fill, - = cut

        let R, G, B;
        if (Math.abs(diff) <= 0.05) {
          // On grade: emerald green
          R = 34; G = 197; B = 94;
        } else if (diff > 0) {
          // Fill: cyan -> deep blue
          const t = Math.min(1, diff / 3.0);
          R = 56 * (1 - t) + 29 * t;
          G = 189 * (1 - t) + 78 * t;
          B = 248 * (1 - t) + 216 * t;
        } else {
          // Cut: orange -> crimson
          const t = Math.min(1, (-diff) / 1.5);
          R = 249 * (1 - t) + 239 * t;
          G = 115 * (1 - t) + 68 * t;
          B = 22 * (1 - t) + 68 * t;
        }
        px[p] = R;
        px[p + 1] = G;
        px[p + 2] = B;
        px[p + 3] = 220;
      }
    }

    g.putImageData(img, 0, 0);
    this.heatmapCanvas = c;
    this.heatmapBounds = { minX, maxX, minY, maxY };
  }

  _bindEvents() {
    const getPos = (e) => {
      const rect = this.canvas.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    };

    const findVertexNear = (sx, sy) => {
      if (!this.polygon || this.polygon.length === 0) return -1;
      for (let i = 0; i < this.polygon.length; i++) {
        const sp = this.worldToScreen(this.polygon[i].x, this.polygon[i].y);
        if (Math.hypot(sp.x - sx, sp.y - sy) <= 9) return i;
      }
      return -1;
    };

    this.canvas.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      const sp = getPos(e);
      const wp = this.screenToWorld(sp.x, sp.y);

      if (this.tool === "inspect") {
        const vIdx = findVertexNear(sp.x, sp.y);
        if (vIdx >= 0) {
          this.draggingVertexIdx = vIdx;
          return;
        }
        this.isPanning = true;
        this.panStart = { sx: sp.x, sy: sp.y, cx: this.cam.cx, cy: this.cam.cy };
        this.container.style.cursor = "grabbing";
        return;
      }

      if (this.tool === "polygon") {
        // Close if clicking near first vertex with >= 3 points
        if (this.draftPolygon.length >= 3) {
          const firstSp = this.worldToScreen(this.draftPolygon[0].x, this.draftPolygon[0].y);
          if (Math.hypot(firstSp.x - sp.x, firstSp.y - sp.y) <= 11) {
            this.finishDraftPolygon();
            return;
          }
        }
        this.draftPolygon.push(wp);
        this.cb.onDraftPolygonChange?.(this.draftPolygon.length);
        this.render();
        return;
      }

      if (this.tool === "rect") {
        this.rectStart = wp;
        this.rectEnd = wp;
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
          this.cb.onSectionComplete?.(this.sectionLine);
        }
        this.render();
        return;
      }

      if (this.tool === "moveCad" && this.cadOverlay) {
        this.draggingCad = {
          startWorld: wp,
          origX: this.cadOverlay.placement.offsetX,
          origY: this.cadOverlay.placement.offsetY
        };
        this.container.style.cursor = "grabbing";
        return;
      }

      if (this.tool === "measure") {
        this.measurePts.push(wp);
        this.render();
      }
    });

    this.canvas.addEventListener("dblclick", (e) => {
      if (this.tool === "polygon" && this.draftPolygon.length >= 3) {
        e.preventDefault();
        // Remove duplicate point from second click of dblclick if very close
        if (this.draftPolygon.length > 3) {
          const a = this.draftPolygon[this.draftPolygon.length - 1];
          const b = this.draftPolygon[this.draftPolygon.length - 2];
          if (Math.hypot(a.x - b.x, a.y - b.y) * this.cam.pxPerMeter < 6) {
            this.draftPolygon.pop();
          }
        }
        this.finishDraftPolygon();
      } else if (this.tool === "measure" && this.measurePts.length >= 2) {
        this.measurePts = [];
        this.render();
      }
    });

    window.addEventListener("mousemove", (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const inside = e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom;
      if (!inside && !this.isPanning && this.draggingVertexIdx < 0 && !this.rectStart) return;

      const sp = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      const wp = this.screenToWorld(sp.x, sp.y);
      this.mouseWorld = wp;

      if (this.draggingVertexIdx >= 0) {
        this.polygon[this.draggingVertexIdx] = wp;
        this.rebuildHeatmap();
        this.cb.onPolygonChanged?.(this.polygon);
        this.render();
        return;
      }

      if (this.isPanning && this.panStart) {
        const dx = (sp.x - this.panStart.sx) / this.cam.pxPerMeter;
        const dy = (sp.y - this.panStart.sy) / this.cam.pxPerMeter;
        this.cam.cx = this.panStart.cx - dx;
        this.cam.cy = this.panStart.cy + dy;
        this.render();
        return;
      }

      if (this.draggingCad && this.cadOverlay) {
        this.cadOverlay.placement.offsetX = this.draggingCad.origX + (wp.x - this.draggingCad.startWorld.x);
        this.cadOverlay.placement.offsetY = this.draggingCad.origY + (wp.y - this.draggingCad.startWorld.y);
        this.cb.onCadMoved?.(this.cadOverlay.placement);
        this.render();
        return;
      }

      if (this.tool === "rect" && this.rectStart) {
        this.rectEnd = wp;
        this.render();
        return;
      }

      if (this.tool === "inspect") {
        const vIdx = findVertexNear(sp.x, sp.y);
        if (vIdx !== this.hoverVertexIdx) {
          this.hoverVertexIdx = vIdx;
          this.container.style.cursor = vIdx >= 0 ? "move" : "grab";
          this.render();
        }
      }

      if (this.draftPolygon.length > 0 || this.draftSectionStart || this.measurePts.length > 0) {
        this.render();
      }

      this.cb.onHover?.(wp);
    });

    window.addEventListener("mouseup", () => {
      if (this.draggingVertexIdx >= 0) {
        this.draggingVertexIdx = -1;
        this.rebuildHeatmap();
        this.cb.onPolygonChanged?.(this.polygon);
      }
      if (this.draggingCad) {
        this.draggingCad = null;
        this.container.style.cursor = this.tool === "inspect" ? "grab" : "crosshair";
      }
      if (this.isPanning) {
        this.isPanning = false;
        this.panStart = null;
        this.container.style.cursor = this.tool === "inspect" ? "grab" : "crosshair";
      }
      if (this.tool === "rect" && this.rectStart && this.rectEnd) {
        const x0 = Math.min(this.rectStart.x, this.rectEnd.x);
        const x1 = Math.max(this.rectStart.x, this.rectEnd.x);
        const y0 = Math.min(this.rectStart.y, this.rectEnd.y);
        const y1 = Math.max(this.rectStart.y, this.rectEnd.y);
        if ((x1 - x0) > 1 && (y1 - y0) > 1) {
          this.polygon = [
            { x: x0, y: y0 },
            { x: x1, y: y0 },
            { x: x1, y: y1 },
            { x: x0, y: y1 }
          ];
          this.rebuildHeatmap();
          this.cb.onPolygonChanged?.(this.polygon);
        }
        this.rectStart = null;
        this.rectEnd = null;
        this.render();
      }
    });

    this.canvas.addEventListener("wheel", (e) => {
      e.preventDefault();
      const sp = getPos(e);
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      this.zoomBy(factor, sp);
    }, { passive: false });

    window.addEventListener("resize", () => this.resize());
  }

  finishDraftPolygon() {
    if (this.draftPolygon.length >= 3) {
      this.polygon = this.draftPolygon.map((p) => ({ ...p }));
      this.draftPolygon = [];
      this.rebuildHeatmap();
      this.cb.onPolygonChanged?.(this.polygon);
      this.cb.onDraftPolygonChange?.(0);
      this.render();
    }
  }

  undoDraftVertex() {
    if (this.draftPolygon.length > 0) {
      this.draftPolygon.pop();
      this.cb.onDraftPolygonChange?.(this.draftPolygon.length);
      this.render();
    }
  }

  cancelDraft() {
    this.draftPolygon = [];
    this.cb.onDraftPolygonChange?.(0);
    this.render();
  }

  _drawRasterBounds(img, bounds, alpha) {
    if (!img || !bounds) return;
    const tl = this.worldToScreen(bounds.minX, bounds.maxY);
    const br = this.worldToScreen(bounds.maxX, bounds.minY);
    this.ctx.save();
    this.ctx.globalAlpha = alpha;
    this.ctx.drawImage(img, tl.x, tl.y, br.x - tl.x, br.y - tl.y);
    this.ctx.restore();
  }

  _drawGrid() {
    const cw = this.canvas.clientWidth;
    const ch = this.canvas.clientHeight;
    const tl = this.screenToWorld(0, 0);
    const br = this.screenToWorld(cw, ch);

    const targetPx = 90;
    const rawStep = targetPx / this.cam.pxPerMeter;
    const pow = Math.pow(10, Math.floor(Math.log10(rawStep)));
    const norm = rawStep / pow;
    const step = (norm < 2 ? 1 : norm < 5 ? 2 : 5) * pow;

    const ctx = this.ctx;
    ctx.save();
    ctx.strokeStyle = "rgba(148, 163, 184, 0.08)";
    ctx.lineWidth = 1;
    ctx.fillStyle = "rgba(148, 163, 184, 0.45)";
    ctx.font = "10px JetBrains Mono, monospace";

    const xStart = Math.floor(tl.x / step) * step;
    for (let x = xStart; x <= br.x; x += step) {
      const s = this.worldToScreen(x, 0);
      ctx.beginPath();
      ctx.moveTo(s.x, 0);
      ctx.lineTo(s.x, ch);
      ctx.stroke();
      ctx.fillText(`${Math.round(x)}m`, s.x + 3, 12);
    }

    const yStart = Math.floor(br.y / step) * step;
    for (let y = yStart; y <= tl.y; y += step) {
      const s = this.worldToScreen(0, y);
      ctx.beginPath();
      ctx.moveTo(0, s.y);
      ctx.lineTo(cw, s.y);
      ctx.stroke();
      ctx.fillText(`${Math.round(y)}m`, 4, s.y - 3);
    }
    ctx.restore();
  }

  _drawContours() {
    if (!this.layers.contours || !this.contours || this.contours.length === 0) return;
    const ctx = this.ctx;
    ctx.save();

    for (const grp of this.contours) {
      const segs = grp.segments;
      if (!segs || segs.length === 0) continue;

      ctx.beginPath();
      for (let i = 0; i < segs.length; i += 4) {
        const p1 = this.worldToScreen(segs[i], segs[i + 1]);
        const p2 = this.worldToScreen(segs[i + 2], segs[i + 3]);
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
      }
      ctx.strokeStyle = grp.isMajor ? "rgba(251, 191, 36, 0.72)" : "rgba(251, 191, 36, 0.28)";
      ctx.lineWidth = grp.isMajor ? 1.4 : 0.75;
      ctx.stroke();

      // Label major contours sparingly
      if (this.layers.contourLabels && grp.isMajor && segs.length >= 24) {
        const sampleIdx = Math.floor(segs.length / 8) * 4;
        const p1 = this.worldToScreen(segs[sampleIdx], segs[sampleIdx + 1]);
        const p2 = this.worldToScreen(segs[sampleIdx + 2], segs[sampleIdx + 3]);
        const mx = (p1.x + p2.x) * 0.5;
        const my = (p1.y + p2.y) * 0.5;
        const label = `${grp.level.toFixed(1)}m`;
        ctx.font = "600 10px JetBrains Mono, monospace";
        const tw = ctx.measureText(label).width;
        ctx.fillStyle = "rgba(11, 17, 26, 0.78)";
        ctx.fillRect(mx - tw / 2 - 3, my - 7, tw + 6, 13);
        ctx.fillStyle = "#fde68a";
        ctx.fillText(label, mx - tw / 2, my + 3);
      }
    }
    ctx.restore();
  }

  _drawRoad() {
    if (!this.layers.road || !this.survey) return;
    const segments = this.survey.roadSegments?.length
      ? this.survey.roadSegments
      : this.survey.roadLine?.length >= 2
      ? [this.survey.roadLine]
      : [];
    if (segments.length === 0) return;

    const ctx = this.ctx;
    ctx.save();
    ctx.font = "600 10px JetBrains Mono, monospace";

    for (const road of segments) {
      if (road.length < 2) continue;
      ctx.beginPath();
      road.forEach((pt, idx) => {
        const s = this.worldToScreen(pt.x, pt.y);
        if (idx === 0) ctx.moveTo(s.x, s.y);
        else ctx.lineTo(s.x, s.y);
      });
      ctx.strokeStyle = "#f59e0b";
      ctx.lineWidth = 2.4;
      ctx.setLineDash([8, 5]);
      ctx.stroke();
      ctx.setLineDash([]);

      // Draw RL markers spaced at least 75px apart on screen
      let lastLabelPt = null;
      for (let i = 0; i < road.length; i++) {
        const pt = road[i];
        const s = this.worldToScreen(pt.x, pt.y);
        if (lastLabelPt && Math.hypot(s.x - lastLabelPt.x, s.y - lastLabelPt.y) < 75 && i !== road.length - 1) {
          continue;
        }
        lastLabelPt = s;
        ctx.fillStyle = "#f59e0b";
        ctx.beginPath();
        ctx.arc(s.x, s.y, 3.5, 0, Math.PI * 2);
        ctx.fill();

        const lbl = `RD ${pt.rl.toFixed(2)}m`;
        const tw = ctx.measureText(lbl).width;
        ctx.fillStyle = "rgba(15, 23, 36, 0.85)";
        ctx.fillRect(s.x + 6, s.y - 8, tw + 6, 14);
        ctx.fillStyle = "#fcd34d";
        ctx.fillText(lbl, s.x + 9, s.y + 2);
      }
    }
    ctx.restore();
  }

  _drawPolygon() {
    const ctx = this.ctx;
    if (this.polygon && this.polygon.length >= 3) {
      ctx.save();
      ctx.beginPath();
      this.polygon.forEach((p, idx) => {
        const s = this.worldToScreen(p.x, p.y);
        if (idx === 0) ctx.moveTo(s.x, s.y);
        else ctx.lineTo(s.x, s.y);
      });
      ctx.closePath();

      if (!this.layers.heatmap) {
        ctx.fillStyle = "rgba(56, 189, 248, 0.14)";
        ctx.fill();
      }
      ctx.strokeStyle = "#38bdf8";
      ctx.lineWidth = 2.4;
      ctx.stroke();

      // Edge dimensions
      ctx.font = "600 10px JetBrains Mono, monospace";
      for (let i = 0; i < this.polygon.length; i++) {
        const a = this.polygon[i];
        const b = this.polygon[(i + 1) % this.polygon.length];
        const dist = Math.hypot(b.x - a.x, b.y - a.y);
        const sa = this.worldToScreen(a.x, a.y);
        const sb = this.worldToScreen(b.x, b.y);
        if (Math.hypot(sb.x - sa.x, sb.y - sa.y) > 48) {
          const mx = (sa.x + sb.x) / 2;
          const my = (sa.y + sb.y) / 2;
          const txt = `${dist.toFixed(1)}m`;
          const tw = ctx.measureText(txt).width;
          ctx.fillStyle = "rgba(11, 17, 26, 0.82)";
          ctx.fillRect(mx - tw / 2 - 3, my - 7, tw + 6, 13);
          ctx.fillStyle = "#bae6fd";
          ctx.fillText(txt, mx - tw / 2, my + 3);
        }
      }

      // Corner vertices
      const rNorm = this.polygon.length > 20 ? 3.5 : 5;
      for (let i = 0; i < this.polygon.length; i++) {
        const s = this.worldToScreen(this.polygon[i].x, this.polygon[i].y);
        const isHover = i === this.hoverVertexIdx;
        ctx.fillStyle = isHover ? "#fde047" : "#38bdf8";
        ctx.strokeStyle = "#0b111a";
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(s.x, s.y, isHover ? 6.5 : rNorm, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();
    }

    // Draft polygon
    if (this.draftPolygon.length > 0) {
      ctx.save();
      ctx.beginPath();
      this.draftPolygon.forEach((p, i) => {
        const s = this.worldToScreen(p.x, p.y);
        if (i === 0) ctx.moveTo(s.x, s.y);
        else ctx.lineTo(s.x, s.y);
      });
      if (this.mouseWorld) {
        const ms = this.worldToScreen(this.mouseWorld.x, this.mouseWorld.y);
        ctx.lineTo(ms.x, ms.y);
      }
      ctx.strokeStyle = "#38bdf8";
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
      for (const p of this.draftPolygon) {
        const s = this.worldToScreen(p.x, p.y);
        ctx.fillStyle = "#fff";
        ctx.beginPath();
        ctx.arc(s.x, s.y, 4, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // Draft rectangle
    if (this.rectStart && this.rectEnd) {
      const s0 = this.worldToScreen(this.rectStart.x, this.rectStart.y);
      const s1 = this.worldToScreen(this.rectEnd.x, this.rectEnd.y);
      ctx.save();
      ctx.fillStyle = "rgba(56, 189, 248, 0.16)";
      ctx.strokeStyle = "#38bdf8";
      ctx.lineWidth = 2;
      ctx.fillRect(Math.min(s0.x, s1.x), Math.min(s0.y, s1.y), Math.abs(s1.x - s0.x), Math.abs(s1.y - s0.y));
      ctx.strokeRect(Math.min(s0.x, s1.x), Math.min(s0.y, s1.y), Math.abs(s1.x - s0.x), Math.abs(s1.y - s0.y));
      ctx.restore();
    }
  }

  _drawSectionAndMeasure() {
    const ctx = this.ctx;
    if (this.sectionLine && this.sectionLine.length === 2) {
      const a = this.worldToScreen(this.sectionLine[0].x, this.sectionLine[0].y);
      const b = this.worldToScreen(this.sectionLine[1].x, this.sectionLine[1].y);
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.strokeStyle = "#ec4899";
      ctx.lineWidth = 2.2;
      ctx.stroke();

      for (const [pt, lbl] of [[a, "A"], [b, "B"]]) {
        ctx.fillStyle = "#ec4899";
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 7, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#fff";
        ctx.font = "700 10px Inter, sans-serif";
        ctx.fillText(lbl, pt.x - 3.5, pt.y + 3.5);
      }
      ctx.restore();
    }

    if (this.draftSectionStart && this.mouseWorld) {
      const a = this.worldToScreen(this.draftSectionStart.x, this.draftSectionStart.y);
      const b = this.worldToScreen(this.mouseWorld.x, this.mouseWorld.y);
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.strokeStyle = "#ec4899";
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();
    }

    if (this.measurePts.length > 0) {
      ctx.save();
      const pts = [...this.measurePts];
      if (this.tool === "measure" && this.mouseWorld) pts.push(this.mouseWorld);
      ctx.beginPath();
      pts.forEach((p, i) => {
        const s = this.worldToScreen(p.x, p.y);
        if (i === 0) ctx.moveTo(s.x, s.y);
        else ctx.lineTo(s.x, s.y);
      });
      ctx.strokeStyle = "#22d3ee";
      ctx.lineWidth = 2;
      ctx.stroke();

      let total = 0;
      ctx.font = "600 11px JetBrains Mono, monospace";
      for (let i = 0; i < pts.length; i++) {
        const s = this.worldToScreen(pts[i].x, pts[i].y);
        ctx.fillStyle = "#22d3ee";
        ctx.beginPath();
        ctx.arc(s.x, s.y, 4, 0, Math.PI * 2);
        ctx.fill();
        if (i > 0) {
          const d = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
          total += d;
          const prev = this.worldToScreen(pts[i - 1].x, pts[i - 1].y);
          const mx = (s.x + prev.x) / 2;
          const my = (s.y + prev.y) / 2;
          const label = `${d.toFixed(2)}m (Σ ${total.toFixed(2)}m)`;
          const tw = ctx.measureText(label).width;
          ctx.fillStyle = "rgba(11, 17, 26, 0.88)";
          ctx.fillRect(mx - tw / 2 - 4, my - 10, tw + 8, 16);
          ctx.fillStyle = "#67e8f9";
          ctx.fillText(label, mx - tw / 2, my + 2);
        }
      }
      ctx.restore();
    }
  }

  setCadOverlay(cadOverlay) {
    this.cadOverlay = cadOverlay;
    this.render();
  }

  setKmlOverlay(kmlOverlay) {
    this.kmlOverlay = kmlOverlay;
    this.render();
  }

  _drawCadOverlay() {
    if (!this.layers.cad || !this.cadOverlay) return;
    const { kind, placement } = this.cadOverlay;
    const ctx = this.ctx;
    ctx.save();
    ctx.globalAlpha = placement.opacity ?? 0.9;

    if (kind === "image" && this.cadOverlay.image) {
      const b = this.cadOverlay.bounds;
      const cx = (b.minX + b.maxX) * 0.5 + placement.offsetX;
      const cy = (b.minY + b.maxY) * 0.5 + placement.offsetY;
      const w = (b.maxX - b.minX) * placement.scale * this.cam.pxPerMeter;
      const h = (b.maxY - b.minY) * placement.scale * this.cam.pxPerMeter;
      const sc = this.worldToScreen(cx, cy);
      ctx.translate(sc.x, sc.y);
      ctx.rotate((-placement.rotationDeg * Math.PI) / 180);
      ctx.drawImage(this.cadOverlay.image, -w / 2, -h / 2, w, h);
      ctx.restore();
      return;
    }

    const dxf = this.cadOverlay.dxfData;
    if (!dxf) {
      ctx.restore();
      return;
    }
    const cb = dxf.bounds;
    const toSc = (pt) => {
      const wpt = transformCadPoint(pt, cb, placement);
      return this.worldToScreen(wpt.x, wpt.y);
    };

    for (const ent of dxf.entities) {
      const layerCfg = dxf.layers[ent.layer];
      if (layerCfg && layerCfg.visible === false) continue;
      ctx.strokeStyle = ent.color || "#38bdf8";
      ctx.fillStyle = ent.color || "#38bdf8";
      ctx.lineWidth = 1.5;

      if (ent.type === "LINE") {
        const s1 = toSc({ x: ent.x1, y: ent.y1 });
        const s2 = toSc({ x: ent.x2, y: ent.y2 });
        ctx.beginPath();
        ctx.moveTo(s1.x, s1.y);
        ctx.lineTo(s2.x, s2.y);
        ctx.stroke();
      } else if (ent.type === "LWPOLYLINE") {
        if (ent.pts.length < 2) continue;
        ctx.beginPath();
        ent.pts.forEach((p, idx) => {
          const s = toSc(p);
          if (idx === 0) ctx.moveTo(s.x, s.y);
          else ctx.lineTo(s.x, s.y);
        });
        if (ent.closed) ctx.closePath();
        ctx.stroke();
      } else if (ent.type === "CIRCLE" || ent.type === "ARC") {
        const c = toSc({ x: ent.cx, y: ent.cy });
        const rPx = ent.r * placement.scale * this.cam.pxPerMeter;
        const rot = (-placement.rotationDeg * Math.PI) / 180;
        ctx.beginPath();
        if (ent.type === "CIRCLE") {
          ctx.arc(c.x, c.y, rPx, 0, Math.PI * 2);
        } else {
          ctx.arc(c.x, c.y, rPx, -(ent.a1 ?? Math.PI) + rot, -(ent.a0 ?? 0) + rot);
        }
        ctx.stroke();
      } else if ((ent.type === "TEXT" || ent.type === "MTEXT") && ent.text) {
        const s = toSc({ x: ent.x, y: ent.y });
        const fontSize = Math.max(9, Math.min(18, (ent.h || 2.5) * placement.scale * this.cam.pxPerMeter * 0.85));
        ctx.font = `600 ${fontSize.toFixed(0)}px JetBrains Mono, monospace`;
        ctx.fillText(ent.text, s.x, s.y);
      } else if (ent.type === "POINT") {
        const s = toSc({ x: ent.x, y: ent.y });
        ctx.beginPath();
        ctx.arc(s.x, s.y, 3, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  _drawKmlOverlay() {
    if (!this.layers.kml || !this.kmlOverlay) return;
    const ctx = this.ctx;
    ctx.save();
    ctx.font = "600 11px Inter, sans-serif";

    for (const poly of this.kmlOverlay.polygons || []) {
      if (poly.pts.length < 3) continue;
      ctx.beginPath();
      let sxSum = 0, sySum = 0;
      poly.pts.forEach((p, idx) => {
        const s = this.worldToScreen(p.x, p.y);
        sxSum += s.x;
        sySum += s.y;
        if (idx === 0) ctx.moveTo(s.x, s.y);
        else ctx.lineTo(s.x, s.y);
      });
      ctx.closePath();
      ctx.fillStyle = "rgba(168, 85, 247, 0.14)";
      ctx.fill();
      ctx.strokeStyle = "#c084fc";
      ctx.lineWidth = 2;
      ctx.setLineDash([7, 4]);
      ctx.stroke();
      ctx.setLineDash([]);

      const cx = sxSum / poly.pts.length;
      const cy = sySum / poly.pts.length;
      const tw = ctx.measureText(poly.name).width;
      ctx.fillStyle = "rgba(15, 23, 36, 0.86)";
      ctx.fillRect(cx - tw / 2 - 5, cy - 9, tw + 10, 17);
      ctx.fillStyle = "#e9d5ff";
      ctx.fillText(poly.name, cx - tw / 2, cy + 3);
    }

    for (const line of this.kmlOverlay.lines || []) {
      if (line.pts.length < 2) continue;
      ctx.beginPath();
      line.pts.forEach((p, idx) => {
        const s = this.worldToScreen(p.x, p.y);
        if (idx === 0) ctx.moveTo(s.x, s.y);
        else ctx.lineTo(s.x, s.y);
      });
      ctx.strokeStyle = "#c084fc";
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    ctx.restore();
  }

  _updateScaleBar() {
    const targetPx = 75;
    const rawMeters = targetPx / this.cam.pxPerMeter;
    const pow = Math.pow(10, Math.floor(Math.log10(rawMeters)));
    const norm = rawMeters / pow;
    const nice = (norm < 1.5 ? 1 : norm < 3.5 ? 2 : norm < 7.5 ? 5 : 10) * pow;
    const barPx = Math.round(nice * this.cam.pxPerMeter);
    const bar = document.getElementById("scaleBar");
    const lbl = document.getElementById("scaleLabel");
    if (bar && lbl) {
      bar.style.width = `${barPx}px`;
      lbl.textContent = nice >= 1 ? `${nice} m` : `${(nice * 100).toFixed(0)} cm`;
    }
  }

  render() {
    const cw = this.canvas.clientWidth;
    const ch = this.canvas.clientHeight;
    if (cw === 0 || ch === 0) return;

    this.ctx.clearRect(0, 0, cw, ch);
    this._drawGrid();

    if (this.survey) {
      if (this.layers.ortho && this.survey.ortho?.image) {
        this._drawRasterBounds(this.survey.ortho.image, this.survey.ortho.bounds, this.layers.orthoOpacity);
      }
      if (this.layers.dem && this.demCanvas) {
        this._drawRasterBounds(this.demCanvas, this.survey.dem.bounds, this.layers.demOpacity);
      }
      if (this.layers.heatmap && this.heatmapCanvas && this.heatmapBounds) {
        this._drawRasterBounds(this.heatmapCanvas, this.heatmapBounds, this.layers.heatmapOpacity);
      }
      this._drawContours();
      this._drawRoad();
    }

    this._drawKmlOverlay();
    this._drawCadOverlay();
    this._drawPolygon();
    this._drawSectionAndMeasure();
    this._updateScaleBar();
  }
}
