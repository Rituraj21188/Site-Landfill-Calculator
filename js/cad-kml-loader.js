/**
 * Client-side AutoCAD (.dxf / .svg / .png) & Google Earth (.kml) Parser + Coordinate Transform
 */

// Standard AutoCAD ACI (AutoCAD Color Index) palette for common layer colors
const ACI_COLORS = {
  1: "#ef4444", // Red
  2: "#eab308", // Yellow
  3: "#22c55e", // Green
  4: "#06b6d4", // Cyan
  5: "#3b82f6", // Blue
  6: "#d946ef", // Magenta
  7: "#f8fafc", // White
  8: "#94a3b8", // Gray
  9: "#cbd5e1",
  30: "#f97316",
  40: "#facc15",
  50: "#a3e635",
  90: "#10b981",
  130: "#38bdf8",
  170: "#60a5fa",
  210: "#c084fc"
};

export function aciToHex(aci) {
  const n = Math.abs(parseInt(aci, 10));
  return ACI_COLORS[n] || "#38bdf8";
}

function cleanMText(str) {
  return String(str || "")
    .replace(/\\P/g, " ")
    .replace(/\{\\[^;]*;/g, "")
    .replace(/[{}]/g, "")
    .replace(/\\[A-Za-z][^;]*;/g, "")
    .trim();
}

/**
 * Parses an ASCII AutoCAD .dxf file into geometric entities & closed polygons.
 */
export function parseDXF(text) {
  const lines = text.split(/\r?\n/);
  const pairs = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    pairs.push([parseInt(lines[i].trim(), 10), lines[i + 1].trim()]);
  }

  const layers = {};
  const entities = [];

  let section = null;
  let inLayerTable = false;
  let curLayer = null;
  let inEntities = false;
  let curEnt = null;
  let polyVerts = null;
  let inClassicPoly = false;

  const finalizeEntity = (ent) => {
    if (!ent) return;
    if (ent.type === "LWPOLYLINE" && ent.pts && ent.pts.length >= 2) {
      entities.push(ent);
    } else if (ent.type === "LINE" && Number.isFinite(ent.x1) && Number.isFinite(ent.x2)) {
      entities.push(ent);
    } else if ((ent.type === "CIRCLE" || ent.type === "ARC") && Number.isFinite(ent.r)) {
      entities.push(ent);
    } else if ((ent.type === "TEXT" || ent.type === "MTEXT") && ent.text) {
      entities.push(ent);
    } else if (ent.type === "POINT" && Number.isFinite(ent.x)) {
      entities.push(ent);
    }
  };

  for (let i = 0; i < pairs.length; i++) {
    const [code, val] = pairs[i];

    if (code === 0 && val === "SECTION") {
      const next = pairs[i + 1];
      if (next && next[0] === 2) {
        section = next[1];
        inEntities = section === "ENTITIES";
        i++;
      }
      continue;
    }

    if (code === 0 && val === "ENDSEC") {
      finalizeEntity(curEnt);
      curEnt = null;
      section = null;
      inEntities = false;
      inLayerTable = false;
      continue;
    }

    if (section === "TABLES") {
      if (code === 0 && val === "TABLE" && pairs[i + 1]?.[1] === "LAYER") {
        inLayerTable = true;
        continue;
      }
      if (code === 0 && val === "ENDTAB") {
        if (curLayer?.name) layers[curLayer.name] = curLayer;
        curLayer = null;
        inLayerTable = false;
        continue;
      }
      if (inLayerTable) {
        if (code === 0 && val === "LAYER") {
          if (curLayer?.name) layers[curLayer.name] = curLayer;
          curLayer = { name: "0", color: "#38bdf8", visible: true };
        } else if (curLayer) {
          if (code === 2) curLayer.name = val;
          else if (code === 62) curLayer.color = aciToHex(val);
        }
      }
      continue;
    }

    if (!inEntities) continue;

    if (code === 0) {
      if (inClassicPoly && val === "VERTEX") {
        polyVerts.push({ x: 0, y: 0 });
        continue;
      }
      if (inClassicPoly && val === "SEQEND") {
        if (curEnt && polyVerts.length >= 2) {
          curEnt.pts = polyVerts;
          entities.push(curEnt);
        }
        curEnt = null;
        polyVerts = null;
        inClassicPoly = false;
        continue;
      }

      finalizeEntity(curEnt);
      curEnt = null;

      if (val === "POLYLINE") {
        inClassicPoly = true;
        polyVerts = [];
        curEnt = { type: "LWPOLYLINE", layer: "0", closed: false, pts: [] };
      } else if (["LINE", "LWPOLYLINE", "CIRCLE", "ARC", "TEXT", "MTEXT", "POINT"].includes(val)) {
        curEnt = { type: val, layer: "0", closed: false };
        if (val === "LWPOLYLINE") curEnt.pts = [];
      }
      continue;
    }

    if (!curEnt) continue;

    if (inClassicPoly && polyVerts.length > 0) {
      const v = polyVerts[polyVerts.length - 1];
      if (code === 10) v.x = parseFloat(val);
      else if (code === 20) v.y = parseFloat(val);
      continue;
    }

    if (code === 8) curEnt.layer = val;
    else if (code === 62) curEnt.color = aciToHex(val);
    else if (curEnt.type === "LINE") {
      if (code === 10) curEnt.x1 = parseFloat(val);
      else if (code === 20) curEnt.y1 = parseFloat(val);
      else if (code === 11) curEnt.x2 = parseFloat(val);
      else if (code === 21) curEnt.y2 = parseFloat(val);
    } else if (curEnt.type === "LWPOLYLINE") {
      if (code === 70) curEnt.closed = (parseInt(val, 10) & 1) === 1;
      else if (code === 10) curEnt.pts.push({ x: parseFloat(val), y: 0 });
      else if (code === 20 && curEnt.pts.length > 0) {
        curEnt.pts[curEnt.pts.length - 1].y = parseFloat(val);
      }
    } else if (curEnt.type === "CIRCLE" || curEnt.type === "ARC") {
      if (code === 10) curEnt.cx = parseFloat(val);
      else if (code === 20) curEnt.cy = parseFloat(val);
      else if (code === 40) curEnt.r = parseFloat(val);
      else if (code === 50) curEnt.a0 = (parseFloat(val) * Math.PI) / 180;
      else if (code === 51) curEnt.a1 = (parseFloat(val) * Math.PI) / 180;
    } else if (curEnt.type === "TEXT" || curEnt.type === "MTEXT") {
      if (code === 10) curEnt.x = parseFloat(val);
      else if (code === 20) curEnt.y = parseFloat(val);
      else if (code === 40) curEnt.h = parseFloat(val);
      else if (code === 1 || code === 3) curEnt.text = (curEnt.text || "") + cleanMText(val);
    } else if (curEnt.type === "POINT") {
      if (code === 10) curEnt.x = parseFloat(val);
      else if (code === 20) curEnt.y = parseFloat(val);
    }
  }

  // Assign layer default colors & compute bounds
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const expand = (x, y) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };

  const closedPolygons = [];
  for (const e of entities) {
    if (!layers[e.layer]) layers[e.layer] = { name: e.layer, color: "#38bdf8", visible: true };
    if (!e.color) e.color = layers[e.layer].color || "#38bdf8";

    if (e.type === "LINE") {
      expand(e.x1, e.y1);
      expand(e.x2, e.y2);
    } else if (e.type === "LWPOLYLINE") {
      e.pts.forEach((p) => expand(p.x, p.y));
      const first = e.pts[0];
      const last = e.pts[e.pts.length - 1];
      const isImplicitClosed = e.pts.length >= 3 && Math.hypot(first.x - last.x, first.y - last.y) < 1e-3;
      if ((e.closed || isImplicitClosed) && e.pts.length >= 3) {
        const cleanPts = isImplicitClosed ? e.pts.slice(0, -1) : e.pts;
        if (cleanPts.length >= 3) {
          closedPolygons.push({ layer: e.layer, pts: cleanPts });
        }
      }
    } else if (e.type === "CIRCLE" || e.type === "ARC") {
      expand(e.cx - e.r, e.cy - e.r);
      expand(e.cx + e.r, e.cy + e.r);
    } else if (e.type === "TEXT" || e.type === "MTEXT" || e.type === "POINT") {
      expand(e.x, e.y);
    }
  }

  if (!Number.isFinite(minX)) {
    throw new Error("No valid 2D entities (LINE, LWPOLYLINE, CIRCLE, ARC, TEXT) found in DXF file.");
  }

  return {
    kind: "dxf",
    entities,
    layers,
    closedPolygons,
    bounds: {
      minX, maxX, minY, maxY,
      cx: (minX + maxX) * 0.5,
      cy: (minY + maxY) * 0.5,
      width: maxX - minX,
      height: maxY - minY
    }
  };
}

