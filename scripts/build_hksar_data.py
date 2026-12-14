#!/usr/bin/env python3
"""
Builds static HKSAR geospatial assets for the HK Scout Hike Planner from official Open Data:
1. public/data/ib20000.pmtiles — All 18 LandsD 1:20,000 iB20000 GeoTIFF sheets warped to EPSG:3857
   and packed as 512x512 WebP tiles (z10..z16, ~1.1 m/px native 500-DPI resolution).
2. public/data/dtm/{tx}_{ty}.png — LandsD 5m Digital Terrain Model (DTM) encoded into 4km x 4km
   (800x800 px) lossless 16-bit Terrain-RGB PNG tiles (0.1 m vertical precision).
3. public/data/shards/{tx}_{ty}.json + shards_index.json — Topologically noded routing graph
   (AFCD Country Trails + LandsD iB20000 footpaths/walkways/bridges/minor roads + OSM footpaths),
   iB20000 20m vector contour lines, and neighboring Scout map features.
"""

import io
import json
import math
import os
import subprocess
import sys
import time
import urllib.parse
import urllib.request
from collections import defaultdict

import numpy as np
from osgeo import gdal, ogr, osr
from PIL import Image
from pmtiles.tile import Compression, TileType, zxy_to_tileid
from pmtiles.writer import Writer as PMTilesWriter
from pyproj import Transformer
from shapely.geometry import LineString, Point
from shapely.strtree import STRtree

gdal.UseExceptions()
ogr.UseExceptions()

RAW_DIR = "/tmp/hksar_raw"
OUT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "public", "data"))

HK80_ORIGIN_E = 796000
HK80_ORIGIN_N = 796000
TILE_SIZE_M = 4000
DTM_PX = 800  # 800 * 5m = 4000m


def build_dtm_tiles():
    print("[1/3] Building 5m DTM Terrain-RGB 4km x 4km PNG tiles...", flush=True)
    t0 = time.time()
    asc_path = os.path.join(RAW_DIR, "dtm", "Whole_HK_DTM_5m.asc")
    dtm_out = os.path.join(OUT_DIR, "dtm")
    os.makedirs(dtm_out, exist_ok=True)

    ds = gdal.Open(asc_path, gdal.GA_ReadOnly)
    gt = ds.GetGeoTransform()  # (x_min, dx, 0, y_max, 0, -dy)
    band = ds.GetRasterBand(1)
    nodata = band.GetNoDataValue()
    arr = band.ReadAsArray().astype(np.float32)
    nrows, ncols = arr.shape
    x_min = gt[0]
    dx = gt[1]
    y_max = gt[3]
    dy = abs(gt[5])

    valid_tiles = []
    # HK80 coverage: tx 0..18 (796k..872k), ty 0..14 (796k..852k)
    for tx in range(0, 19):
        for ty in range(0, 15):
            west_e = HK80_ORIGIN_E + tx * TILE_SIZE_M
            north_n = HK80_ORIGIN_N + (ty + 1) * TILE_SIZE_M

            # Sample centers of 800x800 5m cells
            col_idx = np.round((west_e + 2.5 + np.arange(DTM_PX) * 5.0 - (x_min + 2.5)) / dx).astype(np.int32)
            row_idx = np.round(((y_max - 2.5) - (north_n - 2.5 - np.arange(DTM_PX) * 5.0)) / dy).astype(np.int32)

            in_c = (col_idx >= 0) & (col_idx < ncols)
            in_r = (row_idx >= 0) & (row_idx < nrows)
            if not np.any(in_c) or not np.any(in_r):
                continue

            sub = np.full((DTM_PX, DTM_PX), -9999.0, dtype=np.float32)
            r_valid = np.where(in_r)[0]
            c_valid = np.where(in_c)[0]
            sub[np.ix_(r_valid, c_valid)] = arr[np.ix_(row_idx[r_valid], col_idx[c_valid])]

            mask = (sub > -500.0) & (sub != nodata)
            if not np.any(mask):
                continue

            encoded = np.clip(np.round((sub + 100.0) * 10.0), 0, 65535).astype(np.uint16)
            rgba = np.zeros((DTM_PX, DTM_PX, 4), dtype=np.uint8)
            rgba[..., 0] = (encoded >> 8) & 0xFF
            rgba[..., 1] = encoded & 0xFF
            rgba[..., 3] = np.where(mask, 255, 0).astype(np.uint8)

            key = f"{tx}_{ty}"
            Image.fromarray(rgba, mode="RGBA").save(
                os.path.join(dtm_out, f"{key}.png"), format="PNG", compress_level=6
            )
            valid_tiles.append(key)

    print(f"  -> Wrote {len(valid_tiles)} DTM tiles in {time.time() - t0:.1f}s", flush=True)
    return valid_tiles


