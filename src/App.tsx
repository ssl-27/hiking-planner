import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Calendar,
  Columns2,
  Compass,
  Download,
  FileSpreadsheet,
  FolderOpen,
  Gauge,
  Map as MapIcon,
  Maximize2,
  MoreHorizontal,
  Mountain,
  PanelLeftClose,
  PanelRightClose,
  Plus,
  Printer,
  Share2,
  Sun,
  Table,
  Upload,
  X,
} from 'lucide-react';
import { ElevationProfilePanel } from './components/ElevationProfilePanel';
import { MapCanvas } from './components/MapCanvas';
import { RouteChartPanel } from './components/RouteChartPanel';
import { downloadPlannerA4Pdf } from './lib/exportPdf';
import { downloadRouteChartXlsx, exportToGoogleSheetsInDrive } from './lib/exportSpreadsheet';
import { fetchHkoDayInfo, findNearestTideStation, HKO_TIDE_STATIONS } from './lib/hko';
import { lngLatToHk80, lngLatToMgrs8, mgrsToLngLat } from './lib/mgrs';
import {
  computeDayRoute,
  getLegKey,
  type ComputedDaySummary,
} from './lib/routeCalculator';
import { spatialEngine } from './lib/spatialData';
import {
  createDefaultProject,
  createEmptyDayPlan,
  decodeProjectFromUrlHash,
  encodeProjectToShareUrl,
  exportDayOrProjectGpx,
  importCheckpointsFromGpx,
  incrementDateIso,
  loadProjectFromLocalStorage,
  saveProjectToLocalStorage,
} from './lib/storage';
import type {
  Checkpoint,
  DayPlan,
  MgrsZoneSquare,
  PlannerProject,
  RouteHeaderMeta,
} from './types/planner';

const GOOGLE_CLIENT_ID_STORAGE = 'hk_scout_google_oauth_client_id';
const MOBILE_BREAKPOINT_PX = 920;

export type DesktopSplitMode = 'balanced' | 'map-wide' | 'sheet-wide' | 'map-full' | 'sheet-full';
export type MobileViewMode = 'map' | 'split' | 'chart' | 'profile';

interface UndoSnapshot {
  days: DayPlan[];
  activeDayId: string;
}

