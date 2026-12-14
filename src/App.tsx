import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Calendar,
  Compass,
  Download,
  FileSpreadsheet,
  FolderOpen,
  Gauge,
  Mountain,
  Plus,
  Printer,
  Share2,
  Sun,
  Table,
  Upload,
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

export function App() {
  const [project, setProject] = useState<PlannerProject>(() => {
    return (
      decodeProjectFromUrlHash() ||
      loadProjectFromLocalStorage() ||
      createDefaultProject()
    );
  });

  const [rightTab, setRightTab] = useState<'chart' | 'profile'>('chart');
  const [summariesByDay, setSummariesByDay] = useState<Record<string, ComputedDaySummary>>({});
  const [highlightedCpId, setHighlightedCpId] = useState<string | null>(null);
  const [flyToTarget, setFlyToTarget] = useState<{ lng: number; lat: number; ts: number } | null>(
    null
  );

  const [showPaceModal, setShowPaceModal] = useState(false);
  const [showGoogleModal, setShowGoogleModal] = useState(false);
  const [googleClientId, setGoogleClientId] = useState<string>(
    () =>
      (import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined) ||
      localStorage.getItem(GOOGLE_CLIENT_ID_STORAGE) ||
      ''
  );
  const [exportingGoogle, setExportingGoogle] = useState(false);
  const [toast, setToast] = useState<{ text: string; link?: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const showToast = useCallback((text: string, link?: string) => {
    setToast({ text, link });
    setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 6500);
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
    const missing = activeDay.checkpoints.filter((c) => !c.nearbyFeatures || c.nearbyFeatures.length === 0);
    if (missing.length === 0) return;

    (async () => {
      const updates = await Promise.all(
        missing.map(async (c) => ({
          id: c.id,
          feats: await spatialEngine.detectNearbyScoutFeatures(c.lng, c.lat),
          elev: c.elevationManual ? c.elevationM : await spatialEngine.sampleElevationLngLat(c.lng, c.lat),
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

  // Fetch HKO Sunrise / Sunset / Moonrise / Moonset / Nearest-Station Tide & 9-day Forecast whenever activeDay.header.date or station changes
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

  const updateActiveDay = useCallback(
    (updater: (day: DayPlan) => DayPlan) => {
      setProject((prev) => ({
        ...prev,
        days: prev.days.map((d) => (d.id === prev.activeDayId ? updater(d) : d)),
      }));
    },
    []
  );

  // Add Checkpoint on Map Click
  const handleAddCheckpoint = useCallback(
    async (lng: number, lat: number) => {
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
        description: '', // Strictly blank by default per Scout pedagogy
        elevationM: elevM,
        restMins: 0,
        remarks: '',
        nearbyFeatures,
      };

      updateActiveDay((d) => {
        // When adding the very first CP (SP), auto-select the nearest HKO tide station!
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
    [updateActiveDay]
  );

  const handleMoveCheckpoint = useCallback(
    async (cpId: string, lng: number, lat: number) => {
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
    [updateActiveDay]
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
      updateActiveDay((d) => ({
        ...d,
        checkpoints: d.checkpoints.filter((c) => c.id !== cpId),
      }));
    },
    [updateActiveDay]
  );

  const handleInsertWaypointOnNearestLeg = useCallback(
    (lng: number, lat: number) => {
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
    [updateActiveDay]
  );

  const handleMoveWaypoint = useCallback(
    (legKey: string, wpId: string, lng: number, lat: number) => {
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
    [updateActiveDay]
  );

  const handleDeleteWaypoint = useCallback(
    (legKey: string, wpId: string) => {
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
    [updateActiveDay]
  );

  const handleToggleLegMode = useCallback(
    (legKey: string) => {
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
    [updateActiveDay]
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
    const missingDay = project.days.find((d) => !d.header.date || !/^\d{4}-\d{2}-\d{2}$/.test(d.header.date));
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

    // GPX import into active Day Tab
    const pts = importCheckpointsFromGpx(text);
    if (pts.length === 0) {
      showToast('GPX 檔案中找不到有效的航點或軌跡。');
      return;
    }

    const importedCps: Checkpoint[] = await Promise.all(
      pts.map(async (p, idx) => {
        const m = lngLatToMgrs8(p.lng, p.lat);
        const [elev, feats] = await Promise.all([
          p.ele !== undefined ? Promise.resolve(p.ele) : spatialEngine.sampleElevationLngLat(p.lng, p.lat),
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

  return (
    <div className="planner-shell">
      {/* === Top Header Bar === */}
      <header className="top-header">
        <div className="brand-group">
          <div className="brand-emblem" aria-hidden="true">
            <Compass size={19} />
          </div>
          <div className="brand-title-wrap">
            <h1>香港童軍遠足路線規劃器 · iB20000</h1>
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
            步速 {project.pace.baseSpeedKmh}km/h · 上+{project.pace.contourUpMins}m / 下+
            {project.pace.contourDownMins}m
          </button>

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
                {d.label} ({d.header.date || '未設日期'})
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
            新增日數 (多日露營分頁)
          </button>
          <span className="day-notice-hint">每頁限單日路線，多日旅程請以分頁獨立規劃</span>
        </div>

        <div className="date-hko-cluster">
          <label className={`mandatory-date-box ${dateInvalid ? 'invalid' : ''}`}>
            <Calendar size={14} />
            <span>遠足日期 (必填) *</span>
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
            <div className="hko-strip-badge" title="資料來源：香港天文台開放數據 API">
              <Sun size={13} />
              <span>
                日出 {activeDay.hkoManualOverrides.sunrise ?? activeDay.hko.sunrise} · 日落{' '}
                {activeDay.hkoManualOverrides.sunset ?? activeDay.hko.sunset}
              </span>
            </div>
          )}

          {activeDay.hko.forecast && (
            <div className="hko-forecast-pill" title={activeDay.hko.forecast.weather}>
              天文台預報：{activeDay.hko.forecast.minTemp}–{activeDay.hko.forecast.maxTemp}°C · 降雨概率{' '}
              {activeDay.hko.forecast.psr}
            </div>
          )}
        </div>
      </div>

      {/* === Main Split Workbench: Map (Left) + RouteChart / 1:20,000 Profile (Right) === */}
      <main className="workbench-split">
        <MapCanvas
          day={activeDay}
          computedLegs={activeSummary.legs}
          showMgrsGrid={project.showMgrsGrid}
          highlightedCpId={highlightedCpId}
          flyToTarget={flyToTarget}
          onToggleMgrsGrid={() =>
            setProject((prev) => ({ ...prev, showMgrsGrid: !prev.showMgrsGrid }))
          }
          onAddCheckpoint={handleAddCheckpoint}
          onMoveCheckpoint={handleMoveCheckpoint}
          onInsertWaypointOnNearestLeg={handleInsertWaypointOnNearestLeg}
          onMoveWaypoint={handleMoveWaypoint}
          onDeleteWaypoint={handleDeleteWaypoint}
          onToggleLegMode={handleToggleLegMode}
          onSelectCheckpoint={(cpId) => setHighlightedCpId(cpId)}
        />

        <section className="right-pane" aria-label="行程表與縱切面圖工作區">
          <div className="pane-tabbar">
            <div className="pane-tabs-left">
              <button
                id="switch-route-chart-tab-btn"
                type="button"
                className={`pane-tab-btn ${rightTab === 'chart' ? 'active' : ''}`}
                onClick={() => setRightTab('chart')}
              >
                <Table size={15} />
                行程表 ({activeDay.checkpoints.length} 控制點)
              </button>
              <button
                id="switch-elevation-profile-tab-btn"
                type="button"
                className={`pane-tab-btn ${rightTab === 'profile' ? 'active' : ''}`}
                onClick={() => setRightTab('profile')}
              >
                <Mountain size={15} />
                1:20,000 縱切面圖 (A4 方格紙)
              </button>
            </div>

            <div className="summary-kpis">
              <span>
                總距離 <strong>{activeSummary.totalDistanceKm.toFixed(2)} km</strong>
              </span>
              <span>
                上升 <strong>+{activeSummary.totalAscentM}m</strong> ({activeSummary.totalContoursUp}條)
              </span>
              <span>
                下降 <strong>-{activeSummary.totalDescentM}m</strong> ({activeSummary.totalContoursDown}條)
              </span>
              <span>
                步行需時 <strong>{activeSummary.totalMovingMins} mins</strong>
              </span>
              <span>
                預計到達 <strong>{activeSummary.finalArrivalTime}</strong>
              </span>
            </div>
          </div>

          <div className="pane-body-scroll">
            {rightTab === 'chart' ? (
              <RouteChartPanel
                day={activeDay}
                summary={activeSummary}
                pace={project.pace}
                highlightedCpId={highlightedCpId}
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
