/**
 * Earthwork & Landfilling Volume Engine
 * Performs bilinear DEM sampling, road-referenced / contour-referenced / sloped-plane
 * datum evaluation, and grid-cell numerical integration inside arbitrary polygons.
 */

export function sampleDEM(dem, x, y) {
  const { width, height, data, bounds, cellSizeX, cellSizeY, noData } = dem;
  if (x < bounds.minX || x > bounds.maxX || y < bounds.minY || y > bounds.maxY) {
    return null;
  }

  const fx = (x - bounds.minX) / cellSizeX - 0.5;
  const fy = (bounds.maxY - y) / cellSizeY - 0.5;

  const c0 = Math.max(0, Math.min(width - 1, Math.floor(fx)));
  const r0 = Math.max(0, Math.min(height - 1, Math.floor(fy)));
  const c1 = Math.min(width - 1, c0 + 1);
  const r1 = Math.min(height - 1, r0 + 1);

  const tx = Math.max(0, Math.min(1, fx - c0));
  const ty = Math.max(0, Math.min(1, fy - r0));

  const v00 = data[r0 * width + c0];
  const v10 = data[r0 * width + c1];
  const v01 = data[r1 * width + c0];
  const v11 = data[r1 * width + c1];

  const valid = (v) => Number.isFinite(v) && (noData === null || v !== noData);
  if (!valid(v00) || !valid(v10) || !valid(v01) || !valid(v11)) {
    const cNearest = Math.max(0, Math.min(width - 1, Math.round(fx)));
    const rNearest = Math.max(0, Math.min(height - 1, Math.round(fy)));
    const v = data[rNearest * width + cNearest];
    return valid(v) ? v : null;
  }

  const top = v00 * (1 - tx) + v10 * tx;
  const bot = v01 * (1 - tx) + v11 * tx;
  return top * (1 - ty) + bot * ty;
}

export function pointInPolygon(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x, yi = poly[i].y;
    const xj = poly[j].x, yj = poly[j].y;
    const intersect = ((yi > y) !== (yj > y)) &&
      (x < ((xj - xi) * (y - yi)) / ((yj - yi) || 1e-12) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

export function polygonAreaAndPerimeter(poly) {
  if (!poly || poly.length < 3) return { area: 0, perimeter: 0 };
  let area2 = 0;
  let perimeter = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    area2 += a.x * b.y - b.x * a.y;
    perimeter += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return { area: Math.abs(area2) * 0.5, perimeter };
}

export function polygonCentroid(poly) {
  if (!poly || poly.length === 0) return { x: 0, y: 0 };
  let sx = 0, sy = 0;
  for (const p of poly) {
    sx += p.x;
    sy += p.y;
  }
  return { x: sx / poly.length, y: sy / poly.length };
}

/**
 * Finds the closest point on the road alignment polyline to (x, y)
 * and linearly interpolates Road Crown RL along that segment.
 */
export function nearestRoadInfo(roadInput, x, y) {
  if (!roadInput || roadInput.length === 0) return null;
  const segments = Array.isArray(roadInput[0]) ? roadInput : [roadInput];

  let best = null;
  let bestDistSq = Infinity;

  for (const roadLine of segments) {
    if (!roadLine || roadLine.length === 0) continue;
    if (roadLine.length === 1) {
      const p = roadLine[0];
      const dSq = (x - p.x) ** 2 + (y - p.y) ** 2;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        best = { x: p.x, y: p.y, rl: p.rl, dist: Math.sqrt(dSq), signedSide: 1 };
      }
      continue;
    }

    for (let i = 0; i < roadLine.length - 1; i++) {
      const a = roadLine[i];
      const b = roadLine[i + 1];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const lenSq = dx * dx + dy * dy;
      let t = lenSq > 1e-12 ? ((x - a.x) * dx + (y - a.y) * dy) / lenSq : 0;
      t = Math.max(0, Math.min(1, t));

      const px = a.x + t * dx;
      const py = a.y + t * dy;
      const dSq = (x - px) ** 2 + (y - py) ** 2;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        const rl = a.rl + t * (b.rl - a.rl);
        const cross = dx * (y - a.y) - dy * (x - a.x);
        best = {
          x: px,
          y: py,
          rl,
          dist: Math.sqrt(dSq),
          signedSide: cross >= 0 ? -1 : 1
        };
      }
    }
  }
  return best;
}

