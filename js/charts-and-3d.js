/**
 * Cross-Section Elevation Profile Chart & Interactive 3D Terrain + Fill Prism Viewer.
 */

export function renderCrossSection(canvas, pts, hoverDist = null) {
  const wrap = canvas.parentElement;
  if (!wrap) return;
  const w = wrap.clientWidth - 16;
  const h = wrap.clientHeight - 8;
  if (w <= 40 || h <= 40) return;

  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.floor(w * dpr);
  canvas.height = Math.floor(h * dpr);
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  if (!pts || pts.length < 2) {
    ctx.fillStyle = "#607591";
    ctx.font = "12px Inter, sans-serif";
    ctx.fillText("Draw a Cross-Section line across the site to view Ground vs. Fill Level profile.", 16, h / 2);
    return;
  }

  let minZ = Infinity, maxZ = -Infinity;
  for (const p of pts) {
    if (p.groundRL !== null) {
      if (p.groundRL < minZ) minZ = p.groundRL;
      if (p.groundRL > maxZ) maxZ = p.groundRL;
    }
    if (Number.isFinite(p.targetRL)) {
      if (p.targetRL < minZ) minZ = p.targetRL;
      if (p.targetRL > maxZ) maxZ = p.targetRL;
    }
  }
  if (!Number.isFinite(minZ)) return;

  const zPad = Math.max(0.5, (maxZ - minZ) * 0.18);
  minZ -= zPad;
  maxZ += zPad;
  const maxDist = pts[pts.length - 1].dist;

  const pad = { top: 14, right: 20, bottom: 24, left: 52 };
  const pw = w - pad.left - pad.right;
  const ph = h - pad.top - pad.bottom;

  const xOf = (d) => pad.left + (d / maxDist) * pw;
  const yOf = (z) => pad.top + ph - ((z - minZ) / (maxZ - minZ)) * ph;

  // Grid & Axes
  ctx.strokeStyle = "rgba(148, 163, 184, 0.14)";
  ctx.lineWidth = 1;
  ctx.fillStyle = "#8fa3bf";
  ctx.font = "10px JetBrains Mono, monospace";

  const zSteps = 4;
  for (let i = 0; i <= zSteps; i++) {
    const z = minZ + (i / zSteps) * (maxZ - minZ);
    const y = yOf(z);
    ctx.beginPath();
    ctx.moveTo(pad.left, y);
    ctx.lineTo(pad.left + pw, y);
    ctx.stroke();
    ctx.fillText(z.toFixed(1), 6, y + 3);
  }

  const dSteps = 5;
  for (let i = 0; i <= dSteps; i++) {
    const d = (i / dSteps) * maxDist;
    const x = xOf(d);
    ctx.beginPath();
    ctx.moveTo(x, pad.top);
    ctx.lineTo(x, pad.top + ph);
    ctx.stroke();
    ctx.fillText(`${d.toFixed(0)}m`, x - 10, h - 6);
  }

  // Shaded Fill (cyan) and Cut (red) vertical slices
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    if (a.groundRL === null || b.groundRL === null) continue;
    const diffAvg = ((a.targetRL - a.groundRL) + (b.targetRL - b.groundRL)) * 0.5;
    if (Math.abs(diffAvg) < 0.02) continue;

    ctx.fillStyle = diffAvg > 0 ? "rgba(56, 189, 248, 0.28)" : "rgba(244, 63, 94, 0.28)";
    ctx.beginPath();
    ctx.moveTo(xOf(a.dist), yOf(a.groundRL));
    ctx.lineTo(xOf(b.dist), yOf(b.groundRL));
    ctx.lineTo(xOf(b.dist), yOf(b.targetRL));
    ctx.lineTo(xOf(a.dist), yOf(a.targetRL));
    ctx.closePath();
    ctx.fill();
  }

  // Existing Ground Line
  ctx.beginPath();
  let started = false;
  for (const p of pts) {
    if (p.groundRL === null) { started = false; continue; }
    const x = xOf(p.dist);
    const y = yOf(p.groundRL);
    if (!started) { ctx.moveTo(x, y); started = true; }
    else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = "#f59e0b";
  ctx.lineWidth = 2;
  ctx.stroke();

  // Target / Road Datum Line
  ctx.beginPath();
  pts.forEach((p, idx) => {
    const x = xOf(p.dist);
    const y = yOf(p.targetRL);
    if (idx === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.strokeStyle = "#38bdf8";
  ctx.lineWidth = 1.8;
  ctx.setLineDash([6, 4]);
  ctx.stroke();
  ctx.setLineDash([]);

  // Legend badges top-right
  ctx.font = "600 10px Inter, sans-serif";
  ctx.fillStyle = "#f59e0b";
  ctx.fillText("— Ground DEM", pad.left + 8, pad.top + 10);
  ctx.fillStyle = "#38bdf8";
  ctx.fillText("-- Target / Road RL", pad.left + 100, pad.top + 10);

  // Hover indicator
  if (hoverDist !== null && hoverDist >= 0 && hoverDist <= maxDist) {
    const idx = Math.min(pts.length - 1, Math.max(0, Math.round((hoverDist / maxDist) * (pts.length - 1))));
    const p = pts[idx];
    const hx = xOf(p.dist);
    ctx.strokeStyle = "rgba(255,255,255,0.45)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(hx, pad.top);
    ctx.lineTo(hx, pad.top + ph);
    ctx.stroke();

    if (p.groundRL !== null) {
      const diff = p.targetRL - p.groundRL;
      const lbl = `Stn ${p.dist.toFixed(1)}m | Ground ${p.groundRL.toFixed(2)}m | Target ${p.targetRL.toFixed(2)}m | ${diff >= 0 ? "Fill" : "Cut"} ${Math.abs(diff).toFixed(2)}m`;
      const tw = ctx.measureText(lbl).width;
      const bx = Math.min(w - tw - 16, Math.max(pad.left, hx - tw / 2));
      ctx.fillStyle = "rgba(11, 17, 26, 0.92)";
      ctx.fillRect(bx - 6, pad.top + 16, tw + 12, 18);
      ctx.fillStyle = "#e6edf7";
      ctx.fillText(lbl, bx, pad.top + 29);
    }
  }
}

/**
 * Pure-JS 3D Orbital Terrain & Fill Prism Renderer (zero WebGL/CDN dependency).
 */
export class Terrain3DViewer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.yaw = -0.68;
    this.pitch = 0.56;
    this.zoom = 1.05;
    this.exag = 3.0;
    this.showFillPlane = true;
    this.survey = null;
    this.polygon = [];
    this.datum = null;
    this.evaluateTarget = null;
    this.pointInPoly = null;

    this._drag = null;
    this._bindEvents();
  }

  _bindEvents() {
    this.canvas.addEventListener("mousedown", (e) => {
      this._drag = { x: e.clientX, y: e.clientY, yaw: this.yaw, pitch: this.pitch };
      this.canvas.style.cursor = "grabbing";
    });
    window.addEventListener("mousemove", (e) => {
      if (!this._drag) return;
      this.yaw = this._drag.yaw + (e.clientX - this._drag.x) * 0.008;
      this.pitch = Math.max(0.18, Math.min(1.42, this._drag.pitch + (e.clientY - this._drag.y) * 0.006));
      this.render();
    });
    window.addEventListener("mouseup", () => {
      this._drag = null;
      this.canvas.style.cursor = "grab";
    });
    this.canvas.addEventListener("wheel", (e) => {
      e.preventDefault();
      this.zoom = Math.max(0.5, Math.min(2.8, this.zoom * (e.deltaY < 0 ? 1.1 : 0.91)));
      this.render();
    }, { passive: false });
  }

  setState({ survey, polygon, datum, evaluateTarget, pointInPoly }) {
    this.survey = survey;
    this.polygon = polygon || [];
    this.datum = datum;
    this.evaluateTarget = evaluateTarget;
    this.pointInPoly = pointInPoly;
  }

  render() {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const w = parent.clientWidth;
    const h = parent.clientHeight;
    if (w === 0 || h === 0) return;

    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.floor(w * dpr);
    this.canvas.height = Math.floor(h * dpr);
    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    if (!this.survey) return;

    const dem = this.survey.dem;
    const { minX, maxX, minY, maxY } = dem.bounds;
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const cz = (dem.minZ + dem.maxZ) * 0.5;
    const spanXY = Math.max(maxX - minX, maxY - minY);

    const cols = 48;
    const rows = 36;
    const cosY = Math.cos(this.yaw);
    const sinY = Math.sin(this.yaw);
    const cosP = Math.cos(this.pitch);
    const sinP = Math.sin(this.pitch);
    const scale = (Math.min(w, h) * 0.72 * this.zoom) / spanXY;

    const project = (wx, wy, wz) => {
      const dx = wx - cx;
      const dy = wy - cy;
      const dz = (wz - cz) * this.exag;
      const rx = dx * cosY - dy * sinY;
      const ry = dx * sinY + dy * cosY;
      const rz = dz * cosP - ry * sinP;
      const depth = dz * sinP + ry * cosP;
      return {
        sx: w / 2 + rx * scale,
        sy: h / 2 - rz * scale,
        depth
      };
    };

    const grid = [];
    for (let r = 0; r <= rows; r++) {
      const rowArr = [];
      const y = maxY - (r / rows) * (maxY - minY);
      const demR = Math.min(dem.height - 1, Math.floor((r / rows) * (dem.height - 1)));
      for (let c = 0; c <= cols; c++) {
        const x = minX + (c / cols) * (maxX - minX);
        const demC = Math.min(dem.width - 1, Math.floor((c / cols) * (dem.width - 1)));
        const z = dem.data[demR * dem.width + demC];
        const gz = Number.isFinite(z) ? z : cz;
        const inPoly = this.polygon.length >= 3 && this.pointInPoly(x, y, this.polygon);
        const tz = this.datum && this.evaluateTarget ? this.evaluateTarget(x, y, this.datum, this.survey.roadSegments || this.survey.roadLine) : gz;
        rowArr.push({
          x, y, gz, tz, inPoly,
          pg: project(x, y, gz),
          pt: project(x, y, tz)
        });
      }
      grid.push(rowArr);
    }

    const quads = [];
    const spanZ = Math.max(0.2, dem.maxZ - dem.minZ);

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const a = grid[r][c];
        const b = grid[r][c + 1];
        const d = grid[r + 1][c];
        const e = grid[r + 1][c + 1];

        const avgZ = (a.gz + b.gz + d.gz + e.gz) * 0.25;
        const depth = (a.pg.depth + b.pg.depth + d.pg.depth + e.pg.depth) * 0.25;
        const t = Math.max(0, Math.min(1, (avgZ - dem.minZ) / spanZ));

        // Subtle shading by terrain slope
        const slopeShade = 0.85 + Math.max(-0.22, Math.min(0.22, (a.gz - e.gz) * 0.28));
        const R = Math.min(255, Math.round((40 + t * 175) * slopeShade));
        const G = Math.min(255, Math.round((95 + (1 - Math.abs(t - 0.45)) * 105) * slopeShade));
        const B = Math.min(255, Math.round((65 + (1 - t) * 140) * slopeShade));

        const inFill = a.inPoly || b.inPoly || d.inPoly || e.inPoly;
        quads.push({
          depth,
          pts: [a.pg, b.pg, e.pg, d.pg],
          fill: `rgb(${R},${G},${B})`,
          stroke: inFill ? "rgba(255,255,255,0.16)" : "rgba(15,23,42,0.22)"
        });

        // Fill target plane quad inside marked area
        if (this.showFillPlane && inFill) {
          const avgTz = (a.tz + b.tz + d.tz + e.tz) * 0.25;
          const diff = avgTz - avgZ;
          const fDepth = (a.pt.depth + b.pt.depth + d.pt.depth + e.pt.depth) * 0.25 - 0.01;
          quads.push({
            depth: fDepth,
            pts: [a.pt, b.pt, e.pt, d.pt],
            fill: diff >= 0 ? "rgba(56, 189, 248, 0.44)" : "rgba(244, 63, 94, 0.42)",
            stroke: diff >= 0 ? "rgba(125, 211, 252, 0.65)" : "rgba(253, 164, 175, 0.65)"
          });
        }
      }
    }

    // Painter's sort back-to-front
    quads.sort((q1, q2) => q2.depth - q1.depth);

    for (const q of quads) {
      ctx.beginPath();
      ctx.moveTo(q.pts[0].sx, q.pts[0].sy);
      ctx.lineTo(q.pts[1].sx, q.pts[1].sy);
      ctx.lineTo(q.pts[2].sx, q.pts[2].sy);
      ctx.lineTo(q.pts[3].sx, q.pts[3].sy);
      ctx.closePath();
      ctx.fillStyle = q.fill;
      ctx.fill();
      ctx.strokeStyle = q.stroke;
      ctx.lineWidth = 0.6;
      ctx.stroke();
    }

    // Draw vertical fill skirt along marked polygon boundary
    if (this.showFillPlane && this.polygon.length >= 3 && this.evaluateTarget) {
      ctx.lineWidth = 1.6;
      for (let i = 0; i < this.polygon.length; i++) {
        const p1 = this.polygon[i];
        const p2 = this.polygon[(i + 1) % this.polygon.length];
        const steps = 10;
        for (let s = 0; s < steps; s++) {
          const t1 = s / steps;
          const t2 = (s + 1) / steps;
          const x1 = p1.x + t1 * (p2.x - p1.x);
          const y1 = p1.y + t1 * (p2.y - p1.y);
          const x2 = p1.x + t2 * (p2.x - p1.x);
          const y2 = p1.y + t2 * (p2.y - p1.y);

          const tz1 = this.evaluateTarget(x1, y1, this.datum, this.survey.roadSegments || this.survey.roadLine);
          const tz2 = this.evaluateTarget(x2, y2, this.datum, this.survey.roadSegments || this.survey.roadLine);
          const a = project(x1, y1, tz1);
          const b = project(x2, y2, tz2);

          ctx.strokeStyle = "#38bdf8";
          ctx.beginPath();
          ctx.moveTo(a.sx, a.sy);
          ctx.lineTo(b.sx, b.sy);
          ctx.stroke();
        }
      }
    }
  }
}