/**
 * Transforms a CAD point (x, y) into Site Survey World Coordinates using
 * scale, rotation (around CAD centroid), and offset (CAD centroid -> Site target).
 */
export function transformCadPoint(pt, cadBounds, placement) {
  const { scale, rotationDeg, offsetX, offsetY } = placement;
  const rad = (rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);

  const dx = (pt.x - cadBounds.cx) * scale;
  const dy = (pt.y - cadBounds.cy) * scale;
  const rx = dx * cos - dy * sin;
  const ry = dx * sin + dy * cos;

  return {
    x: cadBounds.cx + rx + offsetX,
    y: cadBounds.cy + ry + offsetY
  };
}

/**
 * WGS84 Lat/Lon -> UTM Easting/Northing (meters) converter.
 */
export function latLonToUTM(lat, lon, forcedZone = null) {
  const a = 6378137.0;
  const f = 1 / 298.257223563;
  const e2 = 2 * f - f * f;
  const ep2 = e2 / (1 - e2);
  const k0 = 0.9996;

  const zone = forcedZone || (Math.floor((lon + 180) / 6) + 1);
  const lon0 = ((zone - 1) * 6 - 180 + 3) * (Math.PI / 180);

  const phi = (lat * Math.PI) / 180;
  const lam = (lon * Math.PI) / 180;

  const sinP = Math.sin(phi);
  const cosP = Math.cos(phi);
  const tanP = Math.tan(phi);

  const N = a / Math.sqrt(1 - e2 * sinP * sinP);
  const T = tanP * tanP;
  const C = ep2 * cosP * cosP;
  const A = cosP * (lam - lon0);

  const M = a * (
    (1 - e2 / 4 - (3 * e2 * e2) / 64 - (5 * e2 * e2 * e2) / 256) * phi
    - ((3 * e2) / 8 + (3 * e2 * e2) / 32 + (45 * e2 * e2 * e2) / 1024) * Math.sin(2 * phi)
    + ((15 * e2 * e2) / 256 + (45 * e2 * e2 * e2) / 1024) * Math.sin(4 * phi)
    - ((35 * e2 * e2 * e2) / 3072) * Math.sin(6 * phi)
  );

  const easting = k0 * N * (
    A + ((1 - T + C) * A * A * A) / 6
    + ((5 - 18 * T + T * T + 72 * C - 58 * ep2) * Math.pow(A, 5)) / 120
  ) + 500000.0;

  let northing = k0 * (
    M + N * tanP * (
      (A * A) / 2
      + ((5 - T + 9 * C + 4 * C * C) * Math.pow(A, 4)) / 24
      + ((61 - 58 * T + T * T + 600 * C - 330 * ep2) * Math.pow(A, 6)) / 720
    )
  );
  if (lat < 0) northing += 10000000.0;

  return { easting, northing, zone };
}