/**
 * Evaluates Target Finish RL at coordinate (x, y) given datum config.
 */
export function evaluateTargetRL(x, y, datum, roadLine) {
  if (datum.mode === "contour") {
    return datum.targetRL;
  }

  if (datum.mode === "road") {
    if (datum.followRoadProfile && roadLine && roadLine.length >= 2) {
      const info = nearestRoadInfo(roadLine, x, y);
      if (info && Number.isFinite(info.rl)) {
        return info.rl + datum.roadOffset;
      }
    }
    return datum.roadRL + datum.roadOffset;
  }

  // "sloped" mode: linear grade along p1->p2 plus perpendicular cross-slope %
  if (datum.mode === "sloped") {
    const p1 = datum.slopeP1;
    const p2 = datum.slopeP2;
    if (p1 && p2) {
      const dx = p2.x - p1.x;
      const dy = p2.y - p1.y;
      const len = Math.hypot(dx, dy);
      if (len > 1e-6) {
        const ux = dx / len;
        const uy = dy / len;
        const along = ((x - p1.x) * ux + (y - p1.y) * uy) / len;
        const baseRL = datum.slopeStartRL + along * (datum.slopeEndRL - datum.slopeStartRL);
        // Perpendicular distance from line p1->p2
        const perpDist = Math.abs(-uy * (x - p1.x) + ux * (y - p1.y));
        return baseRL + perpDist * (datum.crossSlopePct / 100);
      }
    }
    return datum.slopeStartRL;
  }

  return datum.targetRL;
}

/**
 * Computes comprehensive earthwork volume & surface metrics inside polygon.
 */
