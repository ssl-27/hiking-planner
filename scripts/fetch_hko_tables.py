#!/usr/bin/env python3
"""
Downloads official Hong Kong Observatory (HKO) Open Data annual astronomical & tide tables
(SRS Sunrise/Sunset, MRS Moonrise/Moonset, and HLT High/Low Tides for all 12 active stations)
into public/data/hko_tables.json for instant offline & fallback lookup.
"""

import concurrent.futures
import json
import os
import subprocess

OUT_PATH = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "public", "data", "hko_tables.json"))
STATIONS = ["QUB", "CCH", "CLK", "KCT", "KLW", "MWC", "SPW", "TAO", "TBT", "TMW", "TPK", "WAG"]
YEARS = [2026, 2027]


def fetch_hko(url: str):
    try:
        raw = subprocess.check_output(["curl", "-4s", "--max-time", "20", url]).decode("utf-8", errors="replace")
        return json.loads(raw)
    except Exception:
        return None


def norm_hhmm(val: str) -> str:
    v = (val or "").strip()
    if len(v) == 5 and v[2] == ":" and v[:2].isdigit() and v[3:].isdigit():
        return v
    if len(v) == 4 and v.isdigit():
        return f"{v[:2]}:{v[2:]}"
    return ""


def main():
    os.makedirs(os.path.dirname(OUT_PATH), exist_ok=True)
    srs_map = {}  # "YYYY-MM-DD" -> [sunrise, sunset]
    mrs_map = {}  # "YYYY-MM-DD" -> [moonrise, moonset]
    hlt_map = {st: {} for st in STATIONS}  # st -> "YYYY-MM-DD" -> "07:32/0.77m · ..."

    base = "https://data.weather.gov.hk/weatherAPI/opendata/opendata.php"

    for y in YEARS:
        srs = fetch_hko(f"{base}?dataType=SRS&rformat=json&year={y}")
        if srs and "data" in srs:
            for row in srs["data"]:
                if len(row) >= 4 and "-" in row[0]:
                    srs_map[row[0].strip()] = [norm_hhmm(row[1]), norm_hhmm(row[3])]

        mrs = fetch_hko(f"{base}?dataType=MRS&rformat=json&year={y}")
        if mrs and "data" in mrs:
            for row in mrs["data"]:
                if len(row) >= 4 and "-" in row[0]:
                    mrs_map[row[0].strip()] = [norm_hhmm(row[1]) or "--:--", norm_hhmm(row[3]) or "--:--"]

        def dl_station(st: str):
            d = fetch_hko(f"{base}?dataType=HLT&rformat=json&station={st}&year={y}")
            return st, d

        with concurrent.futures.ThreadPoolExecutor(max_workers=6) as ex:
            for st, hlt in ex.map(dl_station, STATIONS):
                if not hlt or "data" not in hlt:
                    continue
                for row in hlt["data"]:
                    if len(row) < 4:
                        continue
                    try:
                        mm = int(row[0])
                        dd = int(row[1])
                    except ValueError:
                        continue
                    date_key = f"{y:04d}-{mm:02d}-{dd:02d}"
                    pairs = []
                    for i in range(2, len(row) - 1, 2):
                        t = norm_hhmm(row[i])
                        h = (row[i + 1] or "").strip()
                        if t and h:
                            pairs.append(f"{t}/{h}m")
                    if pairs:
                        hlt_map[st][date_key] = " · ".join(pairs)

    payload = {"srs": srs_map, "mrs": mrs_map, "hlt": hlt_map}
    with open(OUT_PATH, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))
    size_kb = os.path.getsize(OUT_PATH) / 1024
    print(f"Wrote {OUT_PATH} ({len(srs_map)} days SRS/MRS, {size_kb:.1f} KB)")


if __name__ == "__main__":
    main()