def fetch_osm_hiking_supplement():
    """Fetches OSM hiking paths/tracks/steps in HK as supplementary missing-link connectors."""
    cache_path = os.path.join(RAW_DIR, "osm_hk_paths.json")
    if os.path.exists(cache_path) and os.path.getsize(cache_path) > 50000:
        try:
            with open(cache_path, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            pass

    query = """
    [out:json][timeout:45];
    (
      way["highway"~"^(path|footway|steps|track)$"]["sac_scale"](22.14,113.82,22.56,114.45);
      way["highway"="path"](22.14,113.82,22.56,114.45);
      way["highway"="track"](22.14,113.82,22.56,114.45);
    );
    out geom;
    """
    try:
        print("  Fetching OpenStreetMap HK trail supplement from Overpass API...", flush=True)
        data = urllib.parse.urlencode({"data": query}).encode("utf-8")
        req = urllib.request.Request(
            "https://overpass-api.de/api/interpreter",
            data=data,
            headers={"User-Agent": "HKScoutHikePlanner/1.0"},
        )
        with urllib.request.urlopen(req, timeout=50) as resp:
            parsed = json.loads(resp.read().decode("utf-8"))
            with open(cache_path, "w", encoding="utf-8") as f:
                json.dump(parsed, f)
            print(f"  -> Retrieved {len(parsed.get('elements', []))} OSM path ways", flush=True)
            return parsed
    except Exception as e:
        print(f"  -> Overpass supplement skipped ({e}); proceeding with LandsD + AFCD", flush=True)
        return {"elements": []}


def extract_lines_2d(ogr_geom):
    """Extracts 2D coordinate lists [(e, n), ...] from OGR LineString or MultiLineString."""
    if ogr_geom is None:
        return []
    gname = ogr_geom.GetGeometryName()
    out = []
    if gname in ("LINESTRING", "LINEARRING"):
        pts = [(ogr_geom.GetX(i), ogr_geom.GetY(i)) for i in range(ogr_geom.GetPointCount())]
        if len(pts) >= 2:
            out.append(pts)
    elif gname in ("MULTILINESTRING", "GEOMETRYCOLLECTION"):
        for k in range(ogr_geom.GetGeometryCount()):
            out.extend(extract_lines_2d(ogr_geom.GetGeometryRef(k)))
    return out


def build_vector_shards():
    print("[2/3] Extracting iB20000 contours, map features & building noded trail graph...", flush=True)
    t0 = time.time()
    shards_out = os.path.join(OUT_DIR, "shards")
    os.makedirs(shards_out, exist_ok=True)

    gdb_path = os.path.join(RAW_DIR, "fgdb", "20261030", "iB20000.gdb")
    ds = ogr.Open(gdb_path, 0)

    shard_contours = defaultdict(list)
    shard_points = defaultdict(list)
    shard_lines = defaultdict(list)

    def shards_for_bbox(min_e, min_n, max_e, max_n):
        tx0 = int(math.floor((min_e - HK80_ORIGIN_E) / TILE_SIZE_M))
        tx1 = int(math.floor((max_e - HK80_ORIGIN_E) / TILE_SIZE_M))
        ty0 = int(math.floor((min_n - HK80_ORIGIN_N) / TILE_SIZE_M))
        ty1 = int(math.floor((max_n - HK80_ORIGIN_N) / TILE_SIZE_M))
        for tx in range(max(0, tx0), min(18, tx1) + 1):
            for ty in range(max(0, ty0), min(14, ty1) + 1):
                yield f"{tx}_{ty}"

    # 1. Contours (ELEVLINE)
    lyr_elev = ds.GetLayerByName("ELEVLINE")
    c_count = 0
    for feat in lyr_elev:
        h = feat.GetField("HEIGHT")
        if h is None:
            continue
        elev = int(round(float(h)))
        if elev <= 0 or elev % 20 != 0:
            continue
        for pts in extract_lines_2d(feat.GetGeometryRef()):
            ls = LineString(pts).simplify(1.2, preserve_topology=False)
            coords = [[round(x, 1), round(y, 1)] for x, y in ls.coords]
            if len(coords) < 2:
                continue
            minx, miny, maxx, maxy = ls.bounds
            rec = {"elev": elev, "pts": coords}
            for sk in shards_for_bbox(minx, miny, maxx, maxy):
                shard_contours[sk].append(rec)
            c_count += 1
    print(f"  -> Indexed {c_count} iB20000 20m contour lines", flush=True)

    # 2. Elevation symbols (Trig stations & Spot heights)
    lyr_esym = ds.GetLayerByName("ELEVSYMBOL")
    for feat in lyr_esym:
        cls = feat.GetField("CLASS")
        typ = feat.GetField("TYPE")
        h = feat.GetField("HEIGHT")
        g = feat.GetGeometryRef()
        if g is None:
            continue
        e, n = round(g.GetX(0), 1), round(g.GetY(0), 1)
        kind = "trig" if (cls == "SVM" or typ == "TRG") else "spot_height"
        lbl = str(int(round(float(h)))) if h is not None else None
        rec = {"kind": kind, "e": e, "n": n}
        if lbl:
            rec["label"] = lbl
        for sk in shards_for_bbox(e, n, e, n):
            shard_points[sk].append(rec)

    # 3. Facility symbols (Pavilions/viewpoints, campsites)
    lyr_faci = ds.GetLayerByName("FACISYMBOL")
    for feat in lyr_faci:
        cls = feat.GetField("CLASS")
        typ = feat.GetField("TYPE")
        g = feat.GetGeometryRef()
        if g is None:
            continue
        e, n = round(g.GetX(0), 1), round(g.GetY(0), 1)
        kind = None
        if typ == "VPT":
            kind = "pavilion"
        elif typ == "CAM":
            kind = "campsite"
        if kind:
            for sk in shards_for_bbox(e, n, e, n):
                shard_points[sk].append({"kind": kind, "e": e, "n": n})

    # 4. AFCD Distance Posts
    wgs_to_hk80 = Transformer.from_crs("EPSG:4326", "EPSG:2326", always_xy=True)
    posts_path = os.path.join(RAW_DIR, "afcd_posts.geojson")
    if os.path.exists(posts_path):
        with open(posts_path, "r", encoding="utf-8") as f:
            pdata = json.load(f)
        for feat in pdata.get("features", []):
            geom = feat.get("geometry") or {}
            coords = geom.get("coordinates")
            if not coords or len(coords) < 2:
                continue
            x, y = coords[0], coords[1]
            if x < 500:
                x, y = wgs_to_hk80.transform(x, y)
            props = feat.get("properties") or {}
            lbl = (
                props.get("FACILITY_NAME_EN")
                or props.get("Facility_Name_En")
                or props.get("POST_NO")
                or props.get("NAME_EN")
                or ""
            )
            rec = {"kind": "distance_post", "e": round(x, 1), "n": round(y, 1)}
            if lbl:
                rec["label"] = str(lbl).strip()
            for sk in shards_for_bbox(x, y, x, y):
                shard_points[sk].append(rec)

    # 5. Hydrography lines (Streams & Catchwaters)
    lyr_hydr = ds.GetLayerByName("HYDRLINE")
    for feat in lyr_hydr:
        typ = feat.GetField("TYPE")
        if typ not in ("STM", "STO", "CAT"):
            continue
        lkind = "catchwater" if typ == "CAT" else "stream"
        for pts in extract_lines_2d(feat.GetGeometryRef()):
            ls = LineString(pts).simplify(2.0, preserve_topology=False)
            coords = [[round(x, 1), round(y, 1)] for x, y in ls.coords]
            if len(coords) < 2:
                continue
            minx, miny, maxx, maxy = ls.bounds
            rec = {"kind": lkind, "pts": coords}
            for sk in shards_for_bbox(minx, miny, maxx, maxy):
                shard_lines[sk].append(rec)

    # 6. Collect routable lines: AFCD Country Trails + iB20000 TSPTLINE + OSM supplement
    raw_ways = []  # list of (kind, [(e, n), ...])

    # 6a. AFCD Hiking Trails
    trails_path = os.path.join(RAW_DIR, "afcd_trails.geojson")
    if os.path.exists(trails_path):
        with open(trails_path, "r", encoding="utf-8") as f:
            tdata = json.load(f)
        for feat in tdata.get("features", []):
            geom = feat.get("geometry") or {}
            gtype = geom.get("type")
            lines_raw = (
                [geom.get("coordinates", [])]
                if gtype == "LineString"
                else geom.get("coordinates", [])
                if gtype == "MultiLineString"
                else []
            )
            for lpts in lines_raw:
                conv = []
                for c in lpts:
                    x, y = c[0], c[1]
                    if x < 500:
                        x, y = wgs_to_hk80.transform(x, y)
                    conv.append((x, y))
                if len(conv) >= 2:
                    raw_ways.append(("trail", conv))

    # 6b. iB20000 TSPTLINE
    lyr_tspt = ds.GetLayerByName("TSPTLINE")
    for feat in lyr_tspt:
        cls = feat.GetField("CLASS")
        typ = feat.GetField("TYPE")
        if cls in ("LTF", "RUT"):
            # Footpaths (FPI), Trails (TAL), Walkways (WAL), Footbridges (BRI)
            for pts in extract_lines_2d(feat.GetGeometryRef()):
                raw_ways.append(("trail", pts))
                if typ == "BRI" and len(pts) >= 2:
                    mx = round((pts[0][0] + pts[-1][0]) / 2, 1)
                    my = round((pts[0][1] + pts[-1][1]) / 2, 1)
                    for sk in shards_for_bbox(mx, my, mx, my):
                        shard_points[sk].append({"kind": "bridge", "e": mx, "n": my})
        elif cls == "HWR" and typ in ("SRD", "SRS", "URD", "NRD", "MRD"):
            for pts in extract_lines_2d(feat.GetGeometryRef()):
                raw_ways.append(("road", pts))
                ls = LineString(pts).simplify(2.5, preserve_topology=False)
                coords = [[round(x, 1), round(y, 1)] for x, y in ls.coords]
                if len(coords) >= 2:
                    minx, miny, maxx, maxy = ls.bounds
                    for sk in shards_for_bbox(minx, miny, maxx, maxy):
                        shard_lines[sk].append({"kind": "road", "pts": coords})

    # 6c. OSM supplement (only keep ways whose midpoint is >15m away from existing LandsD/AFCD ways, or connector paths!)
    osm_data = fetch_osm_hiking_supplement()
    landsd_geoms = [LineString(pts).simplify(1.5, preserve_topology=False) for _, pts in raw_ways]
    landsd_tree = STRtree(landsd_geoms) if landsd_geoms else None

    osm_added = 0
    for el in osm_data.get("elements", []):
        geom = el.get("geometry")
        if not geom or len(geom) < 2:
            continue
        pts = [wgs_to_hk80.transform(pt["lon"], pt["lat"]) for pt in geom]
        ls = LineString(pts)
        if ls.length < 6:
            continue
        if landsd_tree is not None:
            mid = ls.interpolate(0.5, normalized=True)
            near_idxs = landsd_tree.query(mid.buffer(14.0))
            if any(landsd_geoms[idx].distance(mid) < 12.0 for idx in near_idxs):
                # Already covered by LandsD/AFCD; still check endpoints for bridging gaps!
                p0 = Point(pts[0])
                p1 = Point(pts[-1])
                if ls.length > 80:
                    continue
        raw_ways.append(("osm", pts))
        osm_added += 1
    print(f"  -> Total raw routable ways: {len(raw_ways)} (including {osm_added} OSM connectors)", flush=True)

    # 7. Topological Noding & 5m Junction Clustering
    # Resample long segments slightly at endpoints and quantize junction nodes to a 5m snap grid
    # + snap dangling endpoints within 14m to nearby vertices so T-junctions connect cleanly!
    GRID = 4.0  # 4m vertex snap grid

    def snap_key(x, y):
        return (int(round(x / GRID)), int(round(y / GRID)))

    # First pass: simplify to 1.8m and record vertex usage counts + insert vertices where an endpoint hits an interior segment!
    simplified_ways = []
    for kind, pts in raw_ways:
        ls = LineString(pts).simplify(1.8, preserve_topology=False)
        c = list(ls.coords)
        if len(c) >= 2 and ls.length >= 2.0:
            simplified_ways.append((kind, c, ls))

    way_geoms = [w[2] for w in simplified_ways]
    way_tree = STRtree(way_geoms)

    # Collect T-junction split points on each way (where another way's endpoint lands within 14m of interior)
    splits_per_way = defaultdict(list)
    for wi, (_, coords, _) in enumerate(simplified_ways):
        for ep in (coords[0], coords[-1]):
            pt = Point(ep)
            for cand_idx in way_tree.query(pt.buffer(14.0)):
                if cand_idx == wi:
                    continue
                target_ls = way_geoms[cand_idx]
                dist = target_ls.distance(pt)
                if dist <= 14.0:
                    proj_d = target_ls.project(pt)
                    if 3.0 < proj_d < target_ls.length - 3.0:
                        proj_pt = target_ls.interpolate(proj_d)
                        splits_per_way[cand_idx].append((proj_d, (proj_pt.x, proj_pt.y), ep))

    # Map snapped endpoint to target projection when within 14m
    ep_override = {}
    for cand_idx, sp_list in splits_per_way.items():
        for _, proj_xy, orig_ep in sp_list:
            k_orig = snap_key(*orig_ep)
            if k_orig not in ep_override:
                ep_override[k_orig] = proj_xy

    def canonical_xy(x, y):
        k = snap_key(x, y)
        if k in ep_override:
            ox, oy = ep_override[k]
            return (round(ox / GRID) * GRID, round(oy / GRID) * GRID)
        return (round(x / GRID) * GRID, round(y / GRID) * GRID)

    # Apply splits to ways and count shared junction nodes
    processed_polylines = []
    node_visit_count = defaultdict(int)

    for wi, (kind, coords, ls) in enumerate(simplified_ways):
        sp_list = splits_per_way.get(wi)
        if sp_list:
            # Rebuild coordinates inserting split points in distance order
            pts_with_d = [(0.0, coords[0])]
            acc = 0.0
            for i in range(1, len(coords)):
                acc += math.hypot(coords[i][0] - coords[i - 1][0], coords[i][1] - coords[i - 1][1])
                pts_with_d.append((acc, coords[i]))
            for proj_d, proj_xy, _ in sp_list:
                pts_with_d.append((proj_d, proj_xy))
            pts_with_d.sort(key=lambda item: item[0])
            rebuilt = [item[1] for item in pts_with_d]
        else:
            rebuilt = coords

        # Canonicalize vertices
        canon = []
        for idx, (x, y) in enumerate(rebuilt):
            if idx == 0 or idx == len(rebuilt) - 1 or sp_list:
                cx, cy = canonical_xy(x, y)
            else:
                cx, cy = (round(x / GRID) * GRID, round(y / GRID) * GRID)
            if not canon or (cx != canon[-1][0] or cy != canon[-1][1]):
                canon.append((cx, cy))

        if len(canon) < 2:
            continue

        processed_polylines.append((kind, canon))
        node_visit_count[canon[0]] += 2  # endpoints are always graph nodes
        node_visit_count[canon[-1]] += 2
        for v in canon[1:-1]:
            node_visit_count[v] += 1

    # Split polylines at every vertex visited >= 2 times (every true intersection!)
    shard_nodes = defaultdict(dict)
    shard_edges = defaultdict(list)
    total_edges = 0

    def node_id(pt):
        return f"{int(round(pt[0]))}_{int(round(pt[1]))}"

    for kind, canon in processed_polylines:
        seg_start = 0
        for i in range(1, len(canon)):
            if i == len(canon) - 1 or node_visit_count[canon[i]] >= 2:
                sub = canon[seg_start : i + 1]
                seg_start = i
                u_pt = sub[0]
                v_pt = sub[-1]
                if u_pt == v_pt:
                    continue
                length = sum(
                    math.hypot(sub[k][0] - sub[k - 1][0], sub[k][1] - sub[k - 1][1])
                    for k in range(1, len(sub))
                )
                if length < 1.0:
                    continue
                uid = node_id(u_pt)
                vid = node_id(v_pt)
                pts_round = [[round(p[0], 1), round(p[1], 1)] for p in sub]
                edge_rec = {
                    "u": uid,
                    "v": vid,
                    "len": round(length, 1),
                    "kind": kind,
                    "pts": pts_round,
                }
                xs = [p[0] for p in sub]
                ys = [p[1] for p in sub]
                for sk in shards_for_bbox(min(xs), min(ys), max(xs), max(ys)):
                    shard_nodes[sk][uid] = [round(u_pt[0], 1), round(u_pt[1], 1)]
                    shard_nodes[sk][vid] = [round(v_pt[0], 1), round(v_pt[1], 1)]
                    shard_edges[sk].append(edge_rec)
                total_edges += 1

    all_shard_keys = sorted(
        set(shard_contours.keys())
        | set(shard_edges.keys())
        | set(shard_points.keys())
        | set(shard_lines.keys())
    )

    for sk in all_shard_keys:
        payload = {
            "nodes": shard_nodes[sk],
            "edges": shard_edges[sk],
            "contours": shard_contours[sk],
            "points": shard_points[sk],
            "lines": shard_lines[sk],
        }
        with open(os.path.join(shards_out, f"{sk}.json"), "w", encoding="utf-8") as f:
            json.dump(payload, f, separators=(",", ":"))

    print(
        f"  -> Wrote {len(all_shard_keys)} vector shards ({total_edges} noded graph edges) in {time.time() - t0:.1f}s",
        flush=True,
    )
    return all_shard_keys


def lonlat_to_tile(lon, lat, z):
    lat_rad = math.radians(lat)
    n = 2.0 ** z
    xtile = int((lon + 180.0) / 360.0 * n)
    ytile = int((1.0 - math.asinh(math.tan(lat_rad)) / math.pi) / 2.0 * n)
    return xtile, ytile


def tile_bounds_3857(z, x, y):
    ORIGIN_SHIFT = 20037508.342789244
    tile_span = (2.0 * ORIGIN_SHIFT) / (2 ** z)
    minx = -ORIGIN_SHIFT + x * tile_span
    maxx = minx + tile_span
    maxy = ORIGIN_SHIFT - y * tile_span
    miny = maxy - tile_span
    return minx, miny, maxx, maxy


def build_ib20000_pmtiles():
    print("[3/3] Building 18-sheet stitched 1:20,000 iB20000 PMTiles archive...", flush=True)
    t0 = time.time()
    os.makedirs(OUT_DIR, exist_ok=True)
    pmtiles_path = os.path.join(OUT_DIR, "ib20000.pmtiles")

    tiffs = sorted(
        [
            os.path.join(RAW_DIR, "tiff", str(i), f"{i}.tif")
            for i in range(1, 19)
            if os.path.exists(os.path.join(RAW_DIR, "tiff", str(i), f"{i}.tif"))
        ]
    )
    print(f"  -> Found {len(tiffs)} iB20000 GeoTIFF sheets", flush=True)
    if len(tiffs) != 18:
        raise RuntimeError(f"Expected 18 iB20000 GeoTIFFs, found {len(tiffs)}")

    vrt_hk80 = os.path.join(RAW_DIR, "ib20000_hk80.vrt")
    warped_3857 = os.path.join(RAW_DIR, "ib20000_3857.tif")

    # Build RGB VRT (converting any paletted TIFFs cleanly to RGB if needed)
    sample_ds = gdal.Open(tiffs[0])
    bands = sample_ds.RasterCount
    has_ct = sample_ds.GetRasterBand(1).GetColorTable() is not None
    sample_ds = None

    rgb_tiffs = []
    if bands == 1 and has_ct:
        print("  -> Expanding paletted GeoTIFFs to RGB VRTs...", flush=True)
        for idx, tp in enumerate(tiffs, 1):
            rvrt = os.path.join(RAW_DIR, f"rgb_{idx}.vrt")
            subprocess.run(["gdal_translate", "-q", "-of", "VRT", "-expand", "rgb", tp, rvrt], check=True)
            rgb_tiffs.append(rvrt)
    else:
        rgb_tiffs = tiffs

    if not os.path.exists(warped_3857):
        print("  -> Warping all 18 sheets directly from HK1980 Grid (EPSG:2326) to Web Mercator (EPSG:3857)...", flush=True)
        subprocess.run(
            [
                "gdalwarp",
                "-q",
                "-overwrite",
                "-s_srs",
                "+proj=tmerc +lat_0=22.31213333333334 +lon_0=114.1785555555556 +k=1 +x_0=836694.05 +y_0=819069.8 +ellps=intl +towgs84=-162.619,-276.959,-161.764,0.067753,-2.243649,-1.158827,-1.094246 +units=m +no_defs",
                "-t_srs",
                "EPSG:3857",
                "-tr",
                "1.5",
                "1.5",
                "-r",
                "bilinear",
                "-multi",
                "-wo",
                "NUM_THREADS=ALL_CPUS",
                "-co",
                "TILED=YES",
                "-co",
                "COMPRESS=LZW",
                "-co",
                "BIGTIFF=YES",
                "-dstalpha",
            ]
            + rgb_tiffs
            + [warped_3857],
            check=True,
        )
        print("  -> Building internal pyramid overviews for crisp multi-zoom downsampling...", flush=True)
        subprocess.run(
            ["gdaladdo", "-q", "-r", "average", warped_3857, "2", "4", "8", "16", "32"],
            check=True,
        )

    src_ds = gdal.Open(warped_3857, gdal.GA_ReadOnly)
    gt = src_ds.GetGeoTransform()
    src_minx = gt[0]
    src_dx = gt[1]
    src_maxy = gt[3]
    src_dy = abs(gt[5])
    src_w = src_ds.RasterXSize
    src_h = src_ds.RasterYSize
    src_maxx = src_minx + src_w * src_dx
    src_miny = src_maxy - src_h * src_dy

    # HK bounding box for tile generation
    MIN_LON, MIN_LAT, MAX_LON, MAX_LAT = 113.815, 22.135, 114.455, 22.575
    MIN_Z, MAX_Z = 10, 15  # 512x512 tiles at z15 = 2.2 m/px (equivalent to z16 @ 256px), crisp & compact!
    TILE_PX = 512

    tile_entries = []
    for z in range(MIN_Z, MAX_Z + 1):
        x0, y0 = lonlat_to_tile(MIN_LON, MAX_LAT, z)
        x1, y1 = lonlat_to_tile(MAX_LON, MIN_LAT, z)
        for x in range(x0, x1 + 1):
            for y in range(y0, y1 + 1):
                tile_entries.append((zxy_to_tileid(z, x, y), z, x, y))

    tile_entries.sort(key=lambda item: item[0])
    print(f"  -> Rendering {len(tile_entries)} 512x512 WebP tiles (z{MIN_Z}..z{MAX_Z}) into PMTiles...", flush=True)

    written = 0
    with open(pmtiles_path, "wb") as f_out:
        writer = PMTilesWriter(f_out)
        for idx, (tile_id, z, x, y) in enumerate(tile_entries):
            tminx, tminy, tmaxx, tmaxy = tile_bounds_3857(z, x, y)
            if tmaxx <= src_minx or tminx >= src_maxx or tmaxy <= src_miny or tminy >= src_maxy:
                continue

            # Compute fractional pixel window in warped_3857
            fx0 = (tminx - src_minx) / src_dx
            fy0 = (src_maxy - tmaxy) / src_dy
            fw = (tmaxx - tminx) / src_dx
            fh = (tmaxy - tminy) / src_dy

            # Clamp read window to dataset bounds and place inside 512x512 canvas
            ix0 = max(0, int(math.floor(fx0)))
            iy0 = max(0, int(math.floor(fy0)))
            ix1 = min(src_w, int(math.ceil(fx0 + fw)))
            iy1 = min(src_h, int(math.ceil(fy0 + fh)))
            iw = ix1 - ix0
            ih = iy1 - iy0
            if iw <= 0 or ih <= 0:
                continue

            out_x0 = max(0, min(TILE_PX, int(round((ix0 - fx0) / fw * TILE_PX))))
            out_y0 = max(0, min(TILE_PX, int(round((iy0 - fy0) / fh * TILE_PX))))
            out_x1 = max(out_x0, min(TILE_PX, int(round((ix1 - fx0) / fw * TILE_PX))))
            out_y1 = max(out_y0, min(TILE_PX, int(round((iy1 - fy0) / fh * TILE_PX))))
            ow = out_x1 - out_x0
            oh = out_y1 - out_y0
            if out_x0 >= TILE_PX or out_y0 >= TILE_PX or ow <= 0 or oh <= 0:
                continue

            buf = src_ds.ReadAsArray(
                ix0,
                iy0,
                iw,
                ih,
                buf_xsize=ow,
                buf_ysize=oh,
                resample_alg=gdal.GRIORA_Bilinear,
            )
            if buf is None:
                continue

            # buf shape is (bands, oh, ow) -> (oh, ow, bands)
            patch = np.transpose(buf[:4], (1, 2, 0))
            if patch.shape[2] == 4 and np.max(patch[..., 3]) == 0:
                continue

            if ow == TILE_PX and oh == TILE_PX and out_x0 == 0 and out_y0 == 0:
                canvas = patch
            else:
                canvas = np.zeros((TILE_PX, TILE_PX, patch.shape[2]), dtype=np.uint8)
                canvas[out_y0 : out_y0 + oh, out_x0 : out_x0 + ow] = patch

            mode = "RGBA" if canvas.shape[2] == 4 else "RGB"
            bio = io.BytesIO()
            Image.fromarray(canvas, mode=mode).save(bio, format="WEBP", quality=84, method=3)
            writer.write_tile(tile_id, bio.getvalue())
            written += 1
            if written % 250 == 0:
                print(f"     ... rendered {written} tiles", flush=True)

        writer.finalize(
            header={
                "tile_type": TileType.WEBP,
                "tile_compression": Compression.NONE,
                "min_zoom": MIN_Z,
                "max_zoom": MAX_Z,
                "min_lon_e7": int(MIN_LON * 1e7),
                "min_lat_e7": int(MIN_LAT * 1e7),
                "max_lon_e7": int(MAX_LON * 1e7),
                "max_lat_e7": int(MAX_LAT * 1e7),
                "center_zoom": 12,
                "center_lon_e7": int(114.15 * 1e7),
                "center_lat_e7": int(22.36 * 1e7),
            },
            metadata={
                "name": "HKSAR LandsD iB20000 (1:20,000 Topographic Map)",
                "attribution": "© Map information from Lands Department, The Government of the Hong Kong SAR",
                "version": "2026.10",
            },
        )

    size_mb = os.path.getsize(pmtiles_path) / (1024 * 1024)
    print(f"  -> Wrote {pmtiles_path} ({written} tiles, {size_mb:.1f} MB) in {time.time() - t0:.1f}s", flush=True)


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    if "--pmtiles-only" in sys.argv:
        dtm_tiles = sorted([f[:-4] for f in os.listdir(os.path.join(OUT_DIR, "dtm")) if f.endswith(".png")])
        vector_shards = sorted([f[:-5] for f in os.listdir(os.path.join(OUT_DIR, "shards")) if f.endswith(".json")])
    else:
        dtm_tiles = build_dtm_tiles()
        vector_shards = build_vector_shards()
    with open(os.path.join(OUT_DIR, "shards_index.json"), "w", encoding="utf-8") as f:
        json.dump(
            {
                "dtmTiles": dtm_tiles,
                "vectorShards": vector_shards,
                "revisionDate": "2026-10-30",
            },
            f,
            indent=2,
        )
    build_ib20000_pmtiles()
    print("ALL HKSAR STATIC DATA ASSETS BUILT SUCCESSFULLY!", flush=True)


if __name__ == "__main__":
    main()