export function calculatePolygonVolumes(dem, polygon, datum, roadLine, options = {}) {
  if (!dem || !polygon || polygon.length < 3) return null;

  const { bulkingFactor = 1.2, truckCapacity = 16 } = options;
  const { area: planarAreaPoly, perimeter } = polygonAreaAndPerimeter(polygon);
  if (planarAreaPoly < 1e-3) return null;

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of polygon) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }

  minX = Math.max(dem.bounds.minX, minX);
  maxX = Math.min(dem.bounds.maxX, maxX);
  minY = Math.max(dem.bounds.minY, minY);
  maxY = Math.min(dem.bounds.maxY, maxY);

  const cellArea = dem.cellSizeX * dem.cellSizeY;
  // Adaptive stride if polygon covers > 200k cells to keep drag/sliders real-time
  const estCols = Math.ceil((maxX - minX) / dem.cellSizeX);
  const estRows = Math.ceil((maxY - minY) / dem.cellSizeY);
  const stride = estCols * estRows > 180000 ? 2 : 1;
  const stepX = dem.cellSizeX * stride;
  const stepY = dem.cellSizeY * stride;
  const sampleArea = stepX * stepY;

  let validCells = 0;
  let fillVolume = 0;
  let cutVolume = 0;
  let surfaceArea3D = 0;
  let sumGroundZ = 0;
  let sumTargetZ = 0;
  let minGroundZ = Infinity;
  let maxGroundZ = -Infinity;
  let maxFillDepth = 0;
  let maxCutDepth = 0;
  let fillCells = 0;
  let sumFillDepth = 0;

  const bands = [
    { label: "Cut (> 0.05m)", min: -Infinity, max: -0.05, area: 0, vol: 0, isCut: true },
    { label: "Fill 0.0 – 0.5m", min: 0.0, max: 0.5, area: 0, vol: 0 },
    { label: "Fill 0.5 – 1.0m", min: 0.5, max: 1.0, area: 0, vol: 0 },
    { label: "Fill 1.0 – 2.0m", min: 1.0, max: 2.0, area: 0, vol: 0 },
    { label: "Fill > 2.0m", min: 2.0, max: Infinity, area: 0, vol: 0 }
  ];

  const cStart = Math.max(0, Math.floor((minX - dem.bounds.minX) / dem.cellSizeX));
  const cEnd = Math.min(dem.width - 1, Math.ceil((maxX - dem.bounds.minX) / dem.cellSizeX));
  const rStart = Math.max(0, Math.floor((dem.bounds.maxY - maxY) / dem.cellSizeY));
  const rEnd = Math.min(dem.height - 1, Math.ceil((dem.bounds.maxY - minY) / dem.cellSizeY));

  const isValid = (v) => Number.isFinite(v) && (dem.noData === null || v !== dem.noData);

  for (let r = rStart; r <= rEnd; r += stride) {
    const y = dem.bounds.maxY - (r + 0.5) * dem.cellSizeY;
    for (let c = cStart; c <= cEnd; c += stride) {
      const x = dem.bounds.minX + (c + 0.5) * dem.cellSizeX;
      if (!pointInPolygon(x, y, polygon)) continue;

      const gz = dem.data[r * dem.width + c];
      if (!isValid(gz)) continue;

      const tz = evaluateTargetRL(x, y, datum, roadLine);
      const diff = tz - gz; // > 0 => Fill needed; < 0 => Cut needed

      validCells++;
      sumGroundZ += gz;
      sumTargetZ += tz;
      if (gz < minGroundZ) minGroundZ = gz;
      if (gz > maxGroundZ) maxGroundZ = gz;

      // 3D terrain surface area approximation using central/forward gradient
      const zRight = c + 1 < dem.width ? dem.data[r * dem.width + (c + 1)] : gz;
      const zDown = r + 1 < dem.height ? dem.data[(r + 1) * dem.width + c] : gz;
      const dzdx = isValid(zRight) ? (zRight - gz) / dem.cellSizeX : 0;
      const dzdy = isValid(zDown) ? (gz - zDown) / dem.cellSizeY : 0;
      surfaceArea3D += sampleArea * Math.sqrt(1 + dzdx * dzdx + dzdy * dzdy);

      if (diff > 0) {
        fillVolume += diff * sampleArea;
        fillCells++;
        sumFillDepth += diff;
        if (diff > maxFillDepth) maxFillDepth = diff;
      } else if (diff < 0) {
        const cutD = -diff;
        cutVolume += cutD * sampleArea;
        if (cutD > maxCutDepth) maxCutDepth = cutD;
      }

      if (diff < -0.05) {
        bands[0].area += sampleArea;
        bands[0].vol += (-diff) * sampleArea;
      } else if (diff >= 0 && diff < 0.5) {
        bands[1].area += sampleArea;
        bands[1].vol += diff * sampleArea;
      } else if (diff >= 0.5 && diff < 1.0) {
        bands[2].area += sampleArea;
        bands[2].vol += diff * sampleArea;
      } else if (diff >= 1.0 && diff < 2.0) {
        bands[3].area += sampleArea;
        bands[3].vol += diff * sampleArea;
      } else if (diff >= 2.0) {
        bands[4].area += sampleArea;
        bands[4].vol += diff * sampleArea;
      }
    }
  }

  if (validCells === 0) return null;

  // Normalize grid sums slightly to match exact geometric polygon area
  const sampledArea = validCells * sampleArea;
  const scaleFactor = sampledArea > 0 ? planarAreaPoly / sampledArea : 1;

  fillVolume *= scaleFactor;
  cutVolume *= scaleFactor;
  surfaceArea3D *= scaleFactor;
  for (const b of bands) {
    b.area *= scaleFactor;
    b.vol *= scaleFactor;
  }

  const netVolume = fillVolume - cutVolume;
  const looseFillVolume = fillVolume * bulkingFactor;
  const truckTrips = Math.ceil(looseFillVolume / Math.max(1, truckCapacity));

  return {
    planarArea: planarAreaPoly,
    surfaceArea3D,
    perimeter,
    fillVolume,
    cutVolume,
    netVolume,
    looseFillVolume,
    truckTrips,
    minGroundZ,
    maxGroundZ,
    meanGroundZ: sumGroundZ / validCells,
    meanTargetZ: sumTargetZ / validCells,
    meanFillDepth: fillCells > 0 ? sumFillDepth / fillCells : 0,
    maxFillDepth,
    maxCutDepth,
    bands
  };
}

/**
 * Samples an elevation cross-section profile along line p1 -> p2.
 */
export function sampleCrossSection(dem, p1, p2, datum, roadLine, samples = 160) {
  if (!dem || !p1 || !p2) return [];
  const totalDist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
  if (totalDist < 0.1) return [];

  const pts = [];
  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    const x = p1.x + t * (p2.x - p1.x);
    const y = p1.y + t * (p2.y - p1.y);
    const groundRL = sampleDEM(dem, x, y);
    const targetRL = evaluateTargetRL(x, y, datum, roadLine);
    pts.push({
      dist: t * totalDist,
      x,
      y,
      groundRL,
      targetRL
    });
  }
  return pts;
}
