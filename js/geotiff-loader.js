import { latLonToUTM } from "./cad-kml-loader.js";
import { sampleDEM } from "./volume-engine.js";

function extractUtmZoneFromGeoKeys(geoKeys) {
  if (!geoKeys) return null;
  const epsg = geoKeys.ProjectedCSTypeGeoKey;
  if (epsg >= 32601 && epsg <= 32660) return epsg - 32600;
  if (epsg >= 32701 && epsg <= 32760) return epsg - 32700;
  return null;
}

export async function loadDemGeoTIFF(file) {
  if (!window.GeoTIFF) {
    throw new Error("GeoTIFF library not loaded yet. Check internet connection or reload.");
  }
  const buf = await file.arrayBuffer();
  const tiff = await window.GeoTIFF.fromArrayBuffer(buf);
  const image = await tiff.getImage();

  const rawW = image.getWidth();
  const rawH = image.getHeight();
  const noData = image.getGDALNoData();
  const geoKeys = image.getGeoKeys ? image.getGeoKeys() : null;
  let utmZone = extractUtmZoneFromGeoKeys(geoKeys);

  let bbox;
  try {
    bbox = image.getBoundingBox(); // [minX, minY, maxX, maxY]
  } catch {
    bbox = [0, 0, rawW * 0.5, rawH * 0.5];
  }

  let [minX, minY, maxX, maxY] = bbox;

  // Detect Geographic Lat/Lon coordinates and convert bounds to UTM meters
  // so area (m2) and volume (m3) math are exact in meters.
  const looksLatLon =
    Math.abs(minX) <= 180 &&
    Math.abs(maxX) <= 180 &&
    Math.abs(minY) <= 90 &&
    Math.abs(maxY) <= 90 &&
    (maxX - minX) < 2 &&
    (maxY - minY) < 2;

  if (looksLatLon) {
    const sw = latLonToUTM(minY, minX, utmZone);
    utmZone = sw.zone;
    const ne = latLonToUTM(maxY, maxX, utmZone);
    minX = sw.easting;
    minY = sw.northing;
    maxX = ne.easting;
    maxY = ne.northing;
  }

  // Cap grid size at ~640px wide/tall for responsive in-browser volume calculations
  const maxDim = 640;
  const scale = Math.min(1, maxDim / Math.max(rawW, rawH));
  const width = Math.max(10, Math.round(rawW * scale));
  const height = Math.max(10, Math.round(rawH * scale));

  const rasters = await image.readRasters({
    width,
    height,
    interleave: false
  });
  const band0 = rasters[0];
  const data = new Float32Array(width * height);

  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < band0.length; i++) {
    const v = band0[i];
    if (!Number.isFinite(v) || (noData !== null && v === noData) || v < -1000 || v > 9000) {
      data[i] = NaN;
    } else {
      data[i] = v;
      if (v < minZ) minZ = v;
      if (v > maxZ) maxZ = v;
    }
  }

  if (!Number.isFinite(minZ)) {
    throw new Error("Could not find valid elevation pixels in DEM GeoTIFF.");
  }

  return {
    width,
    height,
    data,
    bounds: { minX, maxX, minY, maxY },
    cellSizeX: (maxX - minX) / width,
    cellSizeY: (maxY - minY) / height,
    minZ,
    maxZ,
    noData: null,
    utmZone
  };
}

