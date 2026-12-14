import LZString from 'lz-string';
import { lngLatToMgrs8 } from './mgrs';
import type { Checkpoint, DayPlan, PlannerProject } from '../types/planner';

const STORAGE_KEY = 'hk_scout_hike_planner_v1';

export function getDefaultHikeDateIso(offsetDays = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export function incrementDateIso(dateIso: string, addDays = 1): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateIso);
  if (!m) return getDefaultHikeDateIso(addDays);
  const d = new Date(Date.UTC(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10)));
  d.setUTCDate(d.getUTCDate() + addDays);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export function createEmptyDayPlan(dayNumber: number, dateIso: string): DayPlan {
  return {
    id: `day-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    label: `Day ${dayNumber}`,
    startDepartureTime: '08:30',
    header: {
      activityName: '',
      groupName: '',
      leaderContact: '',
      date: dateIso,
      assemblyTimePlace: '',
      lunchTimePlace: '',
      dismissTimePlace: '',
      district: '',
      mapUsed: 'HM20C',
      mapYear: '',
      mapEdition: '',
      membersContact: '',
    },
    hko: {
      sunrise: '',
      sunset: '',
      moonrise: '',
      moonset: '',
      tideSummary: '',
      tideStationCode: 'QUB',
      tideStationName: '鰂魚涌',
      source: 'loading',
    },
    hkoManualOverrides: {},
    checkpoints: [],
    legs: {},
  };
}

export function createDefaultProject(): PlannerProject {
  const day1 = createEmptyDayPlan(1, getDefaultHikeDateIso(1));
  return {
    version: 1,
    pace: {
      baseSpeedKmh: 4,
      contourUpMins: 3,
      contourDownMins: 3,
    },
    verticalExaggeration: 5,
    showMgrsGrid: true,
    activeDayId: day1.id,
    days: [day1],
  };
}

export function saveProjectToLocalStorage(project: PlannerProject): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(project));
  } catch {
    // ignore storage quota errors
  }
}

export function loadProjectFromLocalStorage(): PlannerProject | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PlannerProject;
    if (parsed && parsed.version === 1 && Array.isArray(parsed.days) && parsed.days.length > 0) {
      return parsed;
    }
  } catch {
    // ignore corrupt localStorage
  }
  return null;
}

export function encodeProjectToShareUrl(project: PlannerProject): string {
  // Compact representation stripping transient nearbyFeatures & HKO fetch cache
  const slim = {
    v: 1,
    p: [project.pace.baseSpeedKmh, project.pace.contourUpMins, project.pace.contourDownMins],
    ve: project.verticalExaggeration,
    d: project.days.map((day) => ({
      l: day.label,
      st: day.startDepartureTime,
      h: day.header,
      ho: day.hkoManualOverrides,
      ts: day.hko.tideStationCode,
      cps: day.checkpoints.map((c) => ({
        i: c.id,
        x: Number(c.lng.toFixed(6)),
        y: Number(c.lat.toFixed(6)),
        d: c.description,
        e: c.elevationM,
        em: c.elevationManual ? 1 : 0,
        r: c.restMins,
        rm: c.remarks,
      })),
      lg: Object.entries(day.legs).map(([k, v]) => [
        k,
        v.mode === 'direct' ? 'd' : 's',
        v.waypoints.map((w) => [Number(w.lng.toFixed(6)), Number(w.lat.toFixed(6))]),
      ]),
    })),
  };

  const compressed = LZString.compressToEncodedURIComponent(JSON.stringify(slim));
  const url = new URL(window.location.href);
  url.hash = `plan=${compressed}`;
  return url.toString();
}

export function decodeProjectFromUrlHash(): PlannerProject | null {
  try {
    const hash = window.location.hash || '';
    const match = /plan=([^&]+)/.exec(hash);
    if (!match) return null;
    const json = LZString.decompressFromEncodedURIComponent(match[1]);
    if (!json) return null;
    const slim = JSON.parse(json);
    if (!slim || slim.v !== 1 || !Array.isArray(slim.d) || slim.d.length === 0) return null;

    const days: DayPlan[] = slim.d.map(
      (
        sd: {
          l: string;
          st: string;
          h: DayPlan['header'];
          ho?: DayPlan['hkoManualOverrides'];
          ts?: string;
          cps: Array<{
            i: string;
            x: number;
            y: number;
            d: string;
            e: number;
            em?: number;
            r: number;
            rm: string;
          }>;
          lg?: Array<[string, string, Array<[number, number]>]>;
        },
        idx: number
      ) => {
        const base = createEmptyDayPlan(idx + 1, sd.h?.date || getDefaultHikeDateIso(idx + 1));
        const cps: Checkpoint[] = (sd.cps || []).map((c) => {
          const mgrs = lngLatToMgrs8(c.x, c.y);
          return {
            id: c.i || `cp-${Math.random().toString(36).slice(2, 7)}`,
            lng: c.x,
            lat: c.y,
            mgrsZone: mgrs.zoneSquare,
            mgrs8Digit: mgrs.eightDigit,
            description: c.d || '',
            elevationM: c.e ?? 0,
            elevationManual: Boolean(c.em),
            restMins: c.r ?? 0,
            remarks: c.rm || '',
            nearbyFeatures: [],
          };
        });

        const legs: DayPlan['legs'] = {};
        for (const [k, modeCode, wps] of sd.lg || []) {
          legs[k] = {
            mode: modeCode === 'd' ? 'direct' : 'snap',
            waypoints: (wps || []).map(([wx, wy], wi) => ({
              id: `wp-${wi}-${Math.random().toString(36).slice(2, 6)}`,
              lng: wx,
              lat: wy,
            })),
          };
        }

        return {
          ...base,
          label: sd.l || `Day ${idx + 1}`,
          startDepartureTime: sd.st || '08:30',
          header: { ...base.header, ...(sd.h || {}) },
          hko: { ...base.hko, tideStationCode: sd.ts || 'QUB' },
          hkoManualOverrides: sd.ho || {},
          checkpoints: cps,
          legs,
        };
      }
    );

    return {
      version: 1,
      pace: {
        baseSpeedKmh: slim.p?.[0] ?? 4,
        contourUpMins: slim.p?.[1] ?? 3,
        contourDownMins: slim.p?.[2] ?? 3,
      },
      verticalExaggeration: slim.ve ?? 5,
      showMgrsGrid: true,
      activeDayId: days[0].id,
      days,
    };
  } catch {
    return null;
  }
}

export function exportDayOrProjectGpx(
  project: PlannerProject,
  tracedGeometriesByDay: Record<string, [number, number][]>
): string {
  const esc = (s: string) =>
    (s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  const wptXml: string[] = [];
  const trkXml: string[] = [];

  for (const day of project.days) {
    day.checkpoints.forEach((cp, idx) => {
      const cpLbl = idx === 0 ? 'SP' : `${idx}`;
      const name = cp.description ? `${day.label} ${cpLbl}: ${cp.description}` : `${day.label} CP ${cpLbl}`;
      wptXml.push(
        `  <wpt lat="${cp.lat.toFixed(6)}" lon="${cp.lng.toFixed(6)}">\n` +
          `    <ele>${cp.elevationM}</ele>\n` +
          `    <name>${esc(name)}</name>\n` +
          `    <desc>${esc(`${cp.mgrsZone} ${cp.mgrs8Digit} ${cp.remarks || ''}`.trim())}</desc>\n` +
          `  </wpt>`
      );
    });

    const coords = tracedGeometriesByDay[day.id] || day.checkpoints.map((c) => [c.lng, c.lat]);
    if (coords.length >= 2) {
      const pts = coords
        .map(([lng, lat]) => `      <trkpt lat="${lat.toFixed(6)}" lon="${lng.toFixed(6)}" />`)
        .join('\n');
      trkXml.push(
        `  <trk>\n` +
          `    <name>${esc(`${day.header.activityName || 'HK Scout Hike'} - ${day.label} (${day.header.date})`)}</name>\n` +
          `    <trkseg>\n${pts}\n    </trkseg>\n` +
          `  </trk>`
      );
    }
  }

  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<gpx version="1.1" creator="HK Scout Hike Planner (iB20000)" xmlns="http://www.topografix.com/GPX/1/1">\n` +
    `${wptXml.join('\n')}\n` +
    `${trkXml.join('\n')}\n` +
    `</gpx>\n`
  );
}

