/**
 * Marching-squares contour extraction from a regular North-up DEM grid.
 * Row 0 corresponds to bounds.maxY (North); Row height-1 to bounds.minY (South).
 */

export function extractContours(dem, interval = 0.5) {
  const { width, height, data, minZ, maxZ, cellSizeX, cellSizeY, bounds, noData } = dem;
  const levels = [];

  const startLevel = Math.ceil(minZ / interval) * interval;
  const endLevel = Math.floor(maxZ / interval) * interval;
  const majorStep = interval <= 0.25 ? 1.0 : interval <= 0.5 ? 2.0 : interval <= 1.0 ? 5.0 : 10.0;

  for (let z = startLevel; z <= endLevel + 1e-6; z += interval) {
    const level = Math.round(z * 1000) / 1000;
    const isMajor = Math.abs((level / majorStep) - Math.round(level / majorStep)) < 1e-4;
    levels.push({ level, isMajor, segments: [] });
  }

  const isValid = (v) => Number.isFinite(v) && (noData === null || v !== noData);

  const interp = (x1, y1, v1, x2, y2, v2, target) => {
    const denom = v2 - v1;
    const t = Math.abs(denom) < 1e-9 ? 0.5 : (target - v1) / denom;
    return [x1 + t * (x2 - x1), y1 + t * (y2 - y1)];
  };

  const stride = width * height > 600000 ? 2 : 1;

  for (const grp of levels) {
    const target = grp.level;
    const segs = grp.segments;

    for (let r = 0; r < height - stride; r += stride) {
      for (let c = 0; c < width - stride; c += stride) {
        const v00 = data[r * width + c];
        const v10 = data[r * width + (c + stride)];
        const v11 = data[(r + stride) * width + (c + stride)];
        const v01 = data[(r + stride) * width + c];

        if (!isValid(v00) || !isValid(v10) || !isValid(v11) || !isValid(v01)) continue;

        const cMin = Math.min(v00, v10, v11, v01);
        const cMax = Math.max(v00, v10, v11, v01);
        if (target < cMin || target > cMax) continue;

        let idx = 0;
        if (v00 >= target) idx |= 8;
        if (v10 >= target) idx |= 4;
        if (v11 >= target) idx |= 2;
        if (v01 >= target) idx |= 1;
        if (idx === 0 || idx === 15) continue;

        const x0 = bounds.minX + (c + 0.5) * cellSizeX;
        const x1 = bounds.minX + (c + stride + 0.5) * cellSizeX;
        const y0 = bounds.maxY - (r + 0.5) * cellSizeY;
        const y1 = bounds.maxY - (r + stride + 0.5) * cellSizeY;

        const edgePt = (e) => {
          if (e === 0) return interp(x0, y0, v00, x1, y0, v10, target);
          if (e === 1) return interp(x1, y0, v10, x1, y1, v11, target);
          if (e === 2) return interp(x0, y1, v01, x1, y1, v11, target);
          return interp(x0, y0, v00, x0, y1, v01, target);
        };

        const addSeg = (eA, eB) => {
          const pA = edgePt(eA);
          const pB = edgePt(eB);
          segs.push(pA[0], pA[1], pB[0], pB[1]);
        };

        switch (idx) {
          case 1: case 14: addSeg(3, 2); break;
          case 2: case 13: addSeg(1, 2); break;
          case 3: case 12: addSeg(3, 1); break;
          case 4: case 11: addSeg(0, 1); break;
          case 5: {
            const center = 0.25 * (v00 + v10 + v11 + v01);
            if (center >= target) { addSeg(0, 3); addSeg(1, 2); }
            else { addSeg(0, 1); addSeg(3, 2); }
            break;
          }
          case 6: case 9: addSeg(0, 2); break;
          case 7: case 8: addSeg(0, 3); break;
          case 10: {
            const center = 0.25 * (v00 + v10 + v11 + v01);
            if (center >= target) { addSeg(0, 1); addSeg(3, 2); }
            else { addSeg(0, 3); addSeg(1, 2); }
            break;
          }
        }
      }
    }
  }

  return levels;
}
