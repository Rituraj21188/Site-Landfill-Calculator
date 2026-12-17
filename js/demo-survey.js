/**
 * Generates a realistic 240m x 180m drone survey dataset:
 * - High-res DEM grid (480 x 360 @ 0.5m/cell)
 * - Matching aerial Orthomosaic canvas (960 x 720)
 * - Road centerline alignment with longitudinal RL profile
 * - Preset development parcels for instant demonstration
 */

function fract(x) {
  return x - Math.floor(x);
}

function hash2(ix, iy) {
  return fract(Math.sin(ix * 127.1 + iy * 311.7) * 43758.5453123);
}

function valueNoise(x, y) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);

  const a = hash2(ix, iy);
  const b = hash2(ix + 1, iy);
  const c = hash2(ix, iy + 1);
  const d = hash2(ix + 1, iy + 1);

  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

function fbm(x, y) {
  let v = 0;
  let amp = 0.5;
  let freq = 1;
  for (let i = 0; i < 4; i++) {
    v += amp * valueNoise(x * freq, y * freq);
    freq *= 2.05;
    amp *= 0.5;
  }
  return v;
}

export function roadCenterXAtY(y) {
  // Gentle curved alignment along the western edge
  return 28 + 0.08 * y + 3.5 * Math.sin(y / 55);
}

export function roadCrownRLAtY(y) {
  // Longitudinal road grade from 104.20m (y=0) to 105.40m (y=180)
  return 104.20 + (y / 180) * 1.20;
}

function sampleSiteGroundRL(x, y) {
  const rcX = roadCenterXAtY(y);
  const rcRL = roadCrownRLAtY(y);
  const distToRoad = Math.abs(x - rcX);

  // Base undulating natural terrain (low-lying plot east of highway)
  const n1 = fbm(x * 0.022 + 3.1, y * 0.022 + 1.7);
  const n2 = fbm(x * 0.075 + 9.4, y * 0.075 + 5.2);

  let naturalZ = 101.6 + (n1 - 0.45) * 2.6 + (n2 - 0.5) * 0.55;

  // Gentle eastern rise near x > 195
  if (x > 180) {
    naturalZ += Math.pow((x - 180) / 60, 1.5) * 2.1;
  }

  // Low marshy depression pocket around (130, 88)
  const dBasin = Math.hypot((x - 130) / 38, (y - 88) / 30);
  if (dBasin < 1.35) {
    naturalZ -= 1.85 * Math.exp(-dBasin * dBasin * 2.2);
  }

  // Secondary shallow swale around (102, 136)
  const dSwale = Math.hypot((x - 102) / 28, (y - 136) / 22);
  if (dSwale < 1.3) {
    naturalZ -= 1.05 * Math.exp(-dSwale * dSwale * 2.0);
  }

  // Existing spoil bund / high mound around (178, 126) -> demonstrates Cut volume too
  const dMound = Math.hypot((x - 178) / 18, (y - 126) / 16);
  if (dMound < 1.5) {
    naturalZ += 3.35 * Math.exp(-dMound * dMound * 2.4);
  }

  // Road prism & embankment blending
  const halfRoad = 5.5;
  const halfShoulder = 8.0;
  const toeWidth = 17.5;

  if (distToRoad <= halfRoad) {
    // Camber cross-fall 2.5% from crown
    return rcRL - distToRoad * 0.025;
  }
  if (distToRoad <= halfShoulder) {
    const t = (distToRoad - halfRoad) / (halfShoulder - halfRoad);
    return (rcRL - halfRoad * 0.025) - t * 0.22;
  }
  if (distToRoad < toeWidth) {
    const shoulderRL = (rcRL - halfRoad * 0.025) - 0.22;
    const t = (distToRoad - halfShoulder) / (toeWidth - halfShoulder);
    const smoothT = t * t * (3 - 2 * t);
    return shoulderRL * (1 - smoothT) + naturalZ * smoothT;
  }

  return naturalZ;
}

