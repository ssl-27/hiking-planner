import { computeMgrsGridBearingDeg, computePolylineDistanceMeters } from './mgrs';
import { spatialEngine } from './spatialData';
import type {
  Checkpoint,
  ComputedLeg,
  DayPlan,
  PaceSettings,
  ProfileSample,
} from '../types/planner';

export function getCpLabel(index: number): string {
  return index === 0 ? 'SP' : String(index);
}

export function getLegKey(fromCpId: string, toCpId: string): string {
  return `${fromCpId}->${toCpId}`;
}

export function parseHhMmToMins(hhmm: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec((hhmm || '').trim());
  if (!m) return 8 * 60 + 30;
  return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
}

export function formatMinsToHhMm(totalMins: number): string {
  const wrapped = ((Math.round(totalMins) % 1440) + 1440) % 1440;
  const hh = Math.floor(wrapped / 60)
    .toString()
    .padStart(2, '0');
  const mm = (wrapped % 60).toString().padStart(2, '0');
  return `${hh}:${mm}`;
}

export interface ComputedDaySummary {
  legs: ComputedLeg[];
  fullProfile: ProfileSample[];
  totalAscentM: number;
  totalDescentM: number;
  totalContoursUp: number;
  totalContoursDown: number;
  totalDistanceKm: number;
  totalMovingMins: number;
  totalRestMins: number;
  finalArrivalTime: string;
  ascentRateMPerHr: number; // e.g. 20m / 3min * 60 = 400 m/hr
  descentRateMPerHr: number; // e.g. 20m / 3min * 60 = 400 m/hr
}

export async function computeDayRoute(
  day: DayPlan,
  pace: PaceSettings
): Promise<ComputedDaySummary> {
  const cps: Checkpoint[] = day.checkpoints;
  const ascentRateMPerHr =
    pace.contourUpMins > 0 ? Math.round((20 / pace.contourUpMins) * 60) : 0;
  const descentRateMPerHr =
    pace.contourDownMins > 0 ? Math.round((20 / pace.contourDownMins) * 60) : 0;

  if (cps.length < 2) {
    const singleProfile: ProfileSample[] =
      cps.length === 1
        ? [
            {
              distKm: 0,
              elevM: cps[0].elevationM,
              kind: 'cp',
              cpLabel: 'SP',
              cpId: cps[0].id,
            },
          ]
        : [];
    return {
      legs: [],
      fullProfile: singleProfile,
      totalAscentM: 0,
      totalDescentM: 0,
      totalContoursUp: 0,
      totalContoursDown: 0,
      totalDistanceKm: 0,
      totalMovingMins: 0,
      totalRestMins: 0,
      finalArrivalTime: day.startDepartureTime || '08:30',
      ascentRateMPerHr,
      descentRateMPerHr,
    };
  }

  const legs: ComputedLeg[] = [];
  const fullProfile: ProfileSample[] = [];
  let cumulativeKm = 0;
  let clockMins = parseHhMmToMins(day.startDepartureTime || '08:30');

  let totalAscentM = 0;
  let totalDescentM = 0;
  let totalContoursUp = 0;
  let totalContoursDown = 0;
  let totalMovingMins = 0;
  let totalRestMins = 0;

  for (let i = 0; i < cps.length - 1; i++) {
    const fromCp = cps[i];
    const toCp = cps[i + 1];
    const key = getLegKey(fromCp.id, toCp.id);
    const custom = day.legs[key] || { mode: 'snap', waypoints: [] };
    const snap = custom.mode === 'snap';

    // Route through optional intermediate detour waypoints
    const controlPts: [number, number][] = [
      [fromCp.lng, fromCp.lat],
      ...custom.waypoints.map((w): [number, number] => [w.lng, w.lat]),
      [toCp.lng, toCp.lat],
    ];

    const stitched: [number, number][] = [];
    let legSnapFallback = false;
    for (let s = 0; s < controlPts.length - 1; s++) {
      const { path: subPath, snapFallback } = await spatialEngine.routeSegmentWithStatus(
        controlPts[s],
        controlPts[s + 1],
        snap
      );
      if (snapFallback) {
        legSnapFallback = true;
      }
      if (s === 0) {
        stitched.push(...subPath);
      } else {
        stitched.push(...subPath.slice(1));
      }
    }

    const distMeters = computePolylineDistanceMeters(stitched);
    const distanceKm = Math.round((distMeters / 1000) * 100) / 100;
    const legStartKm = cumulativeKm;
    cumulativeKm = Math.round((cumulativeKm + distanceKm) * 100) / 100;

    const forwardBearingDeg = computeMgrsGridBearingDeg(
      fromCp.lng,
      fromCp.lat,
      toCp.lng,
      toCp.lat
    );

    const { contoursUp, contoursDown, contourSequence, profileSamples } =
      await spatialEngine.analyzeLegContoursAndProfile(
        stitched,
        fromCp.elevationM,
        toCp.elevationM,
        legStartKm,
        getCpLabel(i),
        fromCp.id
      );

    const ascentM = contoursUp * 20;
    const descentM = contoursDown * 20;

    const flatMins = pace.baseSpeedKmh > 0 ? (distanceKm / pace.baseSpeedKmh) * 60 : 0;
    const climbMins = contoursUp * pace.contourUpMins + contoursDown * pace.contourDownMins;
    const movingTimeMins = Math.max(1, Math.round(flatMins + climbMins));

    const departureTime = formatMinsToHhMm(clockMins);
    const arrivalMins = clockMins + movingTimeMins;
    const arrivalTime = formatMinsToHhMm(arrivalMins);

    // Rest on row i corresponds to rest taken after arriving at CP (i+1), except final destination has 0 rest
    const restAfterLeg =
      i < cps.length - 2
        ? Math.max(0, Math.round(fromCp.restMins || 0))
        : Math.max(0, Math.round(fromCp.restMins || 0));
    clockMins = arrivalMins + restAfterLeg;

    totalAscentM += ascentM;
    totalDescentM += descentM;
    totalContoursUp += contoursUp;
    totalContoursDown += contoursDown;
    totalMovingMins += movingTimeMins;
    totalRestMins += restAfterLeg;

    fullProfile.push(...profileSamples);

    legs.push({
      fromCpId: fromCp.id,
      toCpId: toCp.id,
      mode: custom.mode,
      snapFallback: legSnapFallback,
      geometry: stitched,
      forwardBearingDeg,
      contoursUp,
      contoursDown,
      ascentM,
      descentM,
      distanceKm,
      cumulativeKm,
      movingTimeMins,
      departureTime,
      arrivalTime,
      contourSequence,
      profileSamples,
    });
  }

  // Append final Checkpoint marker to fullProfile
  const lastCp = cps[cps.length - 1];
  fullProfile.push({
    distKm: cumulativeKm,
    elevM: lastCp.elevationM,
    kind: 'cp',
    cpLabel: getCpLabel(cps.length - 1),
    cpId: lastCp.id,
  });

  fullProfile.sort((a, b) => a.distKm - b.distKm);

  return {
    legs,
    fullProfile,
    totalAscentM,
    totalDescentM,
    totalContoursUp,
    totalContoursDown,
    totalDistanceKm: cumulativeKm,
    totalMovingMins,
    totalRestMins,
    finalArrivalTime: legs[legs.length - 1]?.arrivalTime || day.startDepartureTime,
    ascentRateMPerHr,
    descentRateMPerHr,
  };
}
