import { getCpLabel, type ComputedDaySummary } from './routeCalculator';
import type { DayPlan } from '../types/planner';

export const A4_LANDSCAPE_W_MM = 297;
export const A4_LANDSCAPE_H_MM = 210;

// 1:20,000 horizontal scale => 1 km (1,000,000 mm) / 20,000 = 50 mm (5 cm)
export const MM_PER_KM_AT_1_20000 = 50;
export const KM_PER_A4_STRIP = 5.0; // 5.0 km * 50 mm/km = 250 mm plot width per A4 sheet

export const PLOT_LEFT_MM = 25;
export const PLOT_TOP_MM = 33;
export const PLOT_WIDTH_MM = 250; // 25.0 cm = 5.00 km
export const PLOT_HEIGHT_MM = 155; // 15.5 cm vertical graph-paper height

export interface ProfileCheckpointMark {
  cpId: string;
  label: string;
  description: string;
  distKm: number;
  elevM: number;
}

export interface ElevationStripPage {
  pageIndex: number;
  totalPages: number;
  startKm: number;
  endKm: number;
  baseElevM: number;
  topElevM: number;
  mmPerMeterElev: number; // 0.05 * VE (e.g. VE=5 => 0.25 mm/m => 20m = 5mm)
  verticalScaleDenom: number; // Math.round(20000 / VE)
  curvePoints: Array<{ distKm: number; elevM: number; xMm: number; yMm: number }>;
  cpMarks: Array<ProfileCheckpointMark & { xMm: number; yMm: number }>;
  hasLeftJoin: boolean;
  hasRightJoin: boolean;
}

export function build1To20000ProfilePages(
  day: DayPlan,
  summary: ComputedDaySummary,
  verticalExaggeration: number
): ElevationStripPage[] {
  const ve = Math.max(1, Math.min(20, verticalExaggeration || 5));
  const mmPerMeterElev = 0.05 * ve; // at 1:20,000, 1m = 0.05mm * VE
  const verticalScaleDenom = Math.round(20000 / ve);

  const totalKm = Math.max(0.2, summary.totalDistanceKm || 0);
  const totalPages = Math.max(1, Math.ceil(totalKm / KM_PER_A4_STRIP));

  // Determine clean 20m/100m-aligned elevation baseline across all pages of the day
  const allElevs = [
    ...day.checkpoints.map((c) => c.elevationM),
    ...summary.fullProfile.map((p) => p.elevM),
  ].filter((e) => Number.isFinite(e));

  const minElev = allElevs.length > 0 ? Math.min(...allElevs) : 0;
  const maxElev = allElevs.length > 0 ? Math.max(...allElevs) : 300;
  const maxSpanM = PLOT_HEIGHT_MM / mmPerMeterElev; // e.g., 155 / 0.25 = 620m at VE=5

  let baseElevM = 0;
  if (maxElev + 20 > maxSpanM) {
    baseElevM = Math.max(0, Math.floor((minElev - 40) / 100) * 100);
  }
  const topElevM = baseElevM + Math.floor(maxSpanM / 20) * 20;

  // Build exact CP cumulative distances
  const cpMarksAll: ProfileCheckpointMark[] = [];
  day.checkpoints.forEach((cp, idx) => {
    const distKm = idx === 0 ? 0 : summary.legs[idx - 1]?.cumulativeKm ?? 0;
    cpMarksAll.push({
      cpId: cp.id,
      label: getCpLabel(idx),
      description: cp.description || '',
      distKm,
      elevM: cp.elevationM,
    });
  });

  const rawSamples =
    summary.fullProfile.length >= 2
      ? summary.fullProfile
      : cpMarksAll.map((m) => ({ distKm: m.distKm, elevM: m.elevM }));

  const elevAtKm = (km: number): number => {
    if (rawSamples.length === 0) return 0;
    if (km <= rawSamples[0].distKm) return rawSamples[0].elevM;
    const last = rawSamples[rawSamples.length - 1];
    if (km >= last.distKm) return last.elevM;
    for (let i = 0; i < rawSamples.length - 1; i++) {
      const a = rawSamples[i];
      const b = rawSamples[i + 1];
      if (km >= a.distKm && km <= b.distKm) {
        const span = b.distKm - a.distKm;
        if (span < 1e-6) return b.elevM;
        const t = (km - a.distKm) / span;
        return a.elevM + t * (b.elevM - a.elevM);
      }
    }
    return last.elevM;
  };

  const pages: ElevationStripPage[] = [];

  for (let p = 0; p < totalPages; p++) {
    const startKm = p * KM_PER_A4_STRIP;
    const endKm = (p + 1) * KM_PER_A4_STRIP;

    const xForKm = (km: number) => PLOT_LEFT_MM + (km - startKm) * MM_PER_KM_AT_1_20000;
    const yForElev = (elevM: number) => {
      const clamped = Math.max(baseElevM, Math.min(baseElevM + maxSpanM, elevM));
      return PLOT_TOP_MM + PLOT_HEIGHT_MM - (clamped - baseElevM) * mmPerMeterElev;
    };

    const segSamples: Array<{ distKm: number; elevM: number }> = [];
    if (totalKm > startKm && rawSamples.length >= 2) {
      if (startKm > 0) {
        segSamples.push({ distKm: startKm, elevM: elevAtKm(startKm) });
      }
      for (const s of rawSamples) {
        if (s.distKm >= startKm && s.distKm <= Math.min(endKm, totalKm)) {
          segSamples.push({ distKm: s.distKm, elevM: s.elevM });
        }
      }
      if (totalKm > endKm) {
        segSamples.push({ distKm: endKm, elevM: elevAtKm(endKm) });
      }
    }

    const curvePoints = segSamples.map((s) => ({
      distKm: s.distKm,
      elevM: s.elevM,
      xMm: xForKm(s.distKm),
      yMm: yForElev(s.elevM),
    }));

    const cpMarks = cpMarksAll
      .filter((m) => (p === 0 ? m.distKm >= startKm : m.distKm > startKm - 1e-6) && m.distKm <= endKm + 1e-6)
      .map((m) => ({
        ...m,
        xMm: xForKm(m.distKm),
        yMm: yForElev(m.elevM),
      }));

    pages.push({
      pageIndex: p,
      totalPages,
      startKm,
      endKm,
      baseElevM,
      topElevM,
      mmPerMeterElev,
      verticalScaleDenom,
      curvePoints,
      cpMarks,
      hasLeftJoin: p > 0,
      hasRightJoin: p < totalPages - 1,
    });
  }

  return pages;
}
