# TerraFill — Drone Survey Landfilling & Earthwork Volume Calculator

A 100% static, browser-based **GIS & Civil Engineering Web UI** ready for **GitHub Pages** (zero backend server required). Designed to demonstrate and compute **landfilling (cut/fill) volumes**, **road-height RL comparisons**, **contour elevations**, **AutoCAD drawing overlays**, and **KML area surveys** directly over drone-captured **Orthomosaic + DEM + Contours**.

---

## Key Features

- **Built-in Demo Site Survey**: Loads immediately with a 240m × 180m drone survey (0.5 m DEM grid, aerial orthomosaic, road centerline with longitudinal RL profile, contours, and 3 preset plots).
- **Mark Area in Web UI**:
  - Draw custom **Polygons** or **Rectangles**, drag corner vertices to reshape, and save multiple zones for comparison.
- **3 Landfilling Volume Datum Modes**:
  1. **From Road Height (RL + Offset)**: Automatically tracks nearest road crown RL along the road alignment (or click on the road to sample Road RL) + adjustable fill offset (`0.0m`, `+0.30m`, `+0.60m`, `+1.00m`, or custom).
  2. **By Target / Contour RL**: Set any uniform RL, pick a contour/point directly on the map, or snap to a contour elevation.
  3. **Sloped Grade Plane**: Define Start RL → End RL along the road plus drainage cross-slope (`%`).
- **Full Engineering Measurements**:
  - Land Fill Volume ($m^3$), Cut Volume ($m^3$), Net Fill Balance ($m^3$)
  - Planar Area ($m^2$, Acres, Hectares, Sq. Ft.), 3D Terrain Surface Area ($m^2$), Perimeter ($m$)
  - Min / Max / Mean Ground RL, Mean Design RL, Mean & Max Fill/Cut Depth
  - Loose Borrow Volume (with compaction/bulking factor) & Estimated Dumper Trips
  - Depth-Band Breakdown Table (`0–0.5m`, `0.5–1.0m`, `1.0–2.0m`, `>2.0m`, `Cut`)
  - Live **Cross-Section Profile** & Interactive **3D Terrain + Fill Plane Viewer**
- **AutoCAD Drawing Overlay (`.dxf` / `.svg` / `.png`)**:
  - Upload ASCII `.dxf` drawings directly over your drone survey, adjust scale/unit (`m`, `mm`, `cm`, `ft`), rotate, drag to position (`Move CAD`), and convert closed CAD polylines directly into Fill Areas.
- **Custom `.KML` Area Survey Upload**:
  - Upload Google Earth `.kml` polygons (auto-projected WGS84 → UTM when paired with UTM GeoTIFFs, or metric-fitted on local demos) and compute landfill volume per KML placemark.
- **Bring Your Own Drone Data**:
  - Load local **DEM GeoTIFF (`.tif`)**, **Orthomosaic (`.tif` / `.png` / `.jpg`)**, **Contours (`.geojson`)**, and **Road Alignment (`.geojson`)** 100% client-side.
- **Reports**: Export **PDF / Printable Engineering Report**, **CSV**, and **GeoJSON**.

---

## Run Locally

Because ES modules require HTTP, start any static file server inside this folder:

```bash
python -m http.server 8090
```

Then open `http://localhost:8090`.

---

## Publish to GitHub Pages

```bash
git init
git add .
git commit -m "Initial TerraFill drone landfilling volume Web UI"
git branch -M main
git remote add origin https://github.com/<your-username>/<your-repo>.git
git push -u origin main
```

In your GitHub repository: **Settings → Pages → Build and deployment → Source: GitHub Actions**. The included `.github/workflows/deploy.yml` publishes the site automatically.