export function importCheckpointsFromGpx(xmlText: string): Array<{
  lng: number;
  lat: number;
  name: string;
  ele?: number;
}> {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, 'application/xml');
  const wpts = Array.from(doc.querySelectorAll('wpt, rtept'));
  if (wpts.length >= 2) {
    return wpts
      .map((el) => {
        const lat = parseFloat(el.getAttribute('lat') || '');
        const lng = parseFloat(el.getAttribute('lon') || '');
        const name = el.querySelector('name')?.textContent?.trim() || '';
        const eleTxt = el.querySelector('ele')?.textContent;
        const ele = eleTxt ? Math.round(parseFloat(eleTxt)) : undefined;
        return { lng, lat, name, ele };
      })
      .filter((p) => Number.isFinite(p.lng) && Number.isFinite(p.lat));
  }

  // If GPX only has trkpt, subsample key points (~1 per km / endpoints)
  const trkpts = Array.from(doc.querySelectorAll('trkpt'))
    .map((el) => ({
      lat: parseFloat(el.getAttribute('lat') || ''),
      lng: parseFloat(el.getAttribute('lon') || ''),
      name: '',
    }))
    .filter((p) => Number.isFinite(p.lng) && Number.isFinite(p.lat));

  if (trkpts.length <= 12) return trkpts;
  const step = Math.max(1, Math.floor(trkpts.length / 8));
  const picked = [];
  for (let i = 0; i < trkpts.length - 1; i += step) {
    picked.push(trkpts[i]);
  }
  picked.push(trkpts[trkpts.length - 1]);
  return picked;
}
