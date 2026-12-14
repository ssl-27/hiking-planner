#!/usr/bin/env python3
"""
Downloads official HKSAR LandsD & AFCD Open Data (18 iB20000 GeoTIFF sheets, iB20000 FGDB,
Whole HK 5m DTM, AFCD Hiking Trails & Distance Posts) into /tmp/hksar_raw and runs build_hksar_data.py.
"""

import concurrent.futures
import os
import subprocess
import sys

RAW_DIR = "/tmp/hksar_raw"


def curl_download(url: str, dest: str):
    if os.path.exists(dest) and os.path.getsize(dest) > 100000:
        return
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    subprocess.run(
        ["curl", "-4skL", "--retry", "5", "--retry-delay", "2", "--retry-all-errors", url, "-o", dest],
        check=True,
    )


def main():
    os.makedirs(os.path.join(RAW_DIR, "tiff"), exist_ok=True)
    os.makedirs(os.path.join(RAW_DIR, "dtm"), exist_ok=True)
    os.makedirs(os.path.join(RAW_DIR, "fgdb"), exist_ok=True)

    print("Downloading LandsD 5m DTM, iB20000 FGDB, and AFCD datasets...", flush=True)
    core_downloads = [
        (
            "https://www.landsd.gov.hk/landsd_psi_data/SMO/data/Whole_HK_DTM_5m.zip",
            os.path.join(RAW_DIR, "Whole_HK_DTM_5m.zip"),
        ),
        (
            "https://open.hkmapservice.gov.hk/OpenData/directDownload?productName=iB20000&sheetName=Fullset_Seamless&productFormat=FGDB",
            os.path.join(RAW_DIR, "iB20000_FGDB.zip"),
        ),
        (
            "https://portal.csdi.gov.hk/csdi-webpage/file-api?dataset_id=afcd_rcd_1665568199103_4360&format=geojson&layer_name=HikingTrails_HikingTrails_Ext_GDB",
            os.path.join(RAW_DIR, "afcd_trails.geojson"),
        ),
        (
            "https://portal.csdi.gov.hk/csdi-webpage/file-api?dataset_id=afcd_rcd_1635136039113_86105&format=geojson&layer_name=DistancePosts_DistancePosts_Ext_GDB",
            os.path.join(RAW_DIR, "afcd_posts.geojson"),
        ),
    ]

    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as ex:
        list(ex.map(lambda item: curl_download(item[0], item[1]), core_downloads))

    subprocess.run(["unzip", "-q", "-o", os.path.join(RAW_DIR, "Whole_HK_DTM_5m.zip"), "-d", os.path.join(RAW_DIR, "dtm")], check=True)
    subprocess.run(["unzip", "-q", "-o", os.path.join(RAW_DIR, "iB20000_FGDB.zip"), "-d", os.path.join(RAW_DIR, "fgdb")], check=True)

    print("Downloading all 18 LandsD 1:20,000 iB20000 GeoTIFF sheets...", flush=True)

    def dl_sheet(s: int):
        zpath = os.path.join(RAW_DIR, "tiff", f"T{s}.zip")
        tpath = os.path.join(RAW_DIR, "tiff", str(s), f"{s}.tif")
        if os.path.exists(tpath):
            return
        url = f"https://open.hkmapservice.gov.hk/OpenData/directDownload?productName=iB20000&sheetName=T{s}&productFormat=TIFF"
        curl_download(url, zpath)
        subprocess.run(["unzip", "-q", "-o", zpath, "-d", os.path.join(RAW_DIR, "tiff")], check=True)

    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as ex:
        list(ex.map(dl_sheet, range(1, 19)))

    # Locate unzipped .gdb directory dynamically if dated folder differs
    gdb_dirs = []
    for root, dirs, _ in os.walk(os.path.join(RAW_DIR, "fgdb")):
        for d in dirs:
            if d.endswith(".gdb"):
                gdb_dirs.append(os.path.join(root, d))
    if gdb_dirs:
        target_dir = os.path.join(RAW_DIR, "fgdb", "20261030")
        target_gdb = os.path.join(target_dir, "iB20000.gdb")
        if not os.path.exists(target_gdb):
            os.makedirs(target_dir, exist_ok=True)
            os.symlink(gdb_dirs[0], target_gdb)

    build_script = os.path.join(os.path.dirname(__file__), "build_hksar_data.py")
    subprocess.run([sys.executable, build_script], check=True)
    hko_script = os.path.join(os.path.dirname(__file__), "fetch_hko_tables.py")
    subprocess.run([sys.executable, hko_script], check=True)


if __name__ == "__main__":
    main()