/**
 * UTM Easting/Northing (meters) -> WGS84 [lon, lat] converter.
 */
export function utmToLatLon(easting, northing, zone = 46, isSouthern = false) {
  const a = 6378137.0;
  const f = 1 / 298.257223563;
  const e2 = 2 * f - f * f;
  const ep2 = e2 / (1 - e2);
  const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
  const k0 = 0.9996;

  const x = easting - 500000.0;
  const y = isSouthern ? northing - 10000000.0 : northing;
  const M = y / k0;
  const mu = M / (a * (1 - e2 / 4 - (3 * e2 * e2) / 64 - (5 * e2 * e2 * e2) / 256));

  const phi1 = mu
    + ((3 * e1) / 2 - (27 * Math.pow(e1, 3)) / 32) * Math.sin(2 * mu)
    + ((21 * e1 * e1) / 16 - (55 * Math.pow(e1, 4)) / 32) * Math.sin(4 * mu)
    + ((151 * Math.pow(e1, 3)) / 96) * Math.sin(6 * mu);

  const sinP = Math.sin(phi1);
  const cosP = Math.cos(phi1);
  const tanP = Math.tan(phi1);
  const C1 = ep2 * cosP * cosP;
  const T1 = tanP * tanP;
  const N1 = a / Math.sqrt(1 - e2 * sinP * sinP);
  const R1 = (a * (1 - e2)) / Math.pow(1 - e2 * sinP * sinP, 1.5);
  const D = x / (N1 * k0);

  const latRad = phi1 - ((N1 * tanP) / R1) * (
    (D * D) / 2
    - ((5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * ep2) * Math.pow(D, 4)) / 24
    + ((61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * ep2 - 3 * C1 * C1) * Math.pow(D, 6)) / 720
  );

  const lon0 = ((zone - 1) * 6 - 180 + 3) * (Math.PI / 180);
  const lonRad = lon0 + (
    D
    - ((1 + 2 * T1 + C1) * Math.pow(D, 3)) / 6
    + ((5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * ep2 + 24 * T1 * T1) * Math.pow(D, 5)) / 120
  ) / cosP;

  return [(lonRad * 180) / Math.PI, (latRad * 180) / Math.PI];
}

/**
 * Parses a Google Earth .kml XML string into polygons, lines, and points.
 * Projects WGS84 coordinates either to DEM's UTM/CRS or local metric tangent plane.
 */
