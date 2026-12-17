import { sampleDEM } from "./volume-engine.js";
import { latLonToUTM } from "./cad-kml-loader.js";

/**
 * Loads the converted Bogibeel Drone Survey dataset (EPSG:32646 UTM 46N + EPSG:4326 WGS84)
 * from ./data/ for MapLibre Hybrid Satellite + exact metric volume calculations.
 */
export async function loadBogibeelSurvey() {
  const [metaRes, dtmRes, boundaryRes, roadRes, contoursRes] = await Promise.all([
    fetch("./data/bogibeel_meta.json"),
    fetch("./data/bogibeel_dtm.bin"),
    fetch("./data/bogibeel_boundary_4326.geojson"),
    fetch("./data/bogibeel_road_4326.geojson"),
    fetch("./data/bogibeel_contours_4326.geojson")
  ]);

  if (!metaRes.ok || !dtmRes.ok) {
    throw new Error("Could not fetch Bogibeel DEM assets from ./data/");
  }

  const meta = await metaRes.json();
  const dtmBuf = await dtmRes.arrayBuffer();
  const data = new Float32Array(dtmBuf);
  const utmZone = meta.utmZone || 46;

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
    utmZone
  };

  // Parse Boundary (WGS84 -> UTM meters)
  let boundaryPoly = [];
  let boundaryGeoJSON = null;
  if (boundaryRes.ok) {
    boundaryGeoJSON = await boundaryRes.json();
    const feat = boundaryGeoJSON.features?.[0];
    const ring = feat?.geometry?.type === "MultiPolygon"
      ? feat.geometry.coordinates[0][0]
      : feat?.geometry?.type === "Polygon"
      ? feat.geometry.coordinates[0]
      : null;
    if (ring) {
      boundaryPoly = ring.slice(0, -1).map(([lon, lat]) => {
        const u = latLonToUTM(lat, lon, utmZone);
        return { x: u.easting, y: u.northing };
      });
    }
  }

  // Parse Road (WGS84 -> UTM meters + sample DTM RL)
  const roadSegments = [];
  const roadLine = [];
  let roadGeoJSON = null;
  if (roadRes.ok) {
    roadGeoJSON = await roadRes.json();
    for (const feat of roadGeoJSON.features || []) {
      const g = feat.geometry;
      if (!g) continue;
      const parts = g.type === "MultiLineString" ? g.coordinates : g.type === "LineString" ? [g.coordinates] : [];
      for (const part of parts) {
        const seg = [];
        for (const [lon, lat] of part) {
          const u = latLonToUTM(lat, lon, utmZone);
          const z = sampleDEM(dem, u.easting, u.northing);
          const pt = {
            x: u.easting,
            y: u.northing,
            lon,
            lat,
            rl: z !== null ? Math.round(z * 100) / 100 : 100.0
          };
          seg.push(pt);
          roadLine.push(pt);
        }
        if (seg.length >= 2) roadSegments.push(seg);
      }
    }
  }

  const contoursGeoJSON = contoursRes.ok ? await contoursRes.json() : null;

  const presets = {
    plotA: {
      name: "Full Site Boundary (Road +0.30m)",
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
      name: "North Basin (Target RL 100.00m)",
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
      name: "South Road-Front (Flush w/ Road)",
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
    name: "Bogibeel Site Survey",
    isBogibeel: true,
    utmZone,
    dem,
    ortho: {
      tilesUrl: "./data/ortho_tiles/{z}/{x}/{y}.webp",
      tileBounds: [94.688102, 27.453198, 94.699585, 27.463246],
      minzoom: 15,
      maxzoom: 20,
      bounds: meta.bounds,
      wgs84Corners: meta.wgs84Corners,
      wgs84Center: meta.wgs84Center
    },
    roadLine,
    roadSegments,
    roadGeoJSON,
    boundaryGeoJSON,
    contoursGeoJSON,
    presets
  };
}
