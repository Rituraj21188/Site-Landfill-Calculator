import { sampleDEM } from "./volume-engine.js";

/**
 * Loads the converted Bogibeel Drone Survey dataset (EPSG:32646 UTM 46N)
 * from ./data/ for instant GitHub Pages & local rendering.
 */
export async function loadBogibeelSurvey() {
  const [metaRes, dtmRes, boundaryRes, roadRes, contoursRes, orthoImg] = await Promise.all([
    fetch("./data/bogibeel_meta.json"),
    fetch("./data/bogibeel_dtm.bin"),
    fetch("./data/bogibeel_boundary.geojson"),
    fetch("./data/bogibeel_road.geojson"),
    fetch("./data/bogibeel_contours.geojson"),
    new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("Failed to load bogibeel_ortho.webp"));
      img.src = "./data/bogibeel_ortho.webp";
    })
  ]);

  if (!metaRes.ok || !dtmRes.ok) {
    throw new Error("Could not fetch Bogibeel DEM assets from ./data/");
  }

  const meta = await metaRes.json();
  const dtmBuf = await dtmRes.arrayBuffer();
  const data = new Float32Array(dtmBuf);

  const dem = {
    width: meta.width,
    height: meta.height,
    data,
    bounds: meta.bounds,
    cellSizeX: meta.cellSizeX,
    cellSizeY: meta.cellSizeY,
    minZ: meta.minZ,
    maxZ: meta.maxZ,
    meanZ: meta.meanZ,
    noData: null,
    utmZone: meta.utmZone || 46
  };

  // Parse Boundary.geojson (MultiPolygon / Polygon)
  let boundaryPoly = [];
  if (boundaryRes.ok) {
    const bj = await boundaryRes.json();
    const feat = bj.features?.[0];
    if (feat?.geometry?.type === "MultiPolygon") {
      const ring = feat.geometry.coordinates[0][0];
      boundaryPoly = ring.slice(0, -1).map((c) => ({ x: c[0], y: c[1] }));
    } else if (feat?.geometry?.type === "Polygon") {
      const ring = feat.geometry.coordinates[0];
      boundaryPoly = ring.slice(0, -1).map((c) => ({ x: c[0], y: c[1] }));
    }
  }

  // Parse Road.geojson (2 MultiLineString/LineString features) & sample DTM RL
  const roadSegments = [];
  const roadLine = [];
  if (roadRes.ok) {
    const rj = await roadRes.json();
    for (const feat of rj.features || []) {
      const g = feat.geometry;
      if (!g) continue;
      const parts = g.type === "MultiLineString" ? g.coordinates : g.type === "LineString" ? [g.coordinates] : [];
      for (const part of parts) {
        const seg = [];
        for (const c of part) {
          const z = sampleDEM(dem, c[0], c[1]);
          const pt = {
            x: c[0],
            y: c[1],
            rl: z !== null ? Math.round(z * 100) / 100 : 100.0
          };
          seg.push(pt);
          roadLine.push(pt);
        }
        if (seg.length >= 2) roadSegments.push(seg);
      }
    }
  }

  // Parse simplified Contour.geojson
  let customContours = null;
  if (contoursRes.ok) {
    const cj = await contoursRes.json();
    const byLevel = new Map();
    for (const feat of cj.features || []) {
      const elev = Math.round(Number(feat.properties?.ELEV ?? 0) * 1000) / 1000;
      if (!byLevel.has(elev)) {
        byLevel.set(elev, {
          level: elev,
          isMajor: Math.abs(elev % 5) < 1e-4 || Math.abs(elev % 2) < 1e-4,
          segments: []
        });
      }
      const segs = byLevel.get(elev).segments;
      const g = feat.geometry;
      if (g?.type === "LineString") {
        const coords = g.coordinates;
        for (let i = 0; i < coords.length - 1; i++) {
          segs.push(coords[i][0], coords[i][1], coords[i + 1][0], coords[i + 1][1]);
        }
      } else if (g?.type === "MultiLineString") {
        for (const line of g.coordinates) {
          for (let i = 0; i < line.length - 1; i++) {
            segs.push(line[i][0], line[i][1], line[i + 1][0], line[i + 1][1]);
          }
        }
      }
    }
    customContours = Array.from(byLevel.values()).sort((a, b) => a.level - b.level);
  }

  // Build Bogibeel presets
  const presets = {
    plotA: {
      name: "Bogibeel Full Site Boundary (Road +0.30m)",
      mode: "road",
      roadOffset: 0.30,
      followRoadProfile: true,
      polygon: boundaryPoly,
      section: [
        { x: 667200, y: 3038150 },
        { x: 667640, y: 3038050 }
      ]
    },
    plotB: {
      name: "Bogibeel North Zone (Target RL 100.00m)",
      mode: "contour",
      targetRL: 100.00,
      polygon: [
        { x: 667365, y: 3038480 },
        { x: 667625, y: 3038480 },
        { x: 667565, y: 3038710 },
        { x: 667360, y: 3038750 }
      ],
      section: [
        { x: 667330, y: 3038600 },
        { x: 667650, y: 3038600 }
      ]
    },
    plotC: {
      name: "Bogibeel South Road-Front Zone (Flush w/ Road)",
      mode: "road",
      roadOffset: 0.00,
      followRoadProfile: true,
      polygon: [
        { x: 667230, y: 3038020 },
        { x: 667480, y: 3038060 },
        { x: 667560, y: 3038300 },
        { x: 667380, y: 3038320 }
      ],
      section: [
        { x: 667180, y: 3038180 },
        { x: 667620, y: 3038180 }
      ]
    }
  };

  return {
    name: "Bogibeel Site Survey (UTM 46N • EPSG:32646)",
    isDemo: false,
    isBogibeel: true,
    coordUnit: "m",
    dem,
    ortho: {
      image: orthoImg,
      bounds: meta.bounds
    },
    roadLine,
    roadSegments,
    customContours,
    presets
  };
}