export function createDemoSurvey() {
  const minX = 0;
  const maxX = 240;
  const minY = 0;
  const maxY = 180;
  const width = 480;
  const height = 360;
  const cellSizeX = (maxX - minX) / width;   // 0.5m
  const cellSizeY = (maxY - minY) / height;  // 0.5m

  const data = new Float32Array(width * height);
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (let r = 0; r < height; r++) {
    const y = maxY - (r + 0.5) * cellSizeY;
    for (let c = 0; c < width; c++) {
      const x = minX + (c + 0.5) * cellSizeX;
      const z = sampleSiteGroundRL(x, y);
      data[r * width + c] = z;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
  }

  // Generate 960x720 aerial Orthomosaic Canvas
  const orthoW = 960;
  const orthoH = 720;
  const orthoCanvas = document.createElement("canvas");
  orthoCanvas.width = orthoW;
  orthoCanvas.height = orthoH;
  const ctx = orthoCanvas.getContext("2d");
  const imgData = ctx.createImageData(orthoW, orthoH);
  const px = imgData.data;

  for (let r = 0; r < orthoH; r++) {
    const y = maxY - ((r + 0.5) / orthoH) * (maxY - minY);
    const rcX = roadCenterXAtY(y);
    for (let c = 0; c < orthoW; c++) {
      const x = minX + ((c + 0.5) / orthoW) * (maxX - minX);
      const idx = (r * orthoW + c) * 4;

      // Sample DEM cell for elevation-based ground shading
      const demC = Math.min(width - 1, Math.floor((x - minX) / cellSizeX));
      const demR = Math.min(height - 1, Math.floor((maxY - y) / cellSizeY));
      const z = data[demR * width + demC];
      const dzdx = demC < width - 1 ? data[demR * width + demC + 1] - z : 0;
      const dzdy = demR < height - 1 ? z - data[(demR + 1) * width + demC] : 0;
      const shade = 1 + Math.max(-0.22, Math.min(0.22, (-dzdx * 0.6 + dzdy * 0.6)));

      const micro = fbm(x * 0.45, y * 0.45);
      const patch = fbm(x * 0.08 + 12, y * 0.08 + 4);
      const distRoad = Math.abs(x - rcX);

      let R, G, B;

      if (distRoad <= 5.4) {
        // Asphalt carriageway
        const grain = (hash2(c, r) - 0.5) * 14;
        R = 56 + grain;
        G = 60 + grain;
        B = 67 + grain;

        // Center dashed yellow line
        if (distRoad < 0.28 && (Math.floor(y / 3.5) % 2 === 0)) {
          R = 232; G = 186; B = 48;
        } else if (distRoad > 4.8 && distRoad < 5.1) {
          // Edge white marking
          R = 228; G = 232; B = 236;
        }
      } else if (distRoad <= 8.0) {
        // Gravel shoulder
        const g = (micro - 0.5) * 28;
        R = 138 + g;
        G = 126 + g;
        B = 104 + g;
      } else if (distRoad <= 16.5) {
        // Embankment grass & riprap
        const g = (micro - 0.5) * 24;
        R = 88 + g;
        G = 112 + g;
        B = 68 + g;
      } else if (z < 100.45) {
        // Waterlogged / dark silt pocket in lowest basin
        const depth = Math.min(1, (100.45 - z) / 0.7);
        R = 46 * (1 - depth * 0.35) + micro * 18;
        G = 78 * (1 - depth * 0.2) + micro * 18;
        B = 82 + depth * 35 + micro * 14;
      } else if (z > 103.85 && x > 145 && x < 210 && y > 100 && y < 155) {
        // Bare excavated spoil mound (reddish lateritic soil)
        R = 148 + (micro - 0.5) * 32;
        G = 106 + (micro - 0.5) * 24;
        B = 72 + (micro - 0.5) * 18;
      } else {
        // Natural scrub / grass / fallow soil
        const veg = patch;
        R = (76 + veg * 42 + (micro - 0.5) * 26) * shade;
        G = (104 + veg * 32 + (micro - 0.5) * 24) * shade;
        B = (58 + veg * 18 + (micro - 0.5) * 18) * shade;
      }

      px[idx] = Math.max(0, Math.min(255, R));
      px[idx + 1] = Math.max(0, Math.min(255, G));
      px[idx + 2] = Math.max(0, Math.min(255, B));
      px[idx + 3] = 255;
    }
  }
  ctx.putImageData(imgData, 0, 0);

  // Add subtle survey boundary lines & tree canopies on ortho for realism
  ctx.strokeStyle = "rgba(255, 255, 255, 0.28)";
  ctx.lineWidth = 1.5;
  ctx.setLineDash([6, 6]);
  ctx.strokeRect((52 / maxX) * orthoW, (1 - 165 / maxY) * orthoH, ((215 - 52) / maxX) * orthoW, ((165 - 15) / maxY) * orthoH);
  ctx.setLineDash([]);

  // Scattered tree clusters near perimeter
  const trees = [
    [212, 152, 5.5], [220, 144, 4.2], [218, 32, 6.0], [204, 24, 4.6],
    [60, 168, 4.8], [72, 170, 3.8], [148, 168, 5.0], [160, 166, 4.0]
  ];
  for (const [tx, ty, rad] of trees) {
    const cx = (tx / maxX) * orthoW;
    const cy = (1 - ty / maxY) * orthoH;
    const pr = (rad / maxX) * orthoW;
    ctx.fillStyle = "rgba(10, 18, 12, 0.35)";
    ctx.beginPath();
    ctx.arc(cx + pr * 0.45, cy + pr * 0.45, pr * 0.95, 0, Math.PI * 2);
    ctx.fill();

    const grad = ctx.createRadialGradient(cx - pr * 0.25, cy - pr * 0.25, pr * 0.1, cx, cy, pr);
    grad.addColorStop(0, "#4f7a38");
    grad.addColorStop(1, "#2a471f");
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, pr, 0, Math.PI * 2);
    ctx.fill();
  }

  // Road centerline polyline points every 15m
  const roadLine = [];
  for (let y = 0; y <= maxY; y += 15) {
    roadLine.push({
      x: roadCenterXAtY(y),
      y,
      rl: Math.round(roadCrownRLAtY(y) * 100) / 100,
      chainage: `0+${String(y).padStart(3, "0")}`
    });
  }

  const presets = {
    plotA: {
      name: "Plot A — Commercial Yard",
      mode: "road",
      roadOffset: 0.30,
      followRoadProfile: true,
      polygon: [
        { x: 56, y: 38 },
        { x: 146, y: 38 },
        { x: 152, y: 112 },
        { x: 64, y: 112 }
      ],
      section: [{ x: 18, y: 78 }, { x: 180, y: 78 }]
    },
    plotB: {
      name: "Plot B — Low Basin Reclamation",
      mode: "contour",
      targetRL: 103.50,
      polygon: [
        { x: 88, y: 52 },
        { x: 175, y: 52 },
        { x: 175, y: 132 },
        { x: 88, y: 132 }
      ],
      section: [{ x: 20, y: 92 }, { x: 215, y: 92 }]
    },
    plotC: {
      name: "Plot C — Full Road-Front Parcel",
      mode: "road",
      roadOffset: 0.00,
      followRoadProfile: true,
      polygon: [
        { x: 52, y: 18 },
        { x: 208, y: 18 },
        { x: 208, y: 158 },
        { x: 62, y: 158 }
      ],
      section: [{ x: 18, y: 118 }, { x: 220, y: 118 }]
    }
  };

  return {
    name: "Demo Drone Survey — Highway Adjacent Plot",
    isDemo: true,
    coordUnit: "m",
    dem: {
      width,
      height,
      data,
      bounds: { minX, maxX, minY, maxY },
      cellSizeX,
      cellSizeY,
      minZ,
      maxZ,
      noData: null
    },
    ortho: {
      image: orthoCanvas,
      bounds: { minX, maxX, minY, maxY }
    },
    roadLine,
    customContours: null,
    presets
  };
}
