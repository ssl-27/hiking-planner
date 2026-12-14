import React, { useEffect, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';
import { Protocol } from 'pmtiles';
import { Crosshair, Grid, Hand, MapPin, Navigation, Route } from 'lucide-react';
import {
  buildMgrs1kmGridGeoJson,
  formatMgrs8Display,
  HK_BOUNDS_WGS84,
  HK_MGRS_ZONES,
  lngLatToMgrs8,
  mgrsToLngLat,
  type GeoJsonLineFeature,
} from '../lib/mgrs';
import { getCpLabel, getLegKey } from '../lib/routeCalculator';
import { spatialEngine } from '../lib/spatialData';
import type { Checkpoint, ComputedLeg, DayPlan, MgrsZoneSquare } from '../types/planner';

let pmtilesProtocolRegistered = false;
function ensurePmtilesProtocol() {
  if (!pmtilesProtocolRegistered) {
    const protocol = new Protocol();
    maplibregl.addProtocol('pmtiles', protocol.tile);
    pmtilesProtocolRegistered = true;
  }
}

export type MapClickTool = 'add-cp' | 'add-wp' | 'pan';

interface MapCanvasProps {
  day: DayPlan;
  computedLegs: ComputedLeg[];
  showMgrsGrid: boolean;
  highlightedCpId: string | null;
  flyToTarget: { lng: number; lat: number; ts: number } | null;
  onToggleMgrsGrid: () => void;
  onAddCheckpoint: (lng: number, lat: number) => void;
  onMoveCheckpoint: (cpId: string, lng: number, lat: number) => void;
  onInsertWaypointOnNearestLeg: (lng: number, lat: number) => void;
  onMoveWaypoint: (legKey: string, wpId: string, lng: number, lat: number) => void;
  onDeleteWaypoint: (legKey: string, wpId: string) => void;
  onToggleLegMode: (legKey: string) => void;
  onSelectCheckpoint: (cpId: string) => void;
}

export const MapCanvas: React.FC<MapCanvasProps> = ({
  day,
  computedLegs,
  showMgrsGrid,
  highlightedCpId,
  flyToTarget,
  onToggleMgrsGrid,
  onAddCheckpoint,
  onMoveCheckpoint,
  onInsertWaypointOnNearestLeg,
  onMoveWaypoint,
  onDeleteWaypoint,
  onToggleLegMode,
  onSelectCheckpoint,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const cpMarkersRef = useRef<maplibregl.Marker[]>([]);
  const wpMarkersRef = useRef<maplibregl.Marker[]>([]);
  const gridLabelMarkersRef = useRef<maplibregl.Marker[]>([]);

  const [tool, setTool] = useState<MapClickTool>('add-cp');
  const toolRef = useRef<MapClickTool>('add-cp');
  toolRef.current = tool;

  const callbacksRef = useRef({
    onAddCheckpoint,
    onInsertWaypointOnNearestLeg,
    onToggleLegMode,
  });
  callbacksRef.current = {
    onAddCheckpoint,
    onInsertWaypointOnNearestLeg,
    onToggleLegMode,
  };

  const [cursorHud, setCursorHud] = useState<{
    zone: string;
    digits: string;
    elevM: number | null;
  }>({
    zone: '50QKK',
    digits: '---- ----',
    elevM: null,
  });

  const [jumpZone, setJumpZone] = useState<MgrsZoneSquare>('50QKK');
  const [jumpDigits, setJumpDigits] = useState<string>('');
  const [mapReady, setMapReady] = useState(false);

  const updateGridOverlay = (map: maplibregl.Map, visible: boolean) => {
    const src = map.getSource('mgrs-grid-lines') as maplibregl.GeoJSONSource | undefined;
    gridLabelMarkersRef.current.forEach((m) => m.remove());
    gridLabelMarkersRef.current = [];

    if (!src) return;
    if (!visible || map.getZoom() < 11.2) {
      src.setData({ type: 'FeatureCollection', features: [] });
      return;
    }

    const b = map.getBounds();
    const { lines, labels } = buildMgrs1kmGridGeoJson({
      west: b.getWest(),
      south: b.getSouth(),
      east: b.getEast(),
      north: b.getNorth(),
    });
    src.setData(lines);

    // Render crisp self-contained 2-digit MGRS 1km grid edge labels (no external glyph server required)
    if (map.getZoom() >= 12.1 && labels.features.length <= 70) {
      for (const f of labels.features) {
        const el = document.createElement('div');
        el.style.cssText =
          'padding:1px 3px;background:rgba(255,255,255,0.82);border:1px solid rgba(36,82,168,0.4);' +
          'border-radius:3px;color:#1b4394;font-family:"JetBrains Mono",monospace;font-size:10px;' +
          'font-weight:700;pointer-events:none;line-height:1.1;';
        el.textContent = String(f.properties?.label || '');
        const [lng, lat] = f.geometry.coordinates;
        const m = new maplibregl.Marker({ element: el, anchor: 'center' })
          .setLngLat([lng, lat])
          .addTo(map);
        gridLabelMarkersRef.current.push(m);
      }
    }
  };

  useEffect(() => {
    ensurePmtilesProtocol();
    if (!containerRef.current || mapRef.current) return;

    const pmtilesUrl = new URL('./data/ib20000.pmtiles', window.location.href).toString();

    const map = new maplibregl.Map({
      container: containerRef.current,
      maxBounds: [
        [113.76, 22.1],
        [114.52, 22.61],
      ],
      center: [114.165, 22.375],
      zoom: 12.8,
      minZoom: 10,
      maxZoom: 17.8,
      attributionControl: false,
      style: {
        version: 8,
        sources: {
          ib20000: {
            type: 'raster',
            url: `pmtiles://${pmtilesUrl}`,
            tileSize: 512,
            minzoom: 10,
            maxzoom: 15,
          },
          'mgrs-grid-lines': {
            type: 'geojson',
            data: { type: 'FeatureCollection', features: [] },
          },
          'route-legs': {
            type: 'geojson',
            data: { type: 'FeatureCollection', features: [] },
          },
        },
        layers: [
          {
            id: 'background-paper',
            type: 'background',
            paint: { 'background-color': '#ebe7db' },
          },
          {
            id: 'ib20000-raster',
            type: 'raster',
            source: 'ib20000',
            paint: {
              'raster-fade-duration': 120,
              'raster-resampling': 'linear',
            },
          },
          {
            id: 'mgrs-grid-1km',
            type: 'line',
            source: 'mgrs-grid-lines',
            filter: ['==', ['get', 'kind'], 'grid1km'],
            paint: {
              'line-color': '#2452a8',
              'line-width': 0.85,
              'line-opacity': 0.55,
            },
          },
          {
            id: 'mgrs-grid-10km',
            type: 'line',
            source: 'mgrs-grid-lines',
            filter: ['==', ['get', 'kind'], 'major'],
            paint: {
              'line-color': '#1a3d82',
              'line-width': 1.6,
              'line-opacity': 0.78,
            },
          },
          {
            id: 'mgrs-zone-boundary',
            type: 'line',
            source: 'mgrs-grid-lines',
            filter: ['==', ['get', 'kind'], 'zoneBoundary'],
            paint: {
              'line-color': '#8b1e66',
              'line-width': 2.1,
              'line-dasharray': [4, 2],
              'line-opacity': 0.85,
            },
          },
          {
            id: 'route-legs-casing',
            type: 'line',
            source: 'route-legs',
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: {
              'line-color': '#ffffff',
              'line-width': 6.5,
              'line-opacity': 0.88,
            },
          },
          {
            id: 'route-legs-stroke',
            type: 'line',
            source: 'route-legs',
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: {
              'line-color': [
                'case',
                ['==', ['get', 'mode'], 'direct'],
                '#d95f02',
                '#c81e1e',
              ],
              'line-width': 3.8,
              'line-opacity': 0.96,
            },
          },
        ],
      },
    });

    map.addControl(new maplibregl.NavigationControl({ showCompass: true }), 'top-right');
    map.addControl(new maplibregl.ScaleControl({ maxWidth: 140, unit: 'metric' }), 'bottom-right');

    const markReady = () => {
      if (map.getSource('route-legs')) {
        setMapReady(true);
        updateGridOverlay(map, true);
      }
    };

    map.on('style.load', markReady);
    map.on('load', markReady);
    map.on('idle', markReady);
    if (map.isStyleLoaded() || map.getSource('route-legs')) {
      markReady();
    }
    const readyTimer = window.setTimeout(markReady, 150);

    map.on('mousemove', (ev: maplibregl.MapMouseEvent) => {
      const { lng, lat } = ev.lngLat;
      if (
        lng >= HK_BOUNDS_WGS84[0][0] &&
        lng <= HK_BOUNDS_WGS84[1][0] &&
        lat >= HK_BOUNDS_WGS84[0][1] &&
        lat <= HK_BOUNDS_WGS84[1][1]
      ) {
        const m = lngLatToMgrs8(lng, lat);
        spatialEngine.sampleElevationLngLat(lng, lat).then((elev) => {
          setCursorHud({
            zone: m.zoneSquare,
            digits: formatMgrs8Display(m.eightDigit),
            elevM: elev,
          });
        });
      }
    });

    map.on('click', (ev: maplibregl.MapMouseEvent) => {
      // Check if user clicked on an existing route leg to toggle Snap vs Off-Trail Direct mode
      if (toolRef.current === 'pan') {
        const feats = map.queryRenderedFeatures(ev.point, { layers: ['route-legs-stroke'] });
        if (feats.length > 0 && feats[0].properties?.legKey) {
          callbacksRef.current.onToggleLegMode(String(feats[0].properties.legKey));
          return;
        }
        return;
      }

      const { lng, lat } = ev.lngLat;
      if (toolRef.current === 'add-cp') {
        callbacksRef.current.onAddCheckpoint(lng, lat);
      } else if (toolRef.current === 'add-wp') {
        callbacksRef.current.onInsertWaypointOnNearestLeg(lng, lat);
      }
    });

    mapRef.current = map;

    return () => {
      window.clearTimeout(readyTimer);
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Keep MGRS grid updated on pan/zoom and toggle
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    updateGridOverlay(map, showMgrsGrid);
    const handler = () => updateGridOverlay(map, showMgrsGrid);
    map.on('moveend', handler);
    return () => {
      map.off('moveend', handler);
    };
  }, [mapReady, showMgrsGrid]);

  // Update route leg polylines on map
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const src = map.getSource('route-legs') as maplibregl.GeoJSONSource | undefined;
    if (!src) return;

    const features: GeoJsonLineFeature[] = computedLegs
      .filter((l) => l.geometry.length >= 2)
      .map((l) => ({
        type: 'Feature',
        properties: {
          legKey: getLegKey(l.fromCpId, l.toCpId),
          mode: l.mode,
        },
        geometry: {
          type: 'LineString',
          coordinates: l.geometry,
        },
      }));

    src.setData({ type: 'FeatureCollection', features } as unknown as Parameters<typeof src.setData>[0]);
  }, [mapReady, computedLegs]);

  // Render draggable Checkpoint & Waypoint markers
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    cpMarkersRef.current.forEach((m) => m.remove());
    cpMarkersRef.current = [];
    wpMarkersRef.current.forEach((m) => m.remove());
    wpMarkersRef.current = [];

    day.checkpoints.forEach((cp: Checkpoint, idx: number) => {
      const label = getCpLabel(idx);
      const el = document.createElement('div');
      el.className =
        `cp-map-marker` +
        (idx === 0 ? ' is-sp' : '') +
        (highlightedCpId === cp.id ? ' highlighted' : '');
      el.textContent = label;
      el.title = `${label} (${cp.mgrsZone} ${formatMgrs8Display(cp.mgrs8Digit)}) — 拖曳移動控制點`;
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        onSelectCheckpoint(cp.id);
      });

      const marker = new maplibregl.Marker({ element: el, draggable: true })
        .setLngLat([cp.lng, cp.lat])
        .addTo(map);

      marker.on('dragend', () => {
        const pos = marker.getLngLat();
        onMoveCheckpoint(cp.id, pos.lng, pos.lat);
      });

      cpMarkersRef.current.push(marker);
    });

    // Render Waypoints for active legs
    for (let i = 0; i < day.checkpoints.length - 1; i++) {
      const legKey = getLegKey(day.checkpoints[i].id, day.checkpoints[i + 1].id);
      const custom = day.legs[legKey];
      if (!custom?.waypoints?.length) continue;

      custom.waypoints.forEach((wp) => {
        const el = document.createElement('div');
        el.className = 'wp-map-marker';
        el.title = '途經點 (拖曳調整繞道路線，右鍵點擊刪除)';
        el.addEventListener('click', (e) => e.stopPropagation());
        el.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          e.stopPropagation();
          onDeleteWaypoint(legKey, wp.id);
        });

        const marker = new maplibregl.Marker({ element: el, draggable: true })
          .setLngLat([wp.lng, wp.lat])
          .addTo(map);

        marker.on('dragend', () => {
          const pos = marker.getLngLat();
          onMoveWaypoint(legKey, wp.id, pos.lng, pos.lat);
        });

        wpMarkersRef.current.push(marker);
      });
    }
  }, [
    mapReady,
    day.checkpoints,
    day.legs,
    highlightedCpId,
    onMoveCheckpoint,
    onMoveWaypoint,
    onDeleteWaypoint,
    onSelectCheckpoint,
  ]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !flyToTarget) return;
    map.flyTo({ center: [flyToTarget.lng, flyToTarget.lat], zoom: Math.max(map.getZoom(), 14.3) });
  }, [mapReady, flyToTarget]);

  const handleJumpMgrs = (e: React.FormEvent) => {
    e.preventDefault();
    const inHk = (pt: [number, number] | null): pt is [number, number] =>
      Boolean(
        pt &&
          pt[0] >= HK_BOUNDS_WGS84[0][0] - 0.03 &&
          pt[0] <= HK_BOUNDS_WGS84[1][0] + 0.03 &&
          pt[1] >= HK_BOUNDS_WGS84[0][1] - 0.03 &&
          pt[1] <= HK_BOUNDS_WGS84[1][1] + 0.03
      );

    let coords = mgrsToLngLat(jumpZone, jumpDigits);
    if (!inHk(coords)) {
      // Check if user selected 50QJK for a 50QKK coordinate (common in central/eastern NT) or 49QGE vs 49QHE
      for (const altZone of HK_MGRS_ZONES) {
        const cand = mgrsToLngLat(altZone, jumpDigits);
        if (inHk(cand)) {
          setJumpZone(altZone);
          coords = cand;
          break;
        }
      }
    }
    if (inHk(coords) && mapRef.current) {
      mapRef.current.flyTo({ center: coords, zoom: 14.6 });
    }
  };

  return (
    <section className="map-pane" aria-label="1:20,000 iB20000 地形圖規劃區">
      <div className="map-floating-toolbar">
        <div className="map-tool-group" role="toolbar" aria-label="地圖繪製工具">
          <button
            id="tool-add-cp-btn"
            type="button"
            className={`map-tool-btn ${tool === 'add-cp' ? 'active' : ''}`}
            onClick={() => setTool('add-cp')}
            title="點擊地圖新增控制點 (SP, 1, 2...)"
          >
            <MapPin size={14} />
            + 控制點 (CP)
          </button>
          <button
            id="tool-add-wp-btn"
            type="button"
            className={`map-tool-btn ${tool === 'add-wp' ? 'active' : ''}`}
            onClick={() => setTool('add-wp')}
            title="點擊地圖在最近路段插入繞道途經點 (右鍵可刪除途經點)"
          >
            <Route size={14} />
            + 途經點 (繞道)
          </button>
          <button
            id="tool-pan-btn"
            type="button"
            className={`map-tool-btn ${tool === 'pan' ? 'active' : ''}`}
            onClick={() => setTool('pan')}
            title="平移檢視地圖 (點擊路線可切換山徑貼合/直線越野)"
          >
            <Hand size={14} />
            平移 / 切換直線
          </button>
          <button
            id="toggle-mgrs-grid-btn"
            type="button"
            className={`map-tool-btn ${showMgrsGrid ? 'active' : ''}`}
            onClick={onToggleMgrsGrid}
            title="顯示或隱藏 1km MGRS 方格網 (49Q / 50Q)"
          >
            <Grid size={14} />
            1km MGRS 網格
          </button>
        </div>

        <form className="mgrs-jump-bar" onSubmit={handleJumpMgrs}>
          <Crosshair size={13} color="#1b4394" />
          <select
            id="mgrs-jump-zone-select"
            value={jumpZone}
            onChange={(e) => setJumpZone(e.target.value as MgrsZoneSquare)}
            aria-label="MGRS 區域"
          >
            {HK_MGRS_ZONES.map((z) => (
              <option key={z} value={z}>
                {z}
              </option>
            ))}
          </select>
          <input
            id="mgrs-jump-digits-input"
            type="text"
            placeholder="8位或6位坐標"
            maxLength={9}
            value={jumpDigits}
            onChange={(e) => setJumpDigits(e.target.value)}
            aria-label="MGRS 數字坐標"
          />
          <button id="mgrs-jump-go-btn" type="submit">
            定位
          </button>
        </form>
      </div>

      <div ref={containerRef} id="ib20000-map-canvas" className="map-container-inner" />

      <div className="map-status-hud" id="map-cursor-mgrs-hud">
        <Navigation size={13} color="#f3c969" />
        <span>
          {cursorHud.zone} {cursorHud.digits}
        </span>
        {cursorHud.elevM !== null && <span>· {cursorHud.elevM} m</span>}
      </div>

      <div className="map-landsd-credit">
        © 地圖資料由香港特別行政區政府地政總署提供 (1:20,000 iB20000 &amp; 5m DTM)
      </div>
    </section>
  );
};