export async function loadOrthoFile(file, fallbackBounds) {
  const lower = file.name.toLowerCase();
  if (lower.endsWith(".tif") || lower.endsWith(".tiff")) {
    if (!window.GeoTIFF) throw new Error("GeoTIFF library unavailable.");
    const buf = await file.arrayBuffer();
    const tiff = await window.GeoTIFF.fromArrayBuffer(buf);
    const image = await tiff.getImage();

    let bounds = fallbackBounds;
    try {
      const [minX, minY, maxX, maxY] = image.getBoundingBox();
      const looksLatLon =
        Math.abs(minX) <= 180 && Math.abs(maxX) <= 180 &&
        Math.abs(minY) <= 90 && Math.abs(maxY) <= 90 &&
        (maxX - minX) < 2;
      if (looksLatLon) {
        const sw = latLonToUTM(minY, minX, fallbackBounds?.utmZone || null);
        const ne = latLonToUTM(maxY, maxX, sw.zone);
        bounds = { minX: sw.easting, minY: sw.northing, maxX: ne.easting, maxY: ne.northing };
      } else {
        bounds = { minX, minY, maxX, maxY };
      }
    } catch {
      bounds = fallbackBounds;
    }

    const rawW = image.getWidth();
    const rawH = image.getHeight();
    const maxDim = 1400;
    const scale = Math.min(1, maxDim / Math.max(rawW, rawH));
    const width = Math.max(10, Math.round(rawW * scale));
    const height = Math.max(10, Math.round(rawH * scale));

    const rgb = await image.readRGB({ width, height, interleave: true });
    const c = document.createElement("canvas");
    c.width = width;
    c.height = height;
    const ctx = c.getContext("2d");
    const imgData = ctx.createImageData(width, height);
    const px = imgData.data;

    const spp = Math.floor(rgb.length / (width * height));
    for (let i = 0, j = 0; i < width * height; i++, j += spp) {
      const p = i * 4;
      px[p] = rgb[j] ?? 0;
      px[p + 1] = rgb[j + 1] ?? rgb[j] ?? 0;
      px[p + 2] = rgb[j + 2] ?? rgb[j] ?? 0;
      px[p + 3] = spp >= 4 ? rgb[j + 3] : 255;
    }
    ctx.putImageData(imgData, 0, 0);
    return { image: c, bounds };
  }

  // Standard PNG / JPG / WebP image aligned to DEM bounds
  const url = URL.createObjectURL(file);
  const img = await new Promise((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("Failed to decode orthomosaic image."));
    el.src = url;
  });
  return { image: img, bounds: fallbackBounds };
}

function projectCoordForDem(x, y, dem) {
  const b = dem.bounds;
  const looksLatLon = Math.abs(x) <= 180 && Math.abs(y) <= 90;
  const demIsProjected = b.minX > 100000 && b.minY > 1000000;
  if (looksLatLon && demIsProjected) {
    const u = latLonToUTM(y, x, dem.utmZone || null);
    return { x: u.easting, y: u.northing };
  }
  return { x, y };
}

export async function loadRoadGeoJSON(file, dem) {
  const text = await file.text();
  const gj = JSON.parse(text);
  const features = gj.features || (gj.geometry ? [gj] : []);
  const roadLine = [];

  for (const feat of features) {
    const g = feat.geometry;
    if (!g) continue;
    let coords = null;
    if (g.type === "LineString") coords = g.coordinates;
    else if (g.type === "MultiLineString") coords = g.coordinates[0];
    if (!coords) continue;

    for (const c of coords) {
      const p = projectCoordForDem(c[0], c[1], dem);
      const demZ = sampleDEM(dem, p.x, p.y);
      const propZ = feat.properties?.RL ?? feat.properties?.ELEV ?? feat.properties?.rl;
      const rl = Number.isFinite(c[2]) ? c[2] : Number.isFinite(Number(propZ)) ? Number(propZ) : (demZ ?? dem.meanZ ?? dem.minZ);
      roadLine.push({ x: p.x, y: p.y, rl });
    }
    break;
  }

  return roadLine;
}

export async function loadContoursGeoJSON(file, dem) {
  const text = await file.text();
  const gj = JSON.parse(text);
  const features = gj.features || [];
  const byLevel = new Map();

  for (const feat of features) {
    const g = feat.geometry;
    if (!g) continue;
    const props = feat.properties || {};
    const rawElev = props.ELEV ?? props.elev ?? props.elevation ?? props.CONTOUR ?? props.RL ?? 0;
    const level = Math.round(Number(rawElev) * 1000) / 1000;
    if (!byLevel.has(level)) {
      byLevel.set(level, {
        level,
        isMajor: Math.abs(level % 2) < 1e-4,
        segments: []
      });
    }
    const segs = byLevel.get(level).segments;

    const pushRing = (ring) => {
      for (let i = 0; i < ring.length - 1; i++) {
        const p1 = projectCoordForDem(ring[i][0], ring[i][1], dem);
        const p2 = projectCoordForDem(ring[i + 1][0], ring[i + 1][1], dem);
        segs.push(p1.x, p1.y, p2.x, p2.y);
      }
    };

    if (g.type === "LineString") pushRing(g.coordinates);
    else if (g.type === "MultiLineString") g.coordinates.forEach(pushRing);
  }

  return Array.from(byLevel.values()).sort((a, b) => a.level - b.level);
}