export function parseKML(xmlText, targetDem) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, "application/xml");
  const parseErr = doc.querySelector("parsererror");
  if (parseErr) {
    throw new Error("Invalid KML XML format.");
  }

  const parseCoordsText = (txt) => {
    const tokens = String(txt || "").trim().split(/\s+/);
    const out = [];
    for (const tok of tokens) {
      const parts = tok.split(",").map(Number);
      if (parts.length >= 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1])) {
        out.push({ lon: parts[0], lat: parts[1], alt: Number.isFinite(parts[2]) ? parts[2] : 0 });
      }
    }
    return out;
  };

  const placemarks = Array.from(doc.getElementsByTagName("Placemark"));
  const rawFeatures = [];

  for (let idx = 0; idx < placemarks.length; idx++) {
    const pm = placemarks[idx];
    const nameEl = pm.getElementsByTagName("name")[0];
    const name = nameEl ? nameEl.textContent.trim() : `KML Zone ${idx + 1}`;

    const polyEls = Array.from(pm.getElementsByTagName("Polygon"));
    for (const polyEl of polyEls) {
      const outer = polyEl.getElementsByTagName("outerBoundaryIs")[0] || polyEl;
      const coordEl = outer.getElementsByTagName("coordinates")[0];
      if (coordEl) {
        const pts = parseCoordsText(coordEl.textContent);
        if (pts.length >= 3) {
          // Drop duplicate closing vertex
          const first = pts[0], last = pts[pts.length - 1];
          if (Math.hypot(first.lon - last.lon, first.lat - last.lat) < 1e-9) pts.pop();
          if (pts.length >= 3) rawFeatures.push({ kind: "polygon", name, coords: pts });
        }
      }
    }

    const lineEls = Array.from(pm.getElementsByTagName("LineString"));
    for (const lineEl of lineEls) {
      const coordEl = lineEl.getElementsByTagName("coordinates")[0];
      if (coordEl) {
        const pts = parseCoordsText(coordEl.textContent);
        if (pts.length >= 2) rawFeatures.push({ kind: "line", name, coords: pts });
      }
    }
  }

  // Fallback if KML has Polygon outside Placemark
  if (rawFeatures.length === 0) {
    const coordEls = Array.from(doc.getElementsByTagName("coordinates"));
    coordEls.forEach((el, idx) => {
      const pts = parseCoordsText(el.textContent);
      if (pts.length >= 3) {
        const first = pts[0], last = pts[pts.length - 1];
        if (Math.hypot(first.lon - last.lon, first.lat - last.lat) < 1e-9) pts.pop();
        rawFeatures.push({ kind: "polygon", name: `KML Area ${idx + 1}`, coords: pts });
      }
    });
  }

  if (rawFeatures.length === 0) {
    throw new Error("No Polygon or LineString geometries found in KML file.");
  }

  // Check if DEM looks like Geographic Lat/Lon, UTM meters, or Local Site meters
  const b = targetDem.bounds;
  const isDemLatLon = Math.abs(b.minX) <= 180 && Math.abs(b.maxX) <= 180 && Math.abs(b.minY) <= 90 && Math.abs(b.maxY) <= 90 && (b.maxX - b.minX) < 2;
  const isDemUTM = b.minX > 100000 && b.minY > 1000000;

  let projMode = "local-fit";
  let forcedZone = targetDem.utmZone || null;

  // Compute centroid of all KML coordinates in Lat/Lon
  let sumLon = 0, sumLat = 0, count = 0;
  for (const f of rawFeatures) {
    for (const c of f.coords) {
      sumLon += c.lon;
      sumLat += c.lat;
      count++;
    }
  }
  const meanLon = sumLon / count;
  const meanLat = sumLat / count;

  if (isDemLatLon) {
    projMode = "latlon";
  } else if (isDemUTM) {
    projMode = "utm";
  }

  const demCx = (b.minX + b.maxX) * 0.5;
  const demCy = (b.minY + b.maxY) * 0.5;
  const metersPerDegLat = 111132.92;
  const metersPerDegLon = 111319.9 * Math.cos((meanLat * Math.PI) / 180);

  const projectCoord = (c) => {
    if (projMode === "latlon") {
      return { x: c.lon, y: c.lat, alt: c.alt };
    }
    if (projMode === "utm") {
      const utm = latLonToUTM(c.lat, c.lon, forcedZone);
      return { x: utm.easting, y: utm.northing, alt: c.alt };
    }
    // Local metric tangent plane centered on site DEM center (keeps exact real-world size in meters!)
    return {
      x: demCx + (c.lon - meanLon) * metersPerDegLon,
      y: demCy + (c.lat - meanLat) * metersPerDegLat,
      alt: c.alt
    };
  };

  const features = rawFeatures.map((f) => ({
    kind: f.kind,
    name: f.name,
    pts: f.coords.map(projectCoord)
  }));

  return {
    projMode,
    features,
    polygons: features.filter((f) => f.kind === "polygon"),
    lines: features.filter((f) => f.kind === "line")
  };
}
