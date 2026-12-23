import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';
import { Protocol } from 'pmtiles';
import {
  AlertTriangle,
  Crosshair,
  GitBranch,
  Grid,
  Hand,
  MapPin,
  Navigation,
  Search,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import {
  buildMgrs1kmGridGeoJson,
  formatMgrs8Display,
  HK_BOUNDS_WGS84,
  HK_MGRS_ZONES,
  lngLatToHk80,
  lngLatToMgrs8,
  mgrsToLngLat,
} from '../lib/mgrs';
import { getCpLabel, getLegKey } from '../lib/routeCalculator';
import { spatialEngine } from '../lib/spatialData';
import type { Checkpoint, ComputedLeg, DayPlan, MgrsZoneSquare } from '../types/planner';

let maplibreConfigured = false;
function ensureMaplibreConfigured() {
  if (!maplibreConfigured) {
    // Explicitly point MapLibre v6 to the static worker asset so Vite dev & GitHub Pages never fail to spawn GeoJSON workers
    const workerUrl = new URL('./maplibre-gl-worker.mjs', window.location.href).toString();
    maplibregl.setWorkerUrl(workerUrl);

    const protocol = new Protocol();
    maplibregl.addProtocol('pmtiles', protocol.tile);
    maplibreConfigured = true;
  }
}

export type MapClickTool = 'add-cp' | 'add-wp' | 'pan';

type MapSelection =
  | { kind: 'leg'; legKey: string; fromIdx: number; toIdx: number }
  | { kind: 'wp'; legKey: string; wpId: string; legLabel: string }
  | { kind: 'cp'; cpId: string; idx: number }
  | null;

interface ProjectedLegPath {
  legKey: string;
  label: string;
  fromIdx: number;
  toIdx: number;
  mode: 'snap' | 'direct';
  snapFallback: boolean;
  isPreview: boolean;
  d: string;
  arrowTransforms: string[];
  midScreenPt: { x: number; y: number } | null;
  distanceKm: number;
}

function pointToPolylineDistMetersHk80(
  pe: number,
  pn: number,
  coordsWgs84: [number, number][]
): number {
  if (coordsWgs84.length === 0) return Infinity;
  if (coordsWgs84.length === 1) {
    const [ae, an] = lngLatToHk80(coordsWgs84[0][0], coordsWgs84[0][1]);
    return Math.hypot(pe - ae, pn - an);
  }
  let best = Infinity;
  let prev = lngLatToHk80(coordsWgs84[0][0], coordsWgs84[0][1]);
  for (let i = 1; i < coordsWgs84.length; i++) {
    const cur = lngLatToHk80(coordsWgs84[i][0], coordsWgs84[i][1]);
    const vx = cur[0] - prev[0];
    const vy = cur[1] - prev[1];
    const l2 = vx * vx + vy * vy;
    const t =
      l2 > 1e-4 ? Math.max(0, Math.min(1, ((pe - prev[0]) * vx + (pn - prev[1]) * vy) / l2)) : 0;
    const d = Math.hypot(pe - (prev[0] + t * vx), pn - (prev[1] + t * vy));
    if (d < best) best = d;
    prev = cur;
  }
  return best;
}

interface MapCanvasProps {
  day: DayPlan;
  computedLegs: ComputedLeg[];
  showMgrsGrid: boolean;
  highlightedCpId: string | null;
  flyToTarget: { lng: number; lat: number; ts: number } | null;
  canUndo: boolean;
  isCompactMobile?: boolean;
  onUndo: () => void;
  onClearDayRoute: () => void;
  onToggleMgrsGrid: () => void;
  onAddCheckpoint: (lng: number, lat: number) => void;
  onInsertCheckpointAfter: (afterCpId: string, lng: number, lat: number) => void;
  onMoveCheckpoint: (cpId: string, lng: number, lat: number) => void;
  onDeleteCheckpoint: (cpId: string) => void;
  onInsertWaypointOnNearestLeg: (lng: number, lat: number) => void;
  onInsertWaypointAt: (legKey: string, insertIndex: number, lng: number, lat: number) => void;
  onMoveWaypoint: (legKey: string, wpId: string, lng: number, lat: number) => void;
  onDeleteWaypoint: (legKey: string, wpId: string) => void;
  onPromoteWaypointToCheckpoint: (legKey: string, wpId: string) => void;
  onClearLegWaypoints: (legKey: string) => void;
  onToggleLegMode: (legKey: string) => void;
  onSelectCheckpoint: (cpId: string) => void;
  onOpenRouteChartForCp?: (cpId: string) => void;
}

export const MapCanvas: React.FC<MapCanvasProps> = ({
  day,
  computedLegs,
  showMgrsGrid,
  highlightedCpId,
  flyToTarget,
  canUndo,
  isCompactMobile = false,
  onUndo,
  onClearDayRoute,
  onToggleMgrsGrid,
  onAddCheckpoint,
  onInsertCheckpointAfter,
  onMoveCheckpoint,
  onDeleteCheckpoint,
  onInsertWaypointAt,
  onMoveWaypoint,
  onDeleteWaypoint,
  onPromoteWaypointToCheckpoint,
  onClearLegWaypoints,
  onToggleLegMode,
  onSelectCheckpoint,
  onOpenRouteChartForCp,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const cpMarkersRef = useRef<maplibregl.Marker[]>([]);
  const wpMarkersRef = useRef<maplibregl.Marker[]>([]);
  const gridLabelMarkersRef = useRef<maplibregl.Marker[]>([]);

  const [tool, setTool] = useState<MapClickTool>('add-cp');
  const toolRef = useRef<MapClickTool>('add-cp');
  toolRef.current = tool;

  const [selection, setSelection] = useState<MapSelection>(null);
  const [hoveredLeg, setHoveredLeg] = useState<{
    legKey: string;
    fromIdx: number;
    toIdx: number;
  } | null>(null);
  const [showJumpSearch, setShowJumpSearch] = useState<boolean>(false);
  const [viewTick, setViewTick] = useState<number>(0);

  const suppressNextMapClickRef = useRef<boolean>(false);

  // Smart waypoint attachment for "+ 繞道點" tool:
  // 1) If a route leg is currently selected/highlighted, attach to that selected leg;
  // 2) Otherwise attach to whichever rendered route leg polyline is closest to the click;
  // 3) Insert in travel sequence along the leg if multiple waypoints exist on that leg.
  const handleSmartInsertWaypoint = useCallback(
    (lng: number, lat: number) => {
      const cps = day.checkpoints;
      if (cps.length < 2) return;

      const [pe, pn] = lngLatToHk80(lng, lat);
      const computedMap = new Map<string, ComputedLeg>();
      for (const cl of computedLegs) {
        computedMap.set(getLegKey(cl.fromCpId, cl.toCpId), cl);
      }

      let targetLegIdx = -1;
      if (selection?.kind === 'leg') {
        const idx = cps.findIndex(
          (c, i) =>
            i < cps.length - 1 && getLegKey(c.id, cps[i + 1].id) === selection.legKey
        );
        if (idx >= 0) targetLegIdx = idx;
      }

      if (targetLegIdx < 0) {
        let bestDist = Infinity;
        targetLegIdx = cps.length - 2;
        for (let i = 0; i < cps.length - 1; i++) {
          const key = getLegKey(cps[i].id, cps[i + 1].id);
          const custom = day.legs[key] || { mode: 'snap', waypoints: [] };
          const comp = computedMap.get(key);
          const poly: [number, number][] =
            comp && comp.geometry.length >= 2
              ? comp.geometry
              : [
                  [cps[i].lng, cps[i].lat],
                  ...custom.waypoints.map((w): [number, number] => [w.lng, w.lat]),
                  [cps[i + 1].lng, cps[i + 1].lat],
                ];
          const d = pointToPolylineDistMetersHk80(pe, pn, poly);
          if (d < bestDist) {
            bestDist = d;
            targetLegIdx = i;
          }
        }
      }

      const fromCp = cps[targetLegIdx];
      const toCp = cps[targetLegIdx + 1];
      const legKey = getLegKey(fromCp.id, toCp.id);
      const custom = day.legs[legKey] || { mode: 'snap', waypoints: [] };
      const wps = custom.waypoints;

      if (wps.length === 0) {
        onInsertWaypointAt(legKey, 0, lng, lat);
        return;
      }

      // Split the rendered leg geometry monotonically at existing waypoints so the new waypoint inserts in travel order
      const comp = computedMap.get(legKey);
      const fullGeom: [number, number][] =
        comp && comp.geometry.length >= 2
          ? comp.geometry
          : [
              [fromCp.lng, fromCp.lat],
              ...wps.map((w): [number, number] => [w.lng, w.lat]),
              [toCp.lng, toCp.lat],
            ];

      const splitIndices: number[] = [0];
      let searchStart = 0;
      for (const wp of wps) {
        const [we, wn] = lngLatToHk80(wp.lng, wp.lat);
        let bestV = searchStart;
        let bestD = Infinity;
        for (let v = searchStart; v < fullGeom.length; v++) {
          const [ve, vn] = lngLatToHk80(fullGeom[v][0], fullGeom[v][1]);
          const d = Math.hypot(ve - we, vn - wn);
          if (d < bestD) {
            bestD = d;
            bestV = v;
          }
        }
        splitIndices.push(bestV);
        searchStart = bestV;
      }
      splitIndices.push(fullGeom.length - 1);

      let bestSpan = wps.length;
      let bestSpanDist = Infinity;
      for (let s = 0; s < splitIndices.length - 1; s++) {
        const i0 = splitIndices[s];
        const i1 = Math.max(i0 + 1, Math.min(fullGeom.length - 1, splitIndices[s + 1]));
        const slice = fullGeom.slice(i0, i1 + 1);
        const d = pointToPolylineDistMetersHk80(pe, pn, slice);
        if (d < bestSpanDist) {
          bestSpanDist = d;
          bestSpan = s;
        }
      }

      onInsertWaypointAt(legKey, bestSpan, lng, lat);
    },
    [day.checkpoints, day.legs, computedLegs, selection, onInsertWaypointAt]
  );

  const callbacksRef = useRef({
    onAddCheckpoint,
    handleSmartInsertWaypoint,
  });
  callbacksRef.current = {
    onAddCheckpoint,
    handleSmartInsertWaypoint,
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

  const bumpRender = useCallback(() => {
    setViewTick((t) => (t + 1) % 1000000);
  }, []);

  const updateGridOverlay = useCallback((map: maplibregl.Map, visible: boolean) => {
    const src = map.getSource('mgrs-grid-lines') as maplibregl.GeoJSONSource | undefined;
    gridLabelMarkersRef.current.forEach((m) => m.remove());
    gridLabelMarkersRef.current = [];

    if (!visible || map.getZoom() < 11.2) {
      if (src) {
        src.setData({
          type: 'FeatureCollection',
          features: [],
        } as unknown as Parameters<typeof src.setData>[0]);
      }
      return;
    }

    const b = map.getBounds();
    const { lines, labels } = buildMgrs1kmGridGeoJson({
      west: b.getWest(),
      south: b.getSouth(),
      east: b.getEast(),
      north: b.getNorth(),
    });
    if (src) {
      src.setData(lines as unknown as Parameters<typeof src.setData>[0]);
    }

    if (map.getZoom() >= 12.2 && labels.features.length <= 64) {
      for (const f of labels.features) {
        const el = document.createElement('div');
        el.style.cssText =
          'padding:1px 3px;background:rgba(255,255,255,0.84);border:1px solid rgba(36,82,168,0.42);' +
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
  }, []);

  useEffect(() => {
    ensureMaplibreConfigured();
    if (!containerRef.current || mapRef.current) return;

    const pmtilesUrl = new URL('./data/ib20000.pmtiles', window.location.href).toString();

    const map = new maplibregl.Map({
      container: containerRef.current,
      maxBounds: [
        [113.76, 22.1],
        [114.52, 22.61],
      ],
      center: [114.165, 22.375],
      zoom: 13.0,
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
              'raster-fade-duration': 100,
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
              'line-width': 0.9,
              'line-opacity': 0.58,
            },
          },
          {
            id: 'mgrs-grid-10km',
            type: 'line',
            source: 'mgrs-grid-lines',
            filter: ['==', ['get', 'kind'], 'major'],
            paint: {
              'line-color': '#1a3d82',
              'line-width': 1.7,
              'line-opacity': 0.8,
            },
          },
          {
            id: 'mgrs-zone-boundary',
            type: 'line',
            source: 'mgrs-grid-lines',
            filter: ['==', ['get', 'kind'], 'zoneBoundary'],
            paint: {
              'line-color': '#8b1e66',
              'line-width': 2.2,
              'line-dasharray': [4, 2],
              'line-opacity': 0.85,
            },
          },
        ],
      },
    });

    map.addControl(new maplibregl.NavigationControl({ showCompass: true }), 'top-right');
    map.addControl(new maplibregl.ScaleControl({ maxWidth: 120, unit: 'metric' }), 'bottom-right');

    const markReady = () => {
      if (map.getSource('mgrs-grid-lines')) {
        setMapReady(true);
        updateGridOverlay(map, true);
        bumpRender();
      }
    };

    map.on('style.load', markReady);
    map.on('load', markReady);
    map.on('move', bumpRender);
    map.on('zoom', bumpRender);
    map.on('resize', bumpRender);
    if (map.isStyleLoaded() || map.getSource('mgrs-grid-lines')) {
      markReady();
    }
    const readyTimer = window.setTimeout(markReady, 120);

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
      if (suppressNextMapClickRef.current) {
        suppressNextMapClickRef.current = false;
        return;
      }

      const { lng, lat } = ev.lngLat;
      if (toolRef.current === 'pan') {
        setSelection(null);
        return;
      }
      if (toolRef.current === 'add-cp') {
        callbacksRef.current.onAddCheckpoint(lng, lat);
      } else if (toolRef.current === 'add-wp') {
        callbacksRef.current.handleSmartInsertWaypoint(lng, lat);
      }
    });

    const ro = new ResizeObserver(() => {
      map.resize();
      bumpRender();
    });
    ro.observe(containerRef.current);

    mapRef.current = map;

    return () => {
      ro.disconnect();
      window.clearTimeout(readyTimer);
      map.remove();
      mapRef.current = null;
    };
  }, [bumpRender, updateGridOverlay]);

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
  }, [mapReady, showMgrsGrid, updateGridOverlay]);

  // Clear stale selection if CPs or active day changed
  useEffect(() => {
    if (!selection) return;
    if (selection.kind === 'cp' && !day.checkpoints.some((c) => c.id === selection.cpId)) {
      setSelection(null);
    }
    if (
      selection.kind === 'leg' &&
      !day.checkpoints.some(
        (c, i) =>
          i < day.checkpoints.length - 1 &&
          getLegKey(c.id, day.checkpoints[i + 1].id) === selection.legKey
      )
    ) {
      setSelection(null);
    }
  }, [day.id, day.checkpoints, selection]);

  // Project every route leg into crisp main-thread SVG coordinates with directional arrows & midpoint
  const projectedLegs = useMemo<ProjectedLegPath[]>(() => {
    void viewTick;
    const map = mapRef.current;
    if (!map || day.checkpoints.length < 2) return [];

    const computedMap = new Map<string, ComputedLeg>();
    for (const cl of computedLegs) {
      computedMap.set(getLegKey(cl.fromCpId, cl.toCpId), cl);
    }

    const results: ProjectedLegPath[] = [];

    for (let i = 0; i < day.checkpoints.length - 1; i++) {
      const fromCp = day.checkpoints[i];
      const toCp = day.checkpoints[i + 1];
      const legKey = getLegKey(fromCp.id, toCp.id);
      const label = `${getCpLabel(i)} → ${getCpLabel(i + 1)}`;
      const custom = day.legs[legKey] || { mode: 'snap', waypoints: [] };
      const computed = computedMap.get(legKey);

      const coords: [number, number][] =
        computed && computed.geometry.length >= 2
          ? computed.geometry
          : [
              [fromCp.lng, fromCp.lat],
              ...custom.waypoints.map((w): [number, number] => [w.lng, w.lat]),
              [toCp.lng, toCp.lat],
            ];

      const screenPts = coords.map(([lng, lat]) => map.project([lng, lat]));
      if (screenPts.length < 2) continue;

      const d = screenPts
        .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
        .join(' ');

      let totalPx = 0;
      const segLengths: number[] = [];
      for (let k = 1; k < screenPts.length; k++) {
        const sl = Math.hypot(
          screenPts[k].x - screenPts[k - 1].x,
          screenPts[k].y - screenPts[k - 1].y
        );
        segLengths.push(sl);
        totalPx += sl;
      }

      const pointAtFraction = (frac: number): { x: number; y: number; angleDeg: number } | null => {
        if (totalPx < 1) return null;
        const target = totalPx * frac;
        let acc = 0;
        for (let k = 0; k < segLengths.length; k++) {
          if (acc + segLengths[k] >= target && segLengths[k] > 0.5) {
            const t = (target - acc) / segLengths[k];
            const x = screenPts[k].x + t * (screenPts[k + 1].x - screenPts[k].x);
            const y = screenPts[k].y + t * (screenPts[k + 1].y - screenPts[k].y);
            const angleDeg =
              (Math.atan2(
                screenPts[k + 1].y - screenPts[k].y,
                screenPts[k + 1].x - screenPts[k].x
              ) *
                180) /
              Math.PI;
            return { x, y, angleDeg };
          }
          acc += segLengths[k];
        }
        return null;
      };

      const arrowTransforms: string[] = [];
      if (totalPx > 46) {
        const arrowCount = Math.min(5, Math.max(1, Math.floor(totalPx / 190)));
        for (let a = 1; a <= arrowCount; a++) {
          const frac = arrowCount === 1 ? 0.54 : a / (arrowCount + 1);
          const sample = pointAtFraction(frac);
          if (sample) {
            arrowTransforms.push(
              `translate(${sample.x.toFixed(1)}, ${sample.y.toFixed(1)}) rotate(${sample.angleDeg.toFixed(1)})`
            );
          }
        }
      }

      const midSample = pointAtFraction(0.5);

      results.push({
        legKey,
        label,
        fromIdx: i,
        toIdx: i + 1,
        mode: custom.mode,
        snapFallback: Boolean(computed?.snapFallback && custom.mode === 'snap'),
        isPreview: !computed,
        d,
        arrowTransforms,
        midScreenPt: midSample ? { x: midSample.x, y: midSample.y } : null,
        distanceKm: computed?.distanceKm ?? 0,
      });
    }

    return results;
  }, [day.checkpoints, day.legs, computedLegs, viewTick]);

  // Render draggable Checkpoint pins & user-added Detour Waypoint dots (clean map: NO "+" mid-leg clutter!)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    cpMarkersRef.current.forEach((m) => m.remove());
    cpMarkersRef.current = [];
    wpMarkersRef.current.forEach((m) => m.remove());
    wpMarkersRef.current = [];

    // 1. Checkpoints (SP, 1, 2...)
    day.checkpoints.forEach((cp: Checkpoint, idx: number) => {
      const label = getCpLabel(idx);
      const isSelected =
        highlightedCpId === cp.id || (selection?.kind === 'cp' && selection.cpId === cp.id);
      const el = document.createElement('div');
      el.className =
        `cp-map-marker` +
        (idx === 0 ? ' is-sp' : '') +
        (isSelected ? ' highlighted' : '');
      el.textContent = label;
      el.title = `${label} (${cp.mgrsZone} ${formatMgrs8Display(cp.mgrs8Digit)}) — 點擊開啟選項，拖曳移動位置`;
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        suppressNextMapClickRef.current = true;
        window.setTimeout(() => {
          suppressNextMapClickRef.current = false;
        }, 80);
        onSelectCheckpoint(cp.id);
        setSelection({ kind: 'cp', cpId: cp.id, idx });
      });

      const marker = new maplibregl.Marker({ element: el, draggable: true })
        .setLngLat([cp.lng, cp.lat])
        .addTo(map);

      marker.on('drag', bumpRender);
      marker.on('dragend', () => {
        const pos = marker.getLngLat();
        onMoveCheckpoint(cp.id, pos.lng, pos.lat);
      });

      cpMarkersRef.current.push(marker);
    });

    // 2. User-placed Detour Waypoint dots (added via top toolbar "+ 繞道點")
    for (let i = 0; i < day.checkpoints.length - 1; i++) {
      const fromCp = day.checkpoints[i];
      const toCp = day.checkpoints[i + 1];
      const legKey = getLegKey(fromCp.id, toCp.id);
      const legLabel = `${getCpLabel(i)} → ${getCpLabel(i + 1)}`;
      const custom = day.legs[legKey] || { mode: 'snap', waypoints: [] };

      custom.waypoints.forEach((wp) => {
        const el = document.createElement('div');
        const isWpSelected = selection?.kind === 'wp' && selection.wpId === wp.id;
        el.className = `wp-map-marker${isWpSelected ? ' selected' : ''}`;
        el.title = `繞道途經點 (${legLabel}) — 拖曳微調路線，點擊刪除或升級為 CP`;
        el.addEventListener('click', (e) => {
          e.stopPropagation();
          suppressNextMapClickRef.current = true;
          window.setTimeout(() => {
            suppressNextMapClickRef.current = false;
          }, 80);
          setSelection({ kind: 'wp', legKey, wpId: wp.id, legLabel });
        });
        el.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          e.stopPropagation();
          onDeleteWaypoint(legKey, wp.id);
        });

        const marker = new maplibregl.Marker({ element: el, draggable: true })
          .setLngLat([wp.lng, wp.lat])
          .addTo(map);

        marker.on('drag', bumpRender);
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
    selection,
    bumpRender,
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
      if (isCompactMobile) setShowJumpSearch(false);
    }
  };

  const buildLegDetail = useCallback(
    (target: { legKey: string; fromIdx: number; toIdx: number } | null) => {
      if (!target) return null;
      const fromCp = day.checkpoints[target.fromIdx];
      const toCp = day.checkpoints[target.toIdx];
      if (!fromCp || !toCp) return null;
      const custom = day.legs[target.legKey] || { mode: 'snap', waypoints: [] };
      const comp = computedLegs.find((l) => getLegKey(l.fromCpId, l.toCpId) === target.legKey);
      const midPt =
        comp && comp.geometry.length >= 2
          ? comp.geometry[Math.floor(comp.geometry.length / 2)]
          : ([(fromCp.lng + toCp.lng) / 2, (fromCp.lat + toCp.lat) / 2] as [number, number]);
      const snapFallback = Boolean(comp?.snapFallback && custom.mode === 'snap');
      const statusText =
        custom.mode === 'direct'
          ? '手動直線越野'
          : snapFallback
            ? '⚠ 未接通山徑 (自動直線)'
            : '沿山徑/道路貼合';
      return {
        legKey: target.legKey,
        fromCp,
        label: `${getCpLabel(target.fromIdx)} → ${getCpLabel(target.toIdx)}`,
        mode: custom.mode,
        snapFallback,
        statusText,
        wpCount: custom.waypoints.length,
        distanceKm: comp?.distanceKm ?? 0,
        ascentM: comp?.ascentM ?? 0,
        descentM: comp?.descentM ?? 0,
        movingTimeMins: comp?.movingTimeMins ?? 0,
        midPt,
      };
    },
    [day.checkpoints, day.legs, computedLegs]
  );

  const selectedLegDetail = useMemo(
    () => (selection?.kind === 'leg' ? buildLegDetail(selection) : null),
    [selection, buildLegDetail]
  );

  const hoveredLegDetail = useMemo(
    () => (!selection && hoveredLeg ? buildLegDetail(hoveredLeg) : null),
    [selection, hoveredLeg, buildLegDetail]
  );

  const selectedCpDetail = useMemo(() => {
    if (selection?.kind !== 'cp') return null;
    const cp = day.checkpoints.find((c) => c.id === selection.cpId);
    if (!cp) return null;
    return { cp, label: getCpLabel(selection.idx) };
  }, [selection, day.checkpoints]);

  const fallbackWarningLegs = useMemo(
    () => projectedLegs.filter((l) => l.snapFallback && l.midScreenPt !== null),
    [projectedLegs]
  );

  return (
    <section className="map-pane" aria-label="1:20,000 iB20000 地形圖規劃區">
      <div className="map-floating-toolbar">
        <div className="map-tool-group" role="toolbar" aria-label="地圖繪製工具">
          <button
            id="tool-add-cp-btn"
            type="button"
            className={`map-tool-btn ${tool === 'add-cp' ? 'active' : ''}`}
            onClick={() => setTool('add-cp')}
            title="點擊地圖依序新增控制點 (SP, 1, 2...)"
          >
            <MapPin size={14} />
            <span>+ 控制點</span>
          </button>
          <button
            id="tool-add-wp-btn"
            type="button"
            className={`map-tool-btn ${tool === 'add-wp' ? 'active' : ''}`}
            onClick={() => setTool('add-wp')}
            title="點擊地圖插入繞道途經點（自動吸附至最近或已選取路段，不新增行程表 CP）"
          >
            <GitBranch size={14} />
            <span>+ 繞道點</span>
          </button>
          <button
            id="tool-pan-btn"
            type="button"
            className={`map-tool-btn ${tool === 'pan' ? 'active' : ''}`}
            onClick={() => setTool('pan')}
            title="平移地圖模式 (避免誤觸新增點位)"
          >
            <Hand size={14} />
            <span>平移</span>
          </button>
          <button
            id="undo-route-btn"
            type="button"
            className="map-tool-btn"
            disabled={!canUndo}
            onClick={onUndo}
            title="復原上一步操作"
            style={{ opacity: canUndo ? 1 : 0.42 }}
          >
            <Undo2 size={14} />
            <span>復原</span>
          </button>
          <button
            id="toggle-mgrs-search-btn"
            type="button"
            className={`map-tool-btn ${showJumpSearch ? 'active' : ''}`}
            onClick={() => setShowJumpSearch((v) => !v)}
            title="以 MGRS 坐標搜尋定位"
          >
            <Search size={14} />
            <span className="hide-xs">坐標</span>
          </button>
          <button
            id="toggle-mgrs-grid-btn"
            type="button"
            className={`map-tool-btn ${showMgrsGrid ? 'active' : ''}`}
            onClick={onToggleMgrsGrid}
            title="顯示或隱藏 1km MGRS 方格網"
          >
            <Grid size={14} />
            <span className="hide-xs">網格</span>
          </button>
          {day.checkpoints.length > 0 && (
            <button
              id="clear-day-route-btn"
              type="button"
              className="map-tool-btn danger-subtle"
              onClick={() => {
                setSelection(null);
                onClearDayRoute();
              }}
              title="清空本日所有控制點（可按復原還原）"
            >
              <Trash2 size={13} />
            </button>
          )}
        </div>

        {tool === 'add-wp' && day.checkpoints.length >= 2 && (
          <div className="wp-mode-hint-pill">
            {selectedLegDetail
              ? `點擊地圖即可為「${selectedLegDetail.label}」加入繞道點（可拖曳紫點微調）`
              : '點擊地圖欲途經的山徑或街道，即自動為最近路段加入繞道點'}
          </div>
        )}

        {showJumpSearch && (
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
            <button
              type="button"
              onClick={() => setShowJumpSearch(false)}
              style={{ background: 'transparent', color: '#556', padding: '0 4px' }}
              aria-label="關閉搜尋"
            >
              <X size={13} />
            </button>
          </form>
        )}
      </div>

      {/* Hover Preview Compact Leg Info Bar (clean by default, appears on hover when nothing is pinned) */}
      {hoveredLegDetail && (
        <div
          className="map-selection-bar hover-preview"
          role="status"
          aria-live="polite"
        >
          <div className="sel-title">
            <strong>路段 {hoveredLegDetail.label}</strong>
            <span>
              {hoveredLegDetail.distanceKm.toFixed(2)} km · +{hoveredLegDetail.ascentM}m / -
              {hoveredLegDetail.descentM}m · {hoveredLegDetail.movingTimeMins} mins ·{' '}
              {hoveredLegDetail.statusText}
            </span>
          </div>
        </div>
      )}

      {/* Pinned Compact Leg Info & Edit Bar (when a route leg is tapped/clicked) */}
      {selectedLegDetail && (
        <div className="map-selection-bar" role="region" aria-label="路段資訊與編輯工具">
          <div className="sel-title">
            <strong>路段 {selectedLegDetail.label}</strong>
            <span>
              {selectedLegDetail.distanceKm.toFixed(2)} km · +{selectedLegDetail.ascentM}m / -
              {selectedLegDetail.descentM}m · {selectedLegDetail.movingTimeMins}m ·{' '}
              {selectedLegDetail.statusText}
            </span>
          </div>
          <div className="sel-actions">
            <button
              type="button"
              className="sel-btn primary"
              onClick={() => onToggleLegMode(selectedLegDetail.legKey)}
            >
              {selectedLegDetail.mode === 'snap' ? '改為直線越野' : '改為路徑自動貼合'}
            </button>
            <button
              type="button"
              className="sel-btn"
              onClick={() => {
                onInsertCheckpointAfter(
                  selectedLegDetail.fromCp.id,
                  selectedLegDetail.midPt[0],
                  selectedLegDetail.midPt[1]
                );
                setSelection(null);
              }}
            >
              <MapPin size={12} /> 中間加 CP
            </button>
            {selectedLegDetail.wpCount > 0 && (
              <button
                type="button"
                className="sel-btn danger"
                onClick={() => onClearLegWaypoints(selectedLegDetail.legKey)}
              >
                清除繞道 ({selectedLegDetail.wpCount})
              </button>
            )}
            <button
              type="button"
              className="sel-close"
              onClick={() => setSelection(null)}
              aria-label="關閉"
            >
              <X size={14} />
            </button>
          </div>
        </div>
      )}

      {selection?.kind === 'wp' && (
        <div className="map-selection-bar" role="region" aria-label="繞道點編輯工具">
          <div className="sel-title">
            <strong>繞道途經點 ({selection.legLabel})</strong>
            <span>可拖曳紫點微調路線</span>
          </div>
          <div className="sel-actions">
            <button
              type="button"
              className="sel-btn"
              onClick={() => {
                onPromoteWaypointToCheckpoint(selection.legKey, selection.wpId);
                setSelection(null);
              }}
            >
              升級為控制點 (CP)
            </button>
            <button
              type="button"
              className="sel-btn danger"
              onClick={() => {
                onDeleteWaypoint(selection.legKey, selection.wpId);
                setSelection(null);
              }}
            >
              <Trash2 size={12} /> 刪除此繞道點
            </button>
            <button
              type="button"
              className="sel-close"
              onClick={() => setSelection(null)}
              aria-label="關閉"
            >
              <X size={14} />
            </button>
          </div>
        </div>
      )}

      {selectedCpDetail && (
        <div className="map-selection-bar" role="region" aria-label="控制點編輯工具">
          <div className="sel-title">
            <strong>
              {selectedCpDetail.label === 'SP' ? '起點 SP' : `控制點 CP ${selectedCpDetail.label}`}
            </strong>
            <span>
              {selectedCpDetail.cp.mgrsZone} {formatMgrs8Display(selectedCpDetail.cp.mgrs8Digit)} ·{' '}
              {selectedCpDetail.cp.elevationM}m
            </span>
          </div>
          <div className="sel-actions">
            {onOpenRouteChartForCp && (
              <button
                type="button"
                className="sel-btn primary"
                onClick={() => onOpenRouteChartForCp(selectedCpDetail.cp.id)}
              >
                填寫描述/備註
              </button>
            )}
            <button
              type="button"
              className="sel-btn danger"
              onClick={() => {
                onDeleteCheckpoint(selectedCpDetail.cp.id);
                setSelection(null);
              }}
            >
              <Trash2 size={12} /> 刪除此點
            </button>
            <button
              type="button"
              className="sel-close"
              onClick={() => setSelection(null)}
              aria-label="關閉"
            >
              <X size={14} />
            </button>
          </div>
        </div>
      )}

      <div ref={containerRef} id="ib20000-map-canvas" className="map-container-inner" />

      {/* Main-Thread Crisp White-Haloed Deep-Purple (#6d28d9) SVG Route Polyline Overlay */}
      <svg className="map-route-svg-overlay" aria-hidden="true">
        {projectedLegs.map((leg) => {
          const isLegSelected = selection?.kind === 'leg' && selection.legKey === leg.legKey;
          const isLegHovered = hoveredLeg?.legKey === leg.legKey;
          const routePurple = '#6d28d9';
          const fallbackAmber = '#d97706';

          return (
            <g key={leg.legKey}>
              {/* Wide transparent touch/hover/click hit target */}
              <path
                d={leg.d}
                fill="none"
                stroke="transparent"
                strokeWidth={22}
                strokeLinecap="round"
                strokeLinejoin="round"
                className="route-leg-hit-target"
                onMouseEnter={() =>
                  setHoveredLeg({
                    legKey: leg.legKey,
                    fromIdx: leg.fromIdx,
                    toIdx: leg.toIdx,
                  })
                }
                onMouseLeave={() =>
                  setHoveredLeg((prev) => (prev?.legKey === leg.legKey ? null : prev))
                }
                onClick={(e) => {
                  e.stopPropagation();
                  // If user is in "+ 繞道點" tool and clicks directly on a route leg, insert waypoint at that click coordinate!
                  if (toolRef.current === 'add-wp' && mapRef.current && containerRef.current) {
                    const rect = containerRef.current.getBoundingClientRect();
                    const ll = mapRef.current.unproject([
                      e.clientX - rect.left,
                      e.clientY - rect.top,
                    ]);
                    suppressNextMapClickRef.current = true;
                    window.setTimeout(() => {
                      suppressNextMapClickRef.current = false;
                    }, 100);
                    handleSmartInsertWaypoint(ll.lng, ll.lat);
                    return;
                  }
                  suppressNextMapClickRef.current = true;
                  window.setTimeout(() => {
                    suppressNextMapClickRef.current = false;
                  }, 100);
                  setSelection({
                    kind: 'leg',
                    legKey: leg.legKey,
                    fromIdx: leg.fromIdx,
                    toIdx: leg.toIdx,
                  });
                }}
              />

              {/* Selection / hover highlight ring */}
              {(isLegSelected || isLegHovered) && (
                <path
                  d={leg.d}
                  fill="none"
                  stroke={isLegSelected ? '#facc15' : '#c4b5fd'}
                  strokeWidth={isLegSelected ? 12 : 10}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  opacity={0.85}
                  style={{ pointerEvents: 'none' }}
                />
              )}

              {/* High-contrast white halo so route stands out cleanly against iB20000 roads, contours & MGRS grid */}
              <path
                d={leg.d}
                fill="none"
                stroke="#ffffff"
                strokeWidth={7.8}
                strokeLinecap="round"
                strokeLinejoin="round"
                opacity={0.95}
                style={{ pointerEvents: 'none' }}
              />

              {/* Route Stroke:
                  1) Snapped path: solid deep purple (#6d28d9)
                  2) Manual 直線越野: dashed deep purple (#6d28d9, 10 6)
                  3) Failed auto-snap fallback: alternating dotted purple-amber (#6d28d9 + #d97706) */}
              {leg.snapFallback ? (
                <>
                  <path
                    d={leg.d}
                    fill="none"
                    stroke={routePurple}
                    strokeWidth={4.5}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeDasharray="2 10"
                    style={{ pointerEvents: 'none' }}
                  />
                  <path
                    d={leg.d}
                    fill="none"
                    stroke={fallbackAmber}
                    strokeWidth={4.5}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeDasharray="2 10"
                    strokeDashoffset={6}
                    style={{ pointerEvents: 'none' }}
                  />
                </>
              ) : (
                <path
                  d={leg.d}
                  fill="none"
                  stroke={routePurple}
                  strokeWidth={4.4}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeDasharray={
                    leg.isPreview ? '4 6' : leg.mode === 'direct' ? '10 7' : undefined
                  }
                  style={{ pointerEvents: 'none' }}
                />
              )}

              {/* Directional Chevron Arrows along the leg */}
              {leg.arrowTransforms.map((tr, ai) => (
                <g key={ai} transform={tr} style={{ pointerEvents: 'none' }}>
                  <polygon
                    points="-5.5,-5.2 6.5,0 -5.5,5.2 -2.2,0"
                    fill={leg.snapFallback ? fallbackAmber : routePurple}
                    stroke="#ffffff"
                    strokeWidth="1.6"
                    strokeLinejoin="round"
                  />
                </g>
              ))}
            </g>
          );
        })}
      </svg>

      {/* Automatic Warning Badge ONLY when a leg failed to snap to any connected trail/road */}
      {fallbackWarningLegs.map((leg) =>
        leg.midScreenPt ? (
          <button
            key={`warn-${leg.legKey}`}
            type="button"
            className="snap-fallback-map-badge"
            style={{
              left: `${leg.midScreenPt.x}px`,
              top: `${leg.midScreenPt.y}px`,
            }}
            onClick={(e) => {
              e.stopPropagation();
              setSelection({
                kind: 'leg',
                legKey: leg.legKey,
                fromIdx: leg.fromIdx,
                toIdx: leg.toIdx,
              });
            }}
            title="未能找到相連山徑或道路，已暫以直線計算；可按上方「+ 繞道點」引導路線"
          >
            <AlertTriangle size={12} />
            <span>{leg.label} 未接通路徑(直線)</span>
          </button>
        ) : null
      )}

      <div className="map-status-hud" id="map-cursor-mgrs-hud">
        <Navigation size={12} color="#f3c969" />
        <span>
          {cursorHud.zone} {cursorHud.digits}
        </span>
        {cursorHud.elevM !== null && <span>· {cursorHud.elevM}m</span>}
      </div>

      <div className="map-landsd-credit">
        <span className="desktop-only-inline">© 地政總署 1:20,000 iB20000 &amp; 5m DTM</span>
        <span className="mobile-only-inline">© 地政總署 iB20000</span>
      </div>
    </section>
  );
};