export function App() {
  const [project, setProject] = useState<PlannerProject>(() => {
    return (
      decodeProjectFromUrlHash() ||
      loadProjectFromLocalStorage() ||
      createDefaultProject()
    );
  });

  const projectRef = useRef<PlannerProject>(project);
  projectRef.current = project;

  const [undoStack, setUndoStack] = useState<UndoSnapshot[]>([]);

  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth <= MOBILE_BREAKPOINT_PX : false
  );
  const [desktopSplitMode, setDesktopSplitMode] = useState<DesktopSplitMode>('balanced');
  const [mobileView, setMobileView] = useState<MobileViewMode>('split');

  const [rightTab, setRightTab] = useState<'chart' | 'profile'>('chart');
  const [summariesByDay, setSummariesByDay] = useState<Record<string, ComputedDaySummary>>({});
  const [highlightedCpId, setHighlightedCpId] = useState<string | null>(null);
  const [flyToTarget, setFlyToTarget] = useState<{ lng: number; lat: number; ts: number } | null>(
    null
  );

  const [showPaceModal, setShowPaceModal] = useState(false);
  const [showGoogleModal, setShowGoogleModal] = useState(false);
  const [showMobileActionsModal, setShowMobileActionsModal] = useState(false);
  const [googleClientId, setGoogleClientId] = useState<string>(
    () =>
      (import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined) ||
      localStorage.getItem(GOOGLE_CLIENT_ID_STORAGE) ||
      ''
  );
  const [exportingGoogle, setExportingGoogle] = useState(false);
  const [toast, setToast] = useState<{ text: string; link?: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const onResize = () => {
      setIsMobileViewport(window.innerWidth <= MOBILE_BREAKPOINT_PX);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const showToast = useCallback((text: string, link?: string) => {
    setToast({ text, link });
    setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 6500);
  }, []);

  const recordUndoSnapshot = useCallback(() => {
    const cur = projectRef.current;
    const snap: UndoSnapshot = JSON.parse(
      JSON.stringify({ days: cur.days, activeDayId: cur.activeDayId })
    );
    setUndoStack((prev) => [...prev.slice(-24), snap]);
  }, []);

  const handleUndo = useCallback(() => {
    setUndoStack((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1];
      setProject((cur) => ({
        ...cur,
        days: last.days,
        activeDayId: last.activeDayId,
      }));
      return prev.slice(0, -1);
    });
  }, []);

  const activeDay = useMemo<DayPlan>(() => {
    return project.days.find((d) => d.id === project.activeDayId) || project.days[0];
  }, [project.days, project.activeDayId]);

  const activeSummary: ComputedDaySummary = useMemo(() => {
    return (
      summariesByDay[activeDay.id] || {
        legs: [],
        fullProfile: [],
        totalAscentM: 0,
        totalDescentM: 0,
        totalContoursUp: 0,
        totalContoursDown: 0,
        totalDistanceKm: 0,
        totalMovingMins: 0,
        totalRestMins: 0,
        finalArrivalTime: activeDay.startDepartureTime,
        ascentRateMPerHr:
          project.pace.contourUpMins > 0 ? Math.round((20 / project.pace.contourUpMins) * 60) : 0,
        descentRateMPerHr:
          project.pace.contourDownMins > 0
            ? Math.round((20 / project.pace.contourDownMins) * 60)
            : 0,
      }
    );
  }, [summariesByDay, activeDay, project.pace]);

  // Auto-save to localStorage
  useEffect(() => {
    saveProjectToLocalStorage(project);
  }, [project]);

  // Hydrate missing nearbyFeatures for checkpoints loaded from URL or GPX
  useEffect(() => {
    let cancelled = false;
    const missing = activeDay.checkpoints.filter(
      (c) => !c.nearbyFeatures || c.nearbyFeatures.length === 0
    );
    if (missing.length === 0) return;

    (async () => {
      const updates = await Promise.all(
        missing.map(async (c) => ({
          id: c.id,
          feats: await spatialEngine.detectNearbyScoutFeatures(c.lng, c.lat),
          elev: c.elevationManual
            ? c.elevationM
            : await spatialEngine.sampleElevationLngLat(c.lng, c.lat),
        }))
      );
      if (cancelled) return;
      setProject((prev) => ({
        ...prev,
        days: prev.days.map((d) =>
          d.id !== activeDay.id
            ? d
            : {
                ...d,
                checkpoints: d.checkpoints.map((cp) => {
                  const u = updates.find((x) => x.id === cp.id);
                  return u ? { ...cp, nearbyFeatures: u.feats, elevationM: u.elev } : cp;
                }),
              }
        ),
      }));
    })();

    return () => {
      cancelled = true;
    };
  }, [activeDay.id, activeDay.checkpoints.length]);

  // Recompute routes & contour Naismith summaries across days
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const entries = await Promise.all(
        project.days.map(async (d) => [d.id, await computeDayRoute(d, project.pace)] as const)
      );
      if (!cancelled) {
        setSummariesByDay(Object.fromEntries(entries));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [project.days, project.pace]);

  // Fetch HKO Sunrise / Sunset / Moonrise / Moonset / Nearest-Station Tide & 9-day Forecast
  useEffect(() => {
    let cancelled = false;
    const dateIso = activeDay.header.date;
    if (!dateIso) return;

    const firstCp = activeDay.checkpoints[0];
    const currentCode = activeDay.hko.tideStationCode;
    const station =
      HKO_TIDE_STATIONS.find((s) => s.code === currentCode) ||
      findNearestTideStation(firstCp?.lng, firstCp?.lat);

    fetchHkoDayInfo(dateIso, station).then((info) => {
      if (cancelled) return;
      setProject((prev) => ({
        ...prev,
        days: prev.days.map((d) => (d.id === activeDay.id ? { ...d, hko: info } : d)),
      }));
    });

    return () => {
      cancelled = true;
    };
  }, [activeDay.id, activeDay.header.date, activeDay.hko.tideStationCode]);

  const updateActiveDay = useCallback((updater: (day: DayPlan) => DayPlan) => {
    setProject((prev) => ({
      ...prev,
      days: prev.days.map((d) => (d.id === prev.activeDayId ? updater(d) : d)),
    }));
  }, []);

  // Add Checkpoint at end of route
  const handleAddCheckpoint = useCallback(
    async (lng: number, lat: number) => {
      recordUndoSnapshot();
      const mgrs = lngLatToMgrs8(lng, lat);
      const cpId = `cp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const [elevM, nearbyFeatures] = await Promise.all([
        spatialEngine.sampleElevationLngLat(lng, lat),
        spatialEngine.detectNearbyScoutFeatures(lng, lat),
      ]);

      const newCp: Checkpoint = {
        id: cpId,
        lng,
        lat,
        mgrsZone: mgrs.zoneSquare,
        mgrs8Digit: mgrs.eightDigit,
        description: '',
        elevationM: elevM,
        restMins: 0,
        remarks: '',
        nearbyFeatures,
      };

      updateActiveDay((d) => {
        const nextStation =
          d.checkpoints.length === 0 ? findNearestTideStation(lng, lat) : null;
        return {
          ...d,
          hko: nextStation
            ? { ...d.hko, tideStationCode: nextStation.code, tideStationName: nextStation.nameTc }
            : d.hko,
          checkpoints: [...d.checkpoints, newCp],
        };
      });
      setHighlightedCpId(cpId);
    },
    [recordUndoSnapshot, updateActiveDay]
  );

  // Insert Checkpoint midway on an existing leg right after `afterCpId`
  const handleInsertCheckpointAfter = useCallback(
    async (afterCpId: string, lng: number, lat: number) => {
      recordUndoSnapshot();
      const mgrs = lngLatToMgrs8(lng, lat);
      const cpId = `cp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const [elevM, nearbyFeatures] = await Promise.all([
        spatialEngine.sampleElevationLngLat(lng, lat),
        spatialEngine.detectNearbyScoutFeatures(lng, lat),
      ]);

      const newCp: Checkpoint = {
        id: cpId,
        lng,
        lat,
        mgrsZone: mgrs.zoneSquare,
        mgrs8Digit: mgrs.eightDigit,
        description: '',
        elevationM: elevM,
        restMins: 0,
        remarks: '',
        nearbyFeatures,
      };

      updateActiveDay((d) => {
        const idx = d.checkpoints.findIndex((c) => c.id === afterCpId);
        if (idx === -1) {
          return { ...d, checkpoints: [...d.checkpoints, newCp] };
        }
        const nextCp = d.checkpoints[idx + 1];
        const nextLegs = { ...d.legs };
        if (nextCp) {
          const oldKey = getLegKey(afterCpId, nextCp.id);
          const oldMode = nextLegs[oldKey]?.mode || 'snap';
          delete nextLegs[oldKey];
          nextLegs[getLegKey(afterCpId, cpId)] = { mode: oldMode, waypoints: [] };
          nextLegs[getLegKey(cpId, nextCp.id)] = { mode: oldMode, waypoints: [] };
        }
        const nextCps = [...d.checkpoints];
        nextCps.splice(idx + 1, 0, newCp);
        return {
          ...d,
          checkpoints: nextCps,
          legs: nextLegs,
        };
      });
      setHighlightedCpId(cpId);
    },
    [recordUndoSnapshot, updateActiveDay]
  );

  const handleMoveCheckpoint = useCallback(
    async (cpId: string, lng: number, lat: number) => {
      recordUndoSnapshot();
      const mgrs = lngLatToMgrs8(lng, lat);
      const [elevM, nearbyFeatures] = await Promise.all([
        spatialEngine.sampleElevationLngLat(lng, lat),
        spatialEngine.detectNearbyScoutFeatures(lng, lat),
      ]);

      updateActiveDay((d) => ({
        ...d,
        checkpoints: d.checkpoints.map((cp) =>
          cp.id === cpId
            ? {
                ...cp,
                lng,
                lat,
                mgrsZone: mgrs.zoneSquare,
                mgrs8Digit: mgrs.eightDigit,
                elevationM: cp.elevationManual ? cp.elevationM : elevM,
                nearbyFeatures,
              }
            : cp
        ),
      }));
    },
    [recordUndoSnapshot, updateActiveDay]
  );

  const handleMoveCheckpointToMgrs = useCallback(
    (cpId: string, zone: MgrsZoneSquare, digits8: string) => {
      const coords = mgrsToLngLat(zone, digits8);
      if (!coords) {
        updateActiveDay((d) => ({
          ...d,
          checkpoints: d.checkpoints.map((c) =>
            c.id === cpId ? { ...c, mgrsZone: zone, mgrs8Digit: digits8 } : c
          ),
        }));
        return;
      }
      handleMoveCheckpoint(cpId, coords[0], coords[1]);
      setFlyToTarget({ lng: coords[0], lat: coords[1], ts: Date.now() });
    },
    [handleMoveCheckpoint, updateActiveDay]
  );

  const handleDeleteCheckpoint = useCallback(
    (cpId: string) => {
      recordUndoSnapshot();
      updateActiveDay((d) => ({
        ...d,
        checkpoints: d.checkpoints.filter((c) => c.id !== cpId),
      }));
    },
    [recordUndoSnapshot, updateActiveDay]
  );

  const handleClearDayRoute = useCallback(() => {
    recordUndoSnapshot();
    updateActiveDay((d) => ({
      ...d,
      checkpoints: [],
      legs: {},
    }));
    setHighlightedCpId(null);
    showToast('已清空本日路線（可按地圖上方「復原」還原）。');
  }, [recordUndoSnapshot, updateActiveDay, showToast]);

  const handleInsertWaypointOnNearestLeg = useCallback(
    (lng: number, lat: number) => {
      recordUndoSnapshot();
      updateActiveDay((d) => {
        if (d.checkpoints.length < 2) return d;
        const [pe, pn] = lngLatToHk80(lng, lat);
        let bestIdx = d.checkpoints.length - 2;
        let bestDist = Infinity;

        for (let i = 0; i < d.checkpoints.length - 1; i++) {
          const [ae, an] = lngLatToHk80(d.checkpoints[i].lng, d.checkpoints[i].lat);
          const [be, bn] = lngLatToHk80(d.checkpoints[i + 1].lng, d.checkpoints[i + 1].lat);
          const vx = be - ae,
            vy = bn - an;
          const l2 = vx * vx + vy * vy;
          const t = l2 > 1 ? Math.max(0, Math.min(1, ((pe - ae) * vx + (pn - an) * vy) / l2)) : 0;
          const dist = Math.hypot(pe - (ae + t * vx), pn - (an + t * vy));
          if (dist < bestDist) {
            bestDist = dist;
            bestIdx = i;
          }
        }

        const key = getLegKey(d.checkpoints[bestIdx].id, d.checkpoints[bestIdx + 1].id);
        const existing = d.legs[key] || { mode: 'snap', waypoints: [] };
        return {
          ...d,
          legs: {
            ...d.legs,
            [key]: {
              ...existing,
              waypoints: [
                ...existing.waypoints,
                { id: `wp-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`, lng, lat },
              ],
            },
          },
        };
      });
    },
    [recordUndoSnapshot, updateActiveDay]
  );

  const handleInsertWaypointAt = useCallback(
    (legKey: string, insertIndex: number, lng: number, lat: number) => {
      recordUndoSnapshot();
      updateActiveDay((d) => {
        const existing = d.legs[legKey] || { mode: 'snap', waypoints: [] };
        const nextWps = [...existing.waypoints];
        const clampedIdx = Math.max(0, Math.min(nextWps.length, insertIndex));
        nextWps.splice(clampedIdx, 0, {
          id: `wp-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          lng,
          lat,
        });
        return {
          ...d,
          legs: {
            ...d.legs,
            [legKey]: {
              ...existing,
              waypoints: nextWps,
            },
          },
        };
      });
    },
    [recordUndoSnapshot, updateActiveDay]
  );

  const handleMoveWaypoint = useCallback(
    (legKey: string, wpId: string, lng: number, lat: number) => {
      recordUndoSnapshot();
      updateActiveDay((d) => {
        const leg = d.legs[legKey];
        if (!leg) return d;
        return {
          ...d,
          legs: {
            ...d.legs,
            [legKey]: {
              ...leg,
              waypoints: leg.waypoints.map((w) => (w.id === wpId ? { ...w, lng, lat } : w)),
            },
          },
        };
      });
    },
    [recordUndoSnapshot, updateActiveDay]
  );

  const handleDeleteWaypoint = useCallback(
    (legKey: string, wpId: string) => {
      recordUndoSnapshot();
      updateActiveDay((d) => {
        const leg = d.legs[legKey];
        if (!leg) return d;
        return {
          ...d,
          legs: {
            ...d.legs,
            [legKey]: {
              ...leg,
              waypoints: leg.waypoints.filter((w) => w.id !== wpId),
            },
          },
        };
      });
    },
    [recordUndoSnapshot, updateActiveDay]
  );

  const handlePromoteWaypointToCheckpoint = useCallback(
    async (legKey: string, wpId: string) => {
      const curDay = projectRef.current.days.find((d) => d.id === projectRef.current.activeDayId);
      const leg = curDay?.legs[legKey];
      const wpIndex = leg ? leg.waypoints.findIndex((w) => w.id === wpId) : -1;
      if (!curDay || !leg || wpIndex === -1) return;

      const wp = leg.waypoints[wpIndex];
      const [fromCpId, toCpId] = legKey.split('->');
      recordUndoSnapshot();

      const mgrs = lngLatToMgrs8(wp.lng, wp.lat);
      const cpId = `cp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const [elevM, nearbyFeatures] = await Promise.all([
        spatialEngine.sampleElevationLngLat(wp.lng, wp.lat),
        spatialEngine.detectNearbyScoutFeatures(wp.lng, wp.lat),
      ]);

      const newCp: Checkpoint = {
        id: cpId,
        lng: wp.lng,
        lat: wp.lat,
        mgrsZone: mgrs.zoneSquare,
        mgrs8Digit: mgrs.eightDigit,
        description: '',
        elevationM: elevM,
        restMins: 0,
        remarks: '',
        nearbyFeatures,
      };

      updateActiveDay((d) => {
        const fromIdx = d.checkpoints.findIndex((c) => c.id === fromCpId);
        if (fromIdx === -1) return d;
        const curLeg = d.legs[legKey] || { mode: 'snap', waypoints: [] };
        const wIdx = curLeg.waypoints.findIndex((w) => w.id === wpId);
        const beforeWps = wIdx >= 0 ? curLeg.waypoints.slice(0, wIdx) : [];
        const afterWps = wIdx >= 0 ? curLeg.waypoints.slice(wIdx + 1) : [];

        const nextLegs = { ...d.legs };
        delete nextLegs[legKey];
        nextLegs[getLegKey(fromCpId, cpId)] = { mode: curLeg.mode, waypoints: beforeWps };
        if (toCpId) {
          nextLegs[getLegKey(cpId, toCpId)] = { mode: curLeg.mode, waypoints: afterWps };
        }

        const nextCps = [...d.checkpoints];
        nextCps.splice(fromIdx + 1, 0, newCp);

        return {
          ...d,
          checkpoints: nextCps,
          legs: nextLegs,
        };
      });
      setHighlightedCpId(cpId);
    },
    [recordUndoSnapshot, updateActiveDay]
  );

  const handleClearLegWaypoints = useCallback(
    (legKey: string) => {
      recordUndoSnapshot();
      updateActiveDay((d) => {
        const cur = d.legs[legKey];
        if (!cur) return d;
        return {
          ...d,
          legs: {
            ...d.legs,
            [legKey]: {
              ...cur,
              waypoints: [],
            },
          },
        };
      });
    },
    [recordUndoSnapshot, updateActiveDay]
  );

  const handleToggleLegMode = useCallback(
    (legKey: string) => {
      recordUndoSnapshot();
      updateActiveDay((d) => {
        const cur = d.legs[legKey] || { mode: 'snap', waypoints: [] };
        return {
          ...d,
          legs: {
            ...d.legs,
            [legKey]: {
              ...cur,
              mode: cur.mode === 'snap' ? 'direct' : 'snap',
            },
          },
        };
      });
    },
    [recordUndoSnapshot, updateActiveDay]
  );

  const handleOpenRouteChartForCp = useCallback(
    (cpId: string) => {
      setHighlightedCpId(cpId);
      setRightTab('chart');
      if (isMobileViewport) {
        setMobileView('chart');
      } else if (desktopSplitMode === 'map-full') {
        setDesktopSplitMode('balanced');
      }
    },
    [isMobileViewport, desktopSplitMode]
  );

  // Multi-Day Tab Operations
  const handleAddDayTab = () => {
    const lastDay = project.days[project.days.length - 1];
    const nextDate = incrementDateIso(lastDay.header.date, 1);
    const nextDay = createEmptyDayPlan(project.days.length + 1, nextDate);
    nextDay.header.activityName = lastDay.header.activityName;
    nextDay.header.groupName = lastDay.header.groupName;
    nextDay.header.leaderContact = lastDay.header.leaderContact;
    nextDay.header.membersContact = lastDay.header.membersContact;

    setProject((prev) => ({
      ...prev,
      activeDayId: nextDay.id,
      days: [...prev.days, nextDay],
    }));
    showToast(`已新增 ${nextDay.label}（日期：${nextDate}），各日路線獨立分隔。`);
  };

  const handleDeleteDayTab = (dayId: string) => {
    if (project.days.length <= 1) return;
    setProject((prev) => {
      const remaining = prev.days
        .filter((d) => d.id !== dayId)
        .map((d, idx) => ({ ...d, label: `Day ${idx + 1}` }));
      return {
        ...prev,
        activeDayId: prev.activeDayId === dayId ? remaining[0].id : prev.activeDayId,
        days: remaining,
      };
    });
  };

  // Validate mandatory Hike Date before exports
  const ensureMandatoryDatesValid = (): boolean => {
    const missingDay = project.days.find(
      (d) => !d.header.date || !/^\d{4}-\d{2}-\d{2}$/.test(d.header.date)
    );
    if (missingDay) {
      setProject((prev) => ({ ...prev, activeDayId: missingDay.id }));
      showToast(`請先為 ${missingDay.label} 填寫必填的「遠足日期」！`);
      return false;
    }
    return true;
  };

  const handleExportXlsx = async () => {
    if (!ensureMandatoryDatesValid()) return;
    await downloadRouteChartXlsx(project, summariesByDay);
    showToast('已下載包含公式與分頁的 Excel (.xlsx) 行程表！');
  };

  const handleExportPdf = (mode: 'both' | 'profile-only' | 'chart-only') => {
    if (!ensureMandatoryDatesValid()) return;
    downloadPlannerA4Pdf(project, summariesByDay, mode);
    showToast('已產生 A4 橫向列印 PDF（請以 100% 實際大小列印）！');
  };

  const handleGoogleSheetsAction = async () => {
    if (!ensureMandatoryDatesValid()) return;
    if (!googleClientId.trim()) {
      setShowGoogleModal(true);
      return;
    }
    try {
      setExportingGoogle(true);
      const res = await exportToGoogleSheetsInDrive(project, summariesByDay, googleClientId.trim());
      showToast('已成功建立 Google Sheets 行程表！', res.webViewLink);
      window.open(res.webViewLink, '_blank', 'noopener,noreferrer');
    } catch (err) {
      showToast(`Google Sheets 匯出提示：${err instanceof Error ? err.message : String(err)}`);
      setShowGoogleModal(true);
    } finally {
      setExportingGoogle(false);
    }
  };

  const handleShareLink = async () => {
    const url = encodeProjectToShareUrl(project);
    window.history.replaceState(null, '', url);
    try {
      await navigator.clipboard.writeText(url);
      showToast('已複製路線分享連結！小隊隊員或領袖開啟即可檢視及編輯。');
    } catch {
      showToast('已更新網址列分享連結，可直接複製網址分享！');
    }
  };

  const handleExportGpx = () => {
    const geoms: Record<string, [number, number][]> = {};
    for (const d of project.days) {
      const s = summariesByDay[d.id];
      if (s && s.legs.length > 0) {
        const pts: [number, number][] = [];
        s.legs.forEach((l, li) => {
          pts.push(...(li === 0 ? l.geometry : l.geometry.slice(1)));
        });
        geoms[d.id] = pts;
      }
    }
    const xml = exportDayOrProjectGpx(project, geoms);
    const blob = new Blob([xml], { type: 'application/gpx+xml' });
    const u = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = u;
    a.download = `ScoutHike_${activeDay.header.date || 'route'}.gpx`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(u), 3000);
  };

  const handleExportJson = () => {
    const blob = new Blob([JSON.stringify(project, null, 2)], { type: 'application/json' });
    const u = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = u;
    a.download = `ScoutHike_${activeDay.header.date || 'project'}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(u), 3000);
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const text = await file.text();

    if (file.name.toLowerCase().endsWith('.json')) {
      try {
        const parsed = JSON.parse(text) as PlannerProject;
        if (parsed?.version === 1 && Array.isArray(parsed.days)) {
          setProject(parsed);
          showToast('已載入路線專案 (.json)！');
          return;
        }
      } catch {
        showToast('JSON 檔案格式無效。');
        return;
      }
    }

    const pts = importCheckpointsFromGpx(text);
    if (pts.length === 0) {
      showToast('GPX 檔案中找不到有效的航點或軌跡。');
      return;
    }

    recordUndoSnapshot();
    const importedCps: Checkpoint[] = await Promise.all(
      pts.map(async (p, idx) => {
        const m = lngLatToMgrs8(p.lng, p.lat);
        const [elev, feats] = await Promise.all([
          p.ele !== undefined
            ? Promise.resolve(p.ele)
            : spatialEngine.sampleElevationLngLat(p.lng, p.lat),
          spatialEngine.detectNearbyScoutFeatures(p.lng, p.lat),
        ]);
        return {
          id: `cp-gpx-${Date.now()}-${idx}`,
          lng: p.lng,
          lat: p.lat,
          mgrsZone: m.zoneSquare,
          mgrs8Digit: m.eightDigit,
          description: p.name || '',
          elevationM: elev,
          restMins: 0,
          remarks: '',
          nearbyFeatures: feats,
        };
      })
    );

    updateActiveDay((d) => ({ ...d, checkpoints: importedCps, legs: {} }));
    setFlyToTarget({ lng: importedCps[0].lng, lat: importedCps[0].lat, ts: Date.now() });
    showToast(`已匯入 ${importedCps.length} 個控制點至 ${activeDay.label}！`);
  };

  const dateInvalid = !activeDay.header.date || !/^\d{4}-\d{2}-\d{2}$/.test(activeDay.header.date);

  const effectiveRightTab: 'chart' | 'profile' = isMobileViewport
    ? mobileView === 'profile'
      ? 'profile'
      : 'chart'
    : rightTab;

  const workbenchLayoutClass = isMobileViewport
    ? `mobile-mode-${mobileView}`
    : `desktop-mode-${desktopSplitMode}`;

  return (
    <div className="planner-shell">
      {/* === Top Header Bar === */}
      <header className="top-header">
        <div className="brand-group">
          <div className="brand-emblem" aria-hidden="true">
            <Compass size={18} />
          </div>
          <div className="brand-title-wrap">
            <h1>
              <span className="desktop-only-inline">香港童軍遠足路線規劃器 · iB20000</span>
              <span className="mobile-only-inline">童軍路線規劃 · iB20000</span>
            </h1>
            <span className="brand-subtitle">
              1:20,000 地政總署地形圖 · 8位 MGRS 坐標 · 20m 等高線尼斯美法則 · 行程表及縱切面圖
            </span>
          </div>
        </div>

        <div className="header-controls">
          <button
            id="open-pace-settings-btn"
            type="button"
            className="pace-trigger-btn"
            onClick={() => setShowPaceModal(true)}
            title="設定平地步速及上下等高線加時"
          >
            <Gauge size={14} />
            <span className="desktop-only-inline">
              步速 {project.pace.baseSpeedKmh}km/h · 上+{project.pace.contourUpMins}m / 下+
              {project.pace.contourDownMins}m
            </span>
            <span className="mobile-only-inline">步速 {project.pace.baseSpeedKmh}k</span>
          </button>

          {/* Desktop Export Controls */}
          <div className="desktop-export-cluster">
            <button
              id="export-google-sheets-btn"
              type="button"
              className="hdr-btn hdr-btn-sheets"
              disabled={exportingGoogle}
              onClick={handleGoogleSheetsAction}
            >
              <FileSpreadsheet size={14} />
              {exportingGoogle ? '匯出中...' : '匯出 Google Sheets'}
            </button>

            <button id="export-xlsx-btn" type="button" className="hdr-btn" onClick={handleExportXlsx}>
              <Download size={14} />
              下載 .xlsx
            </button>

            <button
              id="export-combined-a4-pdf-btn"
              type="button"
              className="hdr-btn hdr-btn-primary"
              onClick={() => handleExportPdf('both')}
            >
              <Printer size={14} />
              列印 A4 PDF (行程表+縱切面圖)
            </button>

            <button id="share-route-url-btn" type="button" className="hdr-btn" onClick={handleShareLink}>
              <Share2 size={14} />
              分享連結
            </button>

            <button id="export-gpx-btn" type="button" className="hdr-btn" onClick={handleExportGpx}>
              <Download size={14} />
              GPX
            </button>

            <button
              id="import-gpx-json-btn"
              type="button"
              className="hdr-btn"
              onClick={() => fileInputRef.current?.click()}
              title="匯入 .gpx 或 .json 專案"
            >
              <Upload size={14} />
              匯入
            </button>
            <button
              id="backup-json-btn"
              type="button"
              className="hdr-btn"
              onClick={handleExportJson}
              title="下載 .json 專案備份"
            >
              <FolderOpen size={14} />
            </button>
          </div>

          {/* Mobile Single Compact Export/Tools Trigger */}
          <button
            id="mobile-actions-menu-btn"
            type="button"
            className="hdr-btn hdr-btn-primary mobile-only-btn"
            onClick={() => setShowMobileActionsModal(true)}
          >
            <MoreHorizontal size={15} />
            匯出 / 工具
          </button>

          <input
            ref={fileInputRef}
            type="file"
            accept=".gpx,.json"
            style={{ display: 'none' }}
            onChange={handleImportFile}
          />
        </div>
      </header>

      {/* === Sub-Bar: Multi-Day Separation Tabs + Mandatory Hike Date + HKO Weather/Astro === */}
      <div className="day-subbar">
        <div className="day-tabs-list" role="tablist" aria-label="營期日數分頁">
          {project.days.map((d) => (
            <div
              key={d.id}
              role="tab"
              aria-selected={d.id === activeDay.id}
              className={`day-tab ${d.id === activeDay.id ? 'active' : ''}`}
              onClick={() => setProject((prev) => ({ ...prev, activeDayId: d.id }))}
            >
              <span>
                {d.label}
                <span className="desktop-only-inline"> ({d.header.date || '未設日期'})</span>
              </span>
              {project.days.length > 1 && (
                <button
                  type="button"
                  className="day-tab-close"
                  title={`刪除 ${d.label}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleDeleteDayTab(d.id);
                  }}
                >
                  ×
                </button>
              )}
            </div>
          ))}
          <button id="add-day-tab-btn" type="button" className="add-day-btn" onClick={handleAddDayTab}>
            <Plus size={13} />
            <span>新增日數</span>
          </button>
          <span className="day-notice-hint desktop-only-inline">
            每頁限單日路線，多日旅程請以分頁獨立規劃
          </span>
        </div>

        <div className="date-hko-cluster">
          <label className={`mandatory-date-box ${dateInvalid ? 'invalid' : ''}`}>
            <Calendar size={13} />
            <span className="desktop-only-inline">遠足日期 (必填) *</span>
            <span className="mobile-only-inline">日期 *</span>
            <input
              id="mandatory-hike-date-input"
              type="date"
              required
              value={activeDay.header.date}
              onChange={(e) =>
                updateActiveDay((d) => ({
                  ...d,
                  header: { ...d.header, date: e.target.value },
                }))
              }
            />
          </label>

          {activeDay.hko.sunrise && (
            <div className="hko-strip-badge desktop-only-flex" title="資料來源：香港天文台開放數據 API">
              <Sun size={13} />
              <span>
                日出 {activeDay.hkoManualOverrides.sunrise ?? activeDay.hko.sunrise} · 日落{' '}
                {activeDay.hkoManualOverrides.sunset ?? activeDay.hko.sunset}
              </span>
            </div>
          )}

          {activeDay.hko.forecast && (
            <div
              className="hko-forecast-pill desktop-only-flex"
              title={activeDay.hko.forecast.weather}
            >
              天文台預報：{activeDay.hko.forecast.minTemp}–{activeDay.hko.forecast.maxTemp}°C · 降雨概率{' '}
              {activeDay.hko.forecast.psr}
            </div>
          )}
        </div>
      </div>

      {/* === Main Split Workbench: Map (Left) + RouteChart / 1:20,000 Profile (Right) === */}
      <main className={`workbench-split ${workbenchLayoutClass}`}>
        <div className="map-pane-shell">
          <MapCanvas
            day={activeDay}
            computedLegs={activeSummary.legs}
            showMgrsGrid={project.showMgrsGrid}
            highlightedCpId={highlightedCpId}
            flyToTarget={flyToTarget}
            canUndo={undoStack.length > 0}
            isCompactMobile={isMobileViewport}
            onUndo={handleUndo}
            onClearDayRoute={handleClearDayRoute}
            onToggleMgrsGrid={() =>
              setProject((prev) => ({ ...prev, showMgrsGrid: !prev.showMgrsGrid }))
            }
            onAddCheckpoint={handleAddCheckpoint}
            onInsertCheckpointAfter={handleInsertCheckpointAfter}
            onMoveCheckpoint={handleMoveCheckpoint}
            onDeleteCheckpoint={handleDeleteCheckpoint}
            onInsertWaypointOnNearestLeg={handleInsertWaypointOnNearestLeg}
            onInsertWaypointAt={handleInsertWaypointAt}
            onMoveWaypoint={handleMoveWaypoint}
            onDeleteWaypoint={handleDeleteWaypoint}
            onPromoteWaypointToCheckpoint={handlePromoteWaypointToCheckpoint}
            onClearLegWaypoints={handleClearLegWaypoints}
            onToggleLegMode={handleToggleLegMode}
            onSelectCheckpoint={(cpId) => setHighlightedCpId(cpId)}
            onOpenRouteChartForCp={handleOpenRouteChartForCp}
          />

          {/* Floating Restore Button when Desktop Map is Full-Screen */}
          {!isMobileViewport && desktopSplitMode === 'map-full' && (
            <button
              id="restore-sheet-from-fullmap-btn"
              type="button"
              className="floating-pane-restore-btn"
              onClick={() => setDesktopSplitMode('balanced')}
            >
              <Columns2 size={14} />
              展開行程表 ({activeDay.checkpoints.length} 點 · {activeSummary.totalDistanceKm.toFixed(2)} km)
            </button>
          )}

          {/* Mobile Quick Floating Route Summary Pill when in Full-Map or Split mode */}
          {isMobileViewport && mobileView === 'map' && (
            <button
              id="mobile-map-jump-to-chart-pill"
              type="button"
              className="mobile-float-summary-pill"
              onClick={() => setMobileView('chart')}
            >
              <Table size={13} />
              <span>
                {activeDay.checkpoints.length} 控制點 · {activeSummary.totalDistanceKm.toFixed(2)} km ·{' '}
                {activeSummary.totalMovingMins}m → 展開行程表
              </span>
            </button>
          )}

          {isMobileViewport && mobileView === 'split' && (
            <button
              id="mobile-split-expand-map-btn"
              type="button"
              className="mobile-corner-size-btn"
              onClick={() => setMobileView('map')}
              title="全屏放大地圖"
            >
              <Maximize2 size={13} />
              全屏地圖
            </button>
          )}
        </div>

        <section className="right-pane" aria-label="行程表與縱切面圖工作區">
          <div className="pane-tabbar">
            <div className="pane-tabs-left">
              {!isMobileViewport && desktopSplitMode === 'sheet-full' && (
                <button
                  id="restore-map-from-fullsheet-btn"
                  type="button"
                  className="layout-size-pill active"
                  onClick={() => setDesktopSplitMode('balanced')}
                  title="重新顯示左側地形圖"
                >
                  <MapIcon size={13} />
                  顯示地圖
                </button>
              )}

              <button
                id="switch-route-chart-tab-btn"
                type="button"
                className={`pane-tab-btn ${effectiveRightTab === 'chart' ? 'active' : ''}`}
                onClick={() => {
                  setRightTab('chart');
                  if (isMobileViewport && mobileView === 'profile') setMobileView('chart');
                }}
              >
                <Table size={14} />
                <span>行程表 ({activeDay.checkpoints.length})</span>
              </button>
              <button
                id="switch-elevation-profile-tab-btn"
                type="button"
                className={`pane-tab-btn ${effectiveRightTab === 'profile' ? 'active' : ''}`}
                onClick={() => {
                  setRightTab('profile');
                  if (isMobileViewport && mobileView !== 'split') setMobileView('profile');
                }}
              >
                <Mountain size={14} />
                <span>1:20,000 縱切面圖</span>
              </button>
            </div>

            <div className="pane-tabbar-right">
              <div className="summary-kpis">
                <span>
                  <strong>{activeSummary.totalDistanceKm.toFixed(2)} km</strong>
                </span>
                <span>
                  <strong>+{activeSummary.totalAscentM}m</strong> /{' '}
                  <strong>-{activeSummary.totalDescentM}m</strong>
                </span>
                <span>
                  需時 <strong>{activeSummary.totalMovingMins}m</strong>
                </span>
                <span>
                  到達 <strong>{activeSummary.finalArrivalTime}</strong>
                </span>
              </div>

              {/* Desktop Space Enlarge / Compact Toggles */}
              {!isMobileViewport && (
                <div className="desktop-layout-pills" role="group" aria-label="版面比例切換">
                  <button
                    id="layout-map-wide-btn"
                    type="button"
                    className={`layout-size-pill ${desktopSplitMode === 'map-wide' ? 'active' : ''}`}
                    onClick={() =>
                      setDesktopSplitMode((m) => (m === 'map-wide' ? 'balanced' : 'map-wide'))
                    }
                    title="放大地圖空間、收窄表格"
                  >
                    放大地圖
                  </button>
                  <button
                    id="layout-balanced-btn"
                    type="button"
                    className={`layout-size-pill ${desktopSplitMode === 'balanced' ? 'active' : ''}`}
                    onClick={() => setDesktopSplitMode('balanced')}
                    title="地圖與行程表均分畫面"
                  >
                    均分
                  </button>
                  <button
                    id="layout-sheet-wide-btn"
                    type="button"
                    className={`layout-size-pill ${desktopSplitMode === 'sheet-wide' ? 'active' : ''}`}
                    onClick={() =>
                      setDesktopSplitMode((m) => (m === 'sheet-wide' ? 'balanced' : 'sheet-wide'))
                    }
                    title="放大行程表空間、收窄地圖"
                  >
                    放大表格
                  </button>
                  <button
                    id="layout-map-full-btn"
                    type="button"
                    className="layout-size-pill"
                    onClick={() => setDesktopSplitMode('map-full')}
                    title="暫時收起行程表，全屏顯示地圖"
                  >
                    <PanelRightClose size={13} />
                  </button>
                  <button
                    id="layout-sheet-full-btn"
                    type="button"
                    className={`layout-size-pill ${desktopSplitMode === 'sheet-full' ? 'active' : ''}`}
                    onClick={() =>
                      setDesktopSplitMode((m) => (m === 'sheet-full' ? 'balanced' : 'sheet-full'))
                    }
                    title="暫時收起地圖，全屏編輯行程表/縱切面圖"
                  >
                    <PanelLeftClose size={13} />
                  </button>
                </div>
              )}

              {/* Mobile Quick Expand Button when in Split View */}
              {isMobileViewport && mobileView === 'split' && (
                <button
                  id="mobile-split-expand-chart-btn"
                  type="button"
                  className="layout-size-pill active"
                  onClick={() => setMobileView(rightTab === 'profile' ? 'profile' : 'chart')}
                >
                  <Maximize2 size={12} />
                  全屏展開
                </button>
              )}
            </div>
          </div>

          <div className="pane-body-scroll">
            {effectiveRightTab === 'chart' ? (
              <RouteChartPanel
                day={activeDay}
                summary={activeSummary}
                pace={project.pace}
                highlightedCpId={highlightedCpId}
                isMobileViewport={isMobileViewport}
                onUpdateHeader={(patch: Partial<RouteHeaderMeta>) =>
                  updateActiveDay((d) => ({ ...d, header: { ...d.header, ...patch } }))
                }
                onUpdateStartDeparture={(hhmm) =>
                  updateActiveDay((d) => ({ ...d, startDepartureTime: hhmm }))
                }
                onUpdateCheckpoint={(cpId, patch) =>
                  updateActiveDay((d) => ({
                    ...d,
                    checkpoints: d.checkpoints.map((c) => (c.id === cpId ? { ...c, ...patch } : c)),
                  }))
                }
                onMoveCheckpointToMgrs={handleMoveCheckpointToMgrs}
                onDeleteCheckpoint={handleDeleteCheckpoint}
                onToggleLegMode={handleToggleLegMode}
                onFocusCheckpoint={(cp) => {
                  setHighlightedCpId(cp.id);
                  setFlyToTarget({ lng: cp.lng, lat: cp.lat, ts: Date.now() });
                  if (isMobileViewport && mobileView === 'chart') {
                    setMobileView('split');
                  }
                }}
                onUpdateHkoOverride={(field, val) =>
                  updateActiveDay((d) => ({
                    ...d,
                    hkoManualOverrides: { ...d.hkoManualOverrides, [field]: val },
                  }))
                }
                onChangeTideStation={(code) => {
                  const st = HKO_TIDE_STATIONS.find((s) => s.code === code);
                  updateActiveDay((d) => ({
                    ...d,
                    hko: {
                      ...d.hko,
                      tideStationCode: code,
                      tideStationName: st?.nameTc || code,
                    },
                  }));
                }}
              />
            ) : (
              <ElevationProfilePanel
                day={activeDay}
                summary={activeSummary}
                verticalExaggeration={project.verticalExaggeration}
                highlightedCpId={highlightedCpId}
                onChangeVe={(ve) => setProject((prev) => ({ ...prev, verticalExaggeration: ve }))}
                onSelectCpId={(cpId) => {
                  setHighlightedCpId(cpId);
                  const cp = activeDay.checkpoints.find((c) => c.id === cpId);
                  if (cp) setFlyToTarget({ lng: cp.lng, lat: cp.lat, ts: Date.now() });
                }}
                onExportProfilePdf={() => handleExportPdf('profile-only')}
              />
            )}
          </div>
        </section>
      </main>

      {/* === Mobile Bottom Thumb Navigation Dock (Switch Full Map / Split / Full RouteChart / Full Profile) === */}
      {isMobileViewport && (
        <nav className="mobile-view-dock" aria-label="手機版面切換列">
          <button
            id="mobile-dock-map-btn"
            type="button"
            className={`mobile-dock-tab ${mobileView === 'map' ? 'active' : ''}`}
            onClick={() => setMobileView('map')}
          >
            <MapIcon size={17} />
            <span>全屏地圖</span>
          </button>
          <button
            id="mobile-dock-split-btn"
            type="button"
            className={`mobile-dock-tab ${mobileView === 'split' ? 'active' : ''}`}
            onClick={() => {
              setRightTab('chart');
              setMobileView('split');
            }}
          >
            <Columns2 size={17} />
            <span>上下分割</span>
          </button>
          <button
            id="mobile-dock-chart-btn"
            type="button"
            className={`mobile-dock-tab ${mobileView === 'chart' ? 'active' : ''}`}
            onClick={() => {
              setRightTab('chart');
              setMobileView('chart');
            }}
          >
            <Table size={17} />
            <span>行程表 ({activeDay.checkpoints.length})</span>
          </button>
          <button
            id="mobile-dock-profile-btn"
            type="button"
            className={`mobile-dock-tab ${mobileView === 'profile' ? 'active' : ''}`}
            onClick={() => {
              setRightTab('profile');
              setMobileView('profile');
            }}
          >
            <Mountain size={17} />
            <span>縱切面圖</span>
          </button>
        </nav>
      )}

      {/* === Mobile Export & Tools Action Sheet === */}
      {showMobileActionsModal && (
        <div className="modal-backdrop" onClick={() => setShowMobileActionsModal(false)}>
          <div className="modal-card mobile-action-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="mobile-sheet-header">
              <h2>匯出及路線工具</h2>
              <button
                type="button"
                className="row-action-btn"
                onClick={() => setShowMobileActionsModal(false)}
                aria-label="關閉選單"
              >
                <X size={18} />
              </button>
            </div>

            {activeDay.hko.sunrise && (
              <div className="mobile-hko-summary-box">
                <Sun size={14} />
                <span>
                  {activeDay.header.date} · 日出{' '}
                  {activeDay.hkoManualOverrides.sunrise ?? activeDay.hko.sunrise} / 日落{' '}
                  {activeDay.hkoManualOverrides.sunset ?? activeDay.hko.sunset}
                  {activeDay.hko.forecast
                    ? ` · ${activeDay.hko.forecast.minTemp}–${activeDay.hko.forecast.maxTemp}°C`
                    : ''}
                </span>
              </div>
            )}

            <div className="mobile-action-grid">
              <button
                type="button"
                className="mobile-sheet-btn primary"
                onClick={() => {
                  setShowMobileActionsModal(false);
                  handleExportPdf('both');
                }}
              >
                <Printer size={16} />
                列印 A4 PDF (行程表 + 縱切面圖)
              </button>

              <button
                type="button"
                className="mobile-sheet-btn sheets"
                disabled={exportingGoogle}
                onClick={() => {
                  setShowMobileActionsModal(false);
                  handleGoogleSheetsAction();
                }}
              >
                <FileSpreadsheet size={16} />
                匯出至 Google Sheets
              </button>

              <button
                type="button"
                className="mobile-sheet-btn"
                onClick={() => {
                  setShowMobileActionsModal(false);
                  handleExportXlsx();
                }}
              >
                <Download size={16} />
                下載 Excel (.xlsx)
              </button>

              <button
                type="button"
                className="mobile-sheet-btn"
                onClick={() => {
                  setShowMobileActionsModal(false);
                  handleShareLink();
                }}
              >
                <Share2 size={16} />
                複製路線分享連結
              </button>

              <button
                type="button"
                className="mobile-sheet-btn"
                onClick={() => {
                  setShowMobileActionsModal(false);
                  handleExportGpx();
                }}
              >
                <Download size={16} />
                下載 GPX 軌跡檔
              </button>

              <button
                type="button"
                className="mobile-sheet-btn"
                onClick={() => {
                  setShowMobileActionsModal(false);
                  fileInputRef.current?.click();
                }}
              >
                <Upload size={16} />
                匯入 GPX 或 JSON
              </button>

              <button
                type="button"
                className="mobile-sheet-btn"
                onClick={() => {
                  setShowMobileActionsModal(false);
                  handleExportJson();
                }}
              >
                <FolderOpen size={16} />
                下載 JSON 專案備份
              </button>
            </div>
          </div>
        </div>
      )}

      {/* === Naismith Contour Pace Settings Modal === */}
      {showPaceModal && (
        <div className="modal-backdrop" onClick={() => setShowPaceModal(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <h2>尼斯美法則 (20m 等高線計算法) 設定</h2>
            <div className="form-row">
              <label htmlFor="pace-base-kmh">平地步速 (km/h) — 對應行程指標「總距離 (km/hr)」</label>
              <input
                id="pace-base-kmh"
                type="number"
                step="0.5"
                min="1"
                max="10"
                value={project.pace.baseSpeedKmh}
                onChange={(e) =>
                  setProject((prev) => ({
                    ...prev,
                    pace: { ...prev.pace, baseSpeedKmh: Math.max(0.5, Number(e.target.value) || 4) },
                  }))
                }
              />
            </div>
            <div className="form-row">
              <label htmlFor="pace-up-mins">
                上高每條 20m 等高線加時 (分鐘) — 目前 = {activeSummary.ascentRateMPerHr} m/hr
              </label>
              <input
                id="pace-up-mins"
                type="number"
                step="0.5"
                min="0"
                max="15"
                value={project.pace.contourUpMins}
                onChange={(e) =>
                  setProject((prev) => ({
                    ...prev,
                    pace: {
                      ...prev.pace,
                      contourUpMins: Math.max(0, Number(e.target.value) || 0),
                    },
                  }))
                }
              />
            </div>
            <div className="form-row">
              <label htmlFor="pace-down-mins">
                下降每條 20m 等高線加時 (分鐘) — 目前 = {activeSummary.descentRateMPerHr} m/hr
              </label>
              <input
                id="pace-down-mins"
                type="number"
                step="0.5"
                min="0"
                max="15"
                value={project.pace.contourDownMins}
                onChange={(e) =>
                  setProject((prev) => ({
                    ...prev,
                    pace: {
                      ...prev.pace,
                      contourDownMins: Math.max(0, Number(e.target.value) || 0),
                    },
                  }))
                }
              />
            </div>
            <div className="modal-actions">
              <button
                type="button"
                className="btn-secondary"
                onClick={() =>
                  setProject((prev) => ({
                    ...prev,
                    pace: { baseSpeedKmh: 4, contourUpMins: 3, contourDownMins: 3 },
                  }))
                }
              >
                重設預設值 (4 km/h, +3m/+3m)
              </button>
              <button type="button" className="btn-primary" onClick={() => setShowPaceModal(false)}>
                完成
              </button>
            </div>
          </div>
        </div>
      )}

      {/* === Google Sheets One-Click OAuth Setup / Fallback Modal === */}
      {showGoogleModal && (
        <div className="modal-backdrop" onClick={() => setShowGoogleModal(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <h2>匯出至 Google Sheets</h2>
            <p style={{ fontSize: '0.8rem', color: 'var(--ink-secondary)', lineHeight: 1.5 }}>
              由於本工具為零伺服器靜態網站，可輸入您的 Google Cloud Web OAuth Client ID（啟用 Google Drive
              API），即可一鍵在您的 Google Drive 直接建立多日分頁 Google Sheet；或直接下載完整公式{' '}
              <code>.xlsx</code> 後匯入 Google Sheets。
            </p>
            <div className="form-row">
              <label htmlFor="google-oauth-client-id-input">Google OAuth 2.0 Client ID (選填)</label>
              <input
                id="google-oauth-client-id-input"
                type="text"
                placeholder="xxxxx.apps.googleusercontent.com"
                value={googleClientId}
                onChange={(e) => {
                  setGoogleClientId(e.target.value);
                  localStorage.setItem(GOOGLE_CLIENT_ID_STORAGE, e.target.value.trim());
                }}
              />
            </div>
            <div className="modal-actions">
              <button
                type="button"
                className="btn-secondary"
                onClick={async () => {
                  await handleExportXlsx();
                  window.open('https://sheets.new', '_blank', 'noopener,noreferrer');
                  setShowGoogleModal(false);
                }}
              >
                下載 .xlsx 並開啟 Google Sheets
              </button>
              {googleClientId.trim() && (
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => {
                    setShowGoogleModal(false);
                    handleGoogleSheetsAction();
                  }}
                >
                  授權並一鍵建立 Google Sheet
                </button>
              )}
              <button type="button" className="btn-secondary" onClick={() => setShowGoogleModal(false)}>
                關閉
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className="toast-banner" role="status">
          <span>{toast.text}</span>
          {toast.link && (
            <a href={toast.link} target="_blank" rel="noopener noreferrer">
              開啟試算表
            </a>
          )}
        </div>
      )}
    </div>
  );
}

export default App;
