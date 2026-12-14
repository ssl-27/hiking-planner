import { jsPDF } from 'jspdf';
import {
  A4_LANDSCAPE_H_MM,
  A4_LANDSCAPE_W_MM,
  build1To20000ProfilePages,
  MM_PER_KM_AT_1_20000,
  PLOT_HEIGHT_MM,
  PLOT_LEFT_MM,
  PLOT_TOP_MM,
  PLOT_WIDTH_MM,
  type ElevationStripPage,
} from './elevationProfileLayout';
import { getCpLabel, type ComputedDaySummary } from './routeCalculator';
import type { DayPlan, PlannerProject } from '../types/planner';

const PX_PER_MM = 10; // 2970 x 2100 (~254 DPI) crisp vector-like canvas mapped 1:1 to 297mm x 210mm
const FONT_STACK = '"Noto Sans HK", "Microsoft JhengHei", "PingFang HK", sans-serif';
const MONO_STACK = '"JetBrains Mono", monospace';

function createA4Canvas(): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
} {
  const canvas = document.createElement('canvas');
  canvas.width = A4_LANDSCAPE_W_MM * PX_PER_MM;
  canvas.height = A4_LANDSCAPE_H_MM * PX_PER_MM;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(PX_PER_MM, PX_PER_MM); // Draw directly in exact millimeters!
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, A4_LANDSCAPE_W_MM, A4_LANDSCAPE_H_MM);
  return { canvas, ctx };
}

function drawCell(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  opts: {
    fill?: string;
    stroke?: string;
    lineWidth?: number;
    text?: string;
    bold?: boolean;
    fontSizeMm?: number;
    align?: 'left' | 'center' | 'right';
    mono?: boolean;
    color?: string;
  }
) {
  if (opts.fill) {
    ctx.fillStyle = opts.fill;
    ctx.fillRect(x, y, w, h);
  }
  if (opts.stroke) {
    ctx.strokeStyle = opts.stroke;
    ctx.lineWidth = opts.lineWidth ?? 0.25;
    ctx.strokeRect(x, y, w, h);
  }
  if (opts.text !== undefined && opts.text !== '') {
    const fs = opts.fontSizeMm ?? 2.8;
    ctx.font = `${opts.bold ? '700' : '500'} ${fs}px ${opts.mono ? MONO_STACK : FONT_STACK}`;
    ctx.fillStyle = opts.color ?? '#142018';
    ctx.textBaseline = 'middle';
    const lines = String(opts.text).split('\n');
    const lineH = fs * 1.18;
    const startY = y + h / 2 - ((lines.length - 1) * lineH) / 2;

    lines.forEach((ln, idx) => {
      const ly = startY + idx * lineH;
      if (opts.align === 'left') {
        ctx.textAlign = 'left';
        ctx.fillText(ln, x + 1.4, ly, Math.max(1, w - 2.8));
      } else if (opts.align === 'right') {
        ctx.textAlign = 'right';
        ctx.fillText(ln, x + w - 1.4, ly, Math.max(1, w - 2.8));
      } else {
        ctx.textAlign = 'center';
        ctx.fillText(ln, x + w / 2, ly, Math.max(1, w - 1.6));
      }
    });
  }
}

function renderRouteChartPageMm(
  day: DayPlan,
  summary: ComputedDaySummary,
  project: PlannerProject
): HTMLCanvasElement {
  const { canvas, ctx } = createA4Canvas();
  const marginX = 10;
  const topY = 9;
  const totalW = A4_LANDSCAPE_W_MM - marginX * 2; // 277 mm

  // Column widths in mm across B..T (19 columns summing to 277 mm)
  const colWidths = [
    9, // B: CP
    13.5, // C: Zone
    17, // D: 8-digit GR
    33, // E: 描述
    11.5, // F: 高度
    13, // G: 前視方位
    11.5, // H: 上升
    11.5, // I: 下降
    12.5, // J: 距離
    12.5, // K: 累積
    13, // L: 預算出發
    11, // M: 預算需時
    13, // N: 預算到達
    11, // O: 預算休息
    13, // P: 實際出發
    11, // Q: 實際需時
    13, // R: 實際到達
    11, // S: 實際休息
    36, // T: 領航/備註
  ];

  const colX: number[] = [marginX];
  for (let i = 0; i < colWidths.length; i++) {
    colX.push(colX[i] + colWidths[i]);
  }
  const spanW = (cStart: number, cEndInclusive: number) => colX[cEndInclusive + 1] - colX[cStart];

  const BLUE_FILL = '#c9daf8';
  const BLUE_STROKE = '#4a86e8';
  const PURPLE_FILL = '#d9d2e9';
  const PURPLE_BLOCK = '#b4a7d6';
  const PURPLE_STROKE = '#8e63ce';
  const ORANGE_FILL = '#fce5cd';
  const ORANGE_STROKE = '#e69138';

  // === Metadata Header Rows (4 rows x 6.5mm = 26mm) ===
  const metaH = 6.4;
  drawCell(ctx, colX[0], topY, spanW(0, 0), metaH * 4, {
    fill: BLUE_FILL,
    stroke: BLUE_STROKE,
    text: '行\n程\n表',
    bold: true,
    fontSizeMm: 3.6,
  });

  // Row 2
  drawCell(ctx, colX[1], topY, spanW(1, 2), metaH, { fill: BLUE_FILL, stroke: BLUE_STROKE, text: '活動名稱', bold: true });
  drawCell(ctx, colX[3], topY, spanW(3, 7), metaH, { stroke: BLUE_STROKE, text: `${day.header.activityName || ''} (${day.label})`.trim() });
  drawCell(ctx, colX[8], topY, spanW(8, 9), metaH, { fill: BLUE_FILL, stroke: BLUE_STROKE, text: '分組', bold: true });
  drawCell(ctx, colX[10], topY, spanW(10, 11), metaH, { stroke: BLUE_STROKE, text: day.header.groupName });
  drawCell(ctx, colX[12], topY, spanW(12, 13), metaH, { fill: BLUE_FILL, stroke: BLUE_STROKE, text: '領隊(聯絡)', bold: true });
  drawCell(ctx, colX[14], topY, spanW(14, 18), metaH, { stroke: BLUE_STROKE, text: day.header.leaderContact });

  // Row 3
  const r3Y = topY + metaH;
  drawCell(ctx, colX[1], r3Y, spanW(1, 2), metaH, { fill: BLUE_FILL, stroke: BLUE_STROKE, text: '日期', bold: true });
  drawCell(ctx, colX[3], r3Y, spanW(3, 7), metaH, { stroke: BLUE_STROKE, text: day.header.date, mono: true });
  drawCell(ctx, colX[8], r3Y, spanW(8, 9), metaH, { fill: BLUE_FILL, stroke: BLUE_STROKE, text: '集合時間/地點', bold: true, fontSizeMm: 2.4 });
  drawCell(ctx, colX[10], r3Y, spanW(10, 11), metaH, { stroke: BLUE_STROKE, text: day.header.assemblyTimePlace, fontSizeMm: 2.4 });
  drawCell(ctx, colX[12], r3Y, spanW(12, 13), metaH, { fill: BLUE_FILL, stroke: BLUE_STROKE, text: '午饍時間/地點', bold: true, fontSizeMm: 2.4 });
  drawCell(ctx, colX[14], r3Y, spanW(14, 15), metaH, { stroke: BLUE_STROKE, text: day.header.lunchTimePlace, fontSizeMm: 2.4 });
  drawCell(ctx, colX[16], r3Y, spanW(16, 17), metaH, { fill: BLUE_FILL, stroke: BLUE_STROKE, text: '解散時間/地點', bold: true, fontSizeMm: 2.4 });
  drawCell(ctx, colX[18], r3Y, spanW(18, 18), metaH, { stroke: BLUE_STROKE, text: day.header.dismissTimePlace, fontSizeMm: 2.4 });

  // Row 4
  const r4Y = topY + metaH * 2;
  drawCell(ctx, colX[1], r4Y, spanW(1, 2), metaH, { fill: BLUE_FILL, stroke: BLUE_STROKE, text: '地區', bold: true });
  drawCell(ctx, colX[3], r4Y, spanW(3, 7), metaH, { stroke: BLUE_STROKE, text: day.header.district });
  drawCell(ctx, colX[8], r4Y, spanW(8, 9), metaH, { fill: BLUE_FILL, stroke: BLUE_STROKE, text: '使用地圖', bold: true });
  drawCell(ctx, colX[10], r4Y, spanW(10, 11), metaH, { stroke: BLUE_STROKE, text: day.header.mapUsed || 'HM20C' });
  drawCell(ctx, colX[12], r4Y, spanW(12, 13), metaH, { fill: BLUE_FILL, stroke: BLUE_STROKE, text: '地圖年份', bold: true });
  drawCell(ctx, colX[14], r4Y, spanW(14, 15), metaH, { stroke: BLUE_STROKE, text: day.header.mapYear });
  drawCell(ctx, colX[16], r4Y, spanW(16, 17), metaH, { fill: BLUE_FILL, stroke: BLUE_STROKE, text: '地圖版次', bold: true });
  drawCell(ctx, colX[18], r4Y, spanW(18, 18), metaH, { stroke: BLUE_STROKE, text: day.header.mapEdition });

  // Row 5
  const r5Y = topY + metaH * 3;
  drawCell(ctx, colX[1], r5Y, spanW(1, 2), metaH, { fill: BLUE_FILL, stroke: BLUE_STROKE, text: '隊員(聯絡)', bold: true });
  drawCell(ctx, colX[3], r5Y, spanW(3, 18), metaH, { stroke: BLUE_STROKE, text: day.header.membersContact, align: 'left' });

  // === Table Headers ===
  const tblTop = topY + metaH * 4 + 3;
  const grpH = 6.2;
  const subH = 8.8;

  drawCell(ctx, colX[0], tblTop, spanW(0, 4), grpH, { fill: BLUE_FILL, stroke: BLUE_STROKE, text: '控制點', bold: true });
  drawCell(ctx, colX[5], tblTop, spanW(5, 9), grpH, { fill: BLUE_FILL, stroke: BLUE_STROKE, text: '往下一控制點', bold: true });
  drawCell(ctx, colX[10], tblTop, spanW(10, 13), grpH, { fill: BLUE_FILL, stroke: BLUE_STROKE, text: '預算時間', bold: true });
  drawCell(ctx, colX[14], tblTop, spanW(14, 17), grpH, { fill: PURPLE_FILL, stroke: PURPLE_STROKE, text: '實際時間', bold: true });
  drawCell(ctx, colX[18], tblTop, spanW(18, 18), grpH + subH, { fill: PURPLE_FILL, stroke: PURPLE_STROKE, text: '領航/備註', bold: true });

  const subY = tblTop + grpH;
  drawCell(ctx, colX[0], subY, spanW(0, 0), subH, { fill: BLUE_FILL, stroke: BLUE_STROKE, text: 'CP', bold: true });
  drawCell(ctx, colX[1], subY, spanW(1, 2), subH, { fill: BLUE_FILL, stroke: BLUE_STROKE, text: '坐標', bold: true });
  const subCols: Array<[number, string, boolean]> = [
    [3, '描述', false],
    [4, '高度\n(m)', false],
    [5, '前視方位\n(°)', false],
    [6, '上升\n(m)', false],
    [7, '下降\n(m)', false],
    [8, '距離\n(km)', false],
    [9, '累積\n(km)', false],
    [10, '出發\n(hh:mm)', false],
    [11, '需時\n(mins)', false],
    [12, '到達\n(hh:mm)', false],
    [13, '休息\n(mins)', false],
    [14, '出發\n(hh:mm)', true],
    [15, '需時\n(mins)', true],
    [16, '到達\n(hh:mm)', true],
    [17, '休息\n(mins)', true],
  ];
  for (const [ci, txt, isPurp] of subCols) {
    drawCell(ctx, colX[ci], subY, spanW(ci, ci), subH, {
      fill: isPurp ? PURPLE_FILL : BLUE_FILL,
      stroke: isPurp ? PURPLE_STROKE : BLUE_STROKE,
      text: txt,
      bold: true,
      fontSizeMm: 2.35,
    });
  }

  // === Checkpoint Rows ===
  const cps = day.checkpoints;
  const rowCount = cps.length >= 2 ? cps.length : 12;
  const availRowsH = 122;
  const rowH = Math.min(8.2, Math.max(5.2, availRowsH / rowCount));
  let curY = subY + subH;

  for (let i = 0; i < rowCount; i++) {
    const isFinal = i === rowCount - 1;
    const cp = cps[i];
    const leg = summary.legs[i];

    drawCell(ctx, colX[0], curY, colWidths[0], rowH, {
      fill: BLUE_FILL,
      stroke: BLUE_STROKE,
      text: getCpLabel(i),
      bold: true,
      fontSizeMm: 2.5,
    });
    drawCell(ctx, colX[1], curY, colWidths[1], rowH, {
      stroke: BLUE_STROKE,
      text: cp?.mgrsZone || '',
      mono: true,
      fontSizeMm: 2.4,
    });
    drawCell(ctx, colX[2], curY, colWidths[2], rowH, {
      stroke: BLUE_STROKE,
      text: cp?.mgrs8Digit || '',
      mono: true,
      fontSizeMm: 2.5,
    });
    drawCell(ctx, colX[3], curY, colWidths[3], rowH, {
      stroke: BLUE_STROKE,
      text: cp?.description || '',
      align: 'left',
      fontSizeMm: 2.5,
    });
    drawCell(ctx, colX[4], curY, colWidths[4], rowH, {
      stroke: BLUE_STROKE,
      text: cp ? String(cp.elevationM) : '',
      mono: true,
      fontSizeMm: 2.5,
    });

    if (!isFinal) {
      drawCell(ctx, colX[5], curY, colWidths[5], rowH, {
        stroke: BLUE_STROKE,
        text: leg ? `${leg.forwardBearingDeg}°` : '',
        mono: true,
        fontSizeMm: 2.5,
      });
      drawCell(ctx, colX[6], curY, colWidths[6], rowH, {
        stroke: BLUE_STROKE,
        text: leg ? String(leg.ascentM) : '',
        mono: true,
        fontSizeMm: 2.5,
      });
      drawCell(ctx, colX[7], curY, colWidths[7], rowH, {
        stroke: BLUE_STROKE,
        text: leg ? String(leg.descentM) : '',
        mono: true,
        fontSizeMm: 2.5,
      });
      drawCell(ctx, colX[8], curY, colWidths[8], rowH, {
        stroke: BLUE_STROKE,
        text: leg ? leg.distanceKm.toFixed(2) : '',
        mono: true,
        fontSizeMm: 2.5,
      });
      drawCell(ctx, colX[9], curY, colWidths[9], rowH, {
        fill: BLUE_FILL,
        stroke: BLUE_STROKE,
        text: leg ? leg.cumulativeKm.toFixed(2) : '',
        mono: true,
        fontSizeMm: 2.5,
      });
      drawCell(ctx, colX[10], curY, colWidths[10], rowH, {
        fill: i === 0 ? undefined : BLUE_FILL,
        stroke: BLUE_STROKE,
        text: leg ? leg.departureTime : i === 0 ? day.startDepartureTime : '',
        mono: true,
        fontSizeMm: 2.5,
      });
      drawCell(ctx, colX[11], curY, colWidths[11], rowH, {
        fill: BLUE_FILL,
        stroke: BLUE_STROKE,
        text: leg ? String(leg.movingTimeMins) : '',
        mono: true,
        fontSizeMm: 2.5,
      });
      drawCell(ctx, colX[12], curY, colWidths[12], rowH, {
        fill: BLUE_FILL,
        stroke: BLUE_STROKE,
        text: leg ? leg.arrivalTime : '',
        mono: true,
        fontSizeMm: 2.5,
      });
      drawCell(ctx, colX[13], curY, colWidths[13], rowH, {
        stroke: BLUE_STROKE,
        text: leg ? String(cp?.restMins ?? 0) : '',
        mono: true,
        fontSizeMm: 2.5,
      });
      drawCell(ctx, colX[14], curY, colWidths[14], rowH, { stroke: PURPLE_STROKE });
      drawCell(ctx, colX[15], curY, colWidths[15], rowH, { fill: PURPLE_FILL, stroke: PURPLE_STROKE });
      drawCell(ctx, colX[16], curY, colWidths[16], rowH, { stroke: PURPLE_STROKE });
      drawCell(ctx, colX[17], curY, colWidths[17], rowH, { fill: PURPLE_FILL, stroke: PURPLE_STROKE });
    } else {
      // Final Checkpoint & Totals row
      drawCell(ctx, colX[5], curY, colWidths[5], rowH, { fill: PURPLE_BLOCK, stroke: BLUE_STROKE });
      drawCell(ctx, colX[6], curY, colWidths[6], rowH, {
        fill: BLUE_FILL,
        stroke: BLUE_STROKE,
        text: cps.length >= 2 ? String(summary.totalAscentM) : '',
        bold: true,
        mono: true,
        fontSizeMm: 2.5,
      });
      drawCell(ctx, colX[7], curY, colWidths[7], rowH, {
        fill: BLUE_FILL,
        stroke: BLUE_STROKE,
        text: cps.length >= 2 ? String(summary.totalDescentM) : '',
        bold: true,
        mono: true,
        fontSizeMm: 2.5,
      });
      drawCell(ctx, colX[8], curY, colWidths[8], rowH, {
        fill: BLUE_FILL,
        stroke: BLUE_STROKE,
        text: cps.length >= 2 ? summary.totalDistanceKm.toFixed(2) : '',
        bold: true,
        mono: true,
        fontSizeMm: 2.5,
      });
      drawCell(ctx, colX[9], curY, colWidths[9], rowH, { fill: PURPLE_BLOCK, stroke: BLUE_STROKE });
      drawCell(ctx, colX[10], curY, colWidths[10], rowH, { fill: PURPLE_BLOCK, stroke: BLUE_STROKE });
      drawCell(ctx, colX[11], curY, colWidths[11], rowH, {
        fill: BLUE_FILL,
        stroke: BLUE_STROKE,
        text: cps.length >= 2 ? String(summary.totalMovingMins) : '',
        bold: true,
        mono: true,
        fontSizeMm: 2.5,
      });
      drawCell(ctx, colX[12], curY, colWidths[12], rowH, { fill: PURPLE_BLOCK, stroke: BLUE_STROKE });
      drawCell(ctx, colX[13], curY, colWidths[13], rowH, {
        fill: BLUE_FILL,
        stroke: BLUE_STROKE,
        text: cps.length >= 2 ? String(summary.totalRestMins) : '',
        bold: true,
        mono: true,
        fontSizeMm: 2.5,
      });
      drawCell(ctx, colX[14], curY, colWidths[14], rowH, { fill: PURPLE_BLOCK, stroke: PURPLE_STROKE });
      drawCell(ctx, colX[15], curY, colWidths[15], rowH, { fill: PURPLE_FILL, stroke: PURPLE_STROKE, text: '0', mono: true, fontSizeMm: 2.4 });
      drawCell(ctx, colX[16], curY, colWidths[16], rowH, { fill: PURPLE_BLOCK, stroke: PURPLE_STROKE });
      drawCell(ctx, colX[17], curY, colWidths[17], rowH, { fill: PURPLE_FILL, stroke: PURPLE_STROKE, text: '0', mono: true, fontSizeMm: 2.4 });
    }

    drawCell(ctx, colX[18], curY, colWidths[18], rowH, {
      stroke: PURPLE_STROKE,
      text: cp?.remarks || '',
      align: 'left',
      fontSizeMm: 2.4,
    });

    curY += rowH;
  }

  // === Footer Indicators & HKO Astro/Tide Block ===
  const footY = curY + 4;
  const fh1 = 8.2;
  const fh2 = 7.0;

  drawCell(ctx, colX[5], footY, colWidths[5], fh1, { fill: ORANGE_FILL, stroke: ORANGE_STROKE, text: '行程\n指標', bold: true, fontSizeMm: 2.4 });
  drawCell(ctx, colX[6], footY, colWidths[6], fh1, { fill: ORANGE_FILL, stroke: ORANGE_STROKE, text: '上升\n(m/hr)', bold: true, fontSizeMm: 2.3 });
  drawCell(ctx, colX[7], footY, colWidths[7], fh1, { fill: ORANGE_FILL, stroke: ORANGE_STROKE, text: '總下降\n(m/hr)', bold: true, fontSizeMm: 2.3 });
  drawCell(ctx, colX[8], footY, colWidths[8], fh1, { fill: ORANGE_FILL, stroke: ORANGE_STROKE, text: '總距離\n(km/hr)', bold: true, fontSizeMm: 2.3 });

  drawCell(ctx, colX[6], footY + fh1, colWidths[6], fh2, { stroke: ORANGE_STROKE, text: String(summary.ascentRateMPerHr), mono: true });
  drawCell(ctx, colX[7], footY + fh1, colWidths[7], fh2, { stroke: ORANGE_STROKE, text: String(summary.descentRateMPerHr), mono: true });
  drawCell(ctx, colX[8], footY + fh1, colWidths[8], fh2, { stroke: ORANGE_STROKE, text: String(project.pace.baseSpeedKmh), mono: true });

  drawCell(ctx, colX[10], footY, colWidths[10], fh1, { fill: ORANGE_FILL, stroke: ORANGE_STROKE, text: '日出\n(hh:mm)', bold: true, fontSizeMm: 2.3 });
  drawCell(ctx, colX[11], footY, colWidths[11], fh1, { fill: ORANGE_FILL, stroke: ORANGE_STROKE, text: '日落\n(hh:mm)', bold: true, fontSizeMm: 2.3 });
  drawCell(ctx, colX[12], footY, colWidths[12], fh1, { fill: ORANGE_FILL, stroke: ORANGE_STROKE, text: '月出\n(hh:mm)', bold: true, fontSizeMm: 2.3 });
  drawCell(ctx, colX[13], footY, colWidths[13], fh1, { fill: ORANGE_FILL, stroke: ORANGE_STROKE, text: '月落\n(hh:mm)', bold: true, fontSizeMm: 2.3 });
  drawCell(ctx, colX[14], footY, spanW(14, 17), fh1, {
    fill: ORANGE_FILL,
    stroke: ORANGE_STROKE,
    text: '潮水時間 / 潮水高度\n(hh:mm) / (m)',
    bold: true,
    fontSizeMm: 2.3,
  });

  drawCell(ctx, colX[10], footY + fh1, colWidths[10], fh2, {
    stroke: ORANGE_STROKE,
    text: day.hkoManualOverrides.sunrise ?? day.hko.sunrise,
    mono: true,
    fontSizeMm: 2.5,
  });
  drawCell(ctx, colX[11], footY + fh1, colWidths[11], fh2, {
    stroke: ORANGE_STROKE,
    text: day.hkoManualOverrides.sunset ?? day.hko.sunset,
    mono: true,
    fontSizeMm: 2.5,
  });
  drawCell(ctx, colX[12], footY + fh1, colWidths[12], fh2, {
    stroke: ORANGE_STROKE,
    text: day.hkoManualOverrides.moonrise ?? day.hko.moonrise,
    mono: true,
    fontSizeMm: 2.5,
  });
  drawCell(ctx, colX[13], footY + fh1, colWidths[13], fh2, {
    stroke: ORANGE_STROKE,
    text: day.hkoManualOverrides.moonset ?? day.hko.moonset,
    mono: true,
    fontSizeMm: 2.5,
  });
  drawCell(ctx, colX[14], footY + fh1, spanW(14, 17), fh2, {
    stroke: ORANGE_STROKE,
    text: day.hkoManualOverrides.tideSummary ?? day.hko.tideSummary,
    fontSizeMm: 2.25,
  });

  // Attribution footer
  ctx.font = `400 2.1px ${FONT_STACK}`;
  ctx.fillStyle = '#5a685e';
  ctx.textAlign = 'right';
  ctx.fillText(
    `地圖及地形資料來源：香港特別行政區政府地政總署 (iB20000 & 5m DTM) · 天文潮汐資料：香港天文台 | ${totalW}mm A4 Landscape`,
    marginX + totalW,
    A4_LANDSCAPE_H_MM - 5
  );

  return canvas;
}

function renderElevationStripPageMm(
  day: DayPlan,
  summary: ComputedDaySummary,
  page: ElevationStripPage,
  ve: number
): HTMLCanvasElement {
  const { canvas, ctx } = createA4Canvas();

  // === Header & Scale Verification Ruler ===
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillStyle = '#182b20';
  ctx.font = `700 4.6px ${FONT_STACK}`;
  const title = `${day.header.activityName ? `${day.header.activityName} — ` : ''}路線縱切面圖 (${day.label})`;
  ctx.fillText(title, PLOT_LEFT_MM, 12);

  ctx.font = `500 2.9px ${FONT_STACK}`;
  ctx.fillStyle = '#364d3e';
  const scaleMeta =
    `日期：${day.header.date || '未填寫'}   |   水平比例：1:20,000 (1 km = 5 cm)   |   ` +
    `垂直比例：1:${page.verticalScaleDenom.toLocaleString()}   |   垂直誇大率 (VE)：${ve} 倍` +
    (page.totalPages > 1 ? `   |   分段紙張：第 ${page.pageIndex + 1} / ${page.totalPages} 頁` : '');
  ctx.fillText(scaleMeta, PLOT_LEFT_MM, 19.5);

  // Physical 5 cm (50.0 mm) = 1 km Calibration Ruler at top-right!
  const rulerX = PLOT_LEFT_MM + PLOT_WIDTH_MM - 50;
  const rulerY = 13;
  ctx.strokeStyle = '#182b20';
  ctx.lineWidth = 0.4;
  ctx.beginPath();
  ctx.moveTo(rulerX, rulerY + 3);
  ctx.lineTo(rulerX + 50, rulerY + 3);
  ctx.stroke();
  for (let cm = 0; cm <= 5; cm++) {
    const tx = rulerX + cm * 10;
    ctx.beginPath();
    ctx.moveTo(tx, rulerY + 0.5);
    ctx.lineTo(tx, rulerY + 3);
    ctx.stroke();
  }
  ctx.font = `600 2.3px ${FONT_STACK}`;
  ctx.textAlign = 'center';
  ctx.fillText('列印比例尺檢核：5.0 cm = 1.0 km (請以 100% 實際大小列印)', rulerX + 25, rulerY + 6.5);

  // === Millimeter Graph Paper (方格紙: 1mm, 5mm, 10mm, 50mm) ===
  const boxRight = PLOT_LEFT_MM + PLOT_WIDTH_MM;
  const boxBottom = PLOT_TOP_MM + PLOT_HEIGHT_MM;

  ctx.fillStyle = '#fcfdfb';
  ctx.fillRect(PLOT_LEFT_MM, PLOT_TOP_MM, PLOT_WIDTH_MM, PLOT_HEIGHT_MM);

  // Vertical mm lines (0 .. 250 mm)
  for (let mm = 0; mm <= PLOT_WIDTH_MM; mm += 1) {
    const x = PLOT_LEFT_MM + mm;
    if (mm % 50 === 0) {
      ctx.strokeStyle = '#5c8763';
      ctx.lineWidth = 0.38;
    } else if (mm % 10 === 0) {
      ctx.strokeStyle = '#8eb393';
      ctx.lineWidth = 0.24;
    } else if (mm % 5 === 0) {
      ctx.strokeStyle = '#b9d1bc';
      ctx.lineWidth = 0.16;
    } else {
      ctx.strokeStyle = '#e0ece1';
      ctx.lineWidth = 0.1;
    }
    ctx.beginPath();
    ctx.moveTo(x, PLOT_TOP_MM);
    ctx.lineTo(x, boxBottom);
    ctx.stroke();
  }

  // Horizontal mm lines (measured upward from boxBottom so 0mm aligns with baseElevM!)
  for (let mmUp = 0; mmUp <= PLOT_HEIGHT_MM; mmUp += 1) {
    const y = boxBottom - mmUp;
    if (mmUp % 50 === 0) {
      ctx.strokeStyle = '#5c8763';
      ctx.lineWidth = 0.35;
    } else if (mmUp % 10 === 0) {
      ctx.strokeStyle = '#8eb393';
      ctx.lineWidth = 0.24;
    } else if (mmUp % 5 === 0) {
      ctx.strokeStyle = '#b9d1bc';
      ctx.lineWidth = 0.16;
    } else {
      ctx.strokeStyle = '#e0ece1';
      ctx.lineWidth = 0.1;
    }
    ctx.beginPath();
    ctx.moveTo(PLOT_LEFT_MM, y);
    ctx.lineTo(boxRight, y);
    ctx.stroke();
  }

  // Outer graph frame
  ctx.strokeStyle = '#1f3627';
  ctx.lineWidth = 0.5;
  ctx.strokeRect(PLOT_LEFT_MM, PLOT_TOP_MM, PLOT_WIDTH_MM, PLOT_HEIGHT_MM);

  // === Y-Axis Elevation Labels (every 20m tick, every 100m bold label) ===
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (let elev = page.baseElevM; elev <= page.topElevM; elev += 20) {
    const y = boxBottom - (elev - page.baseElevM) * page.mmPerMeterElev;
    if (y < PLOT_TOP_MM - 0.1) break;
    const is100 = elev % 100 === 0;
    ctx.strokeStyle = '#1f3627';
    ctx.lineWidth = is100 ? 0.4 : 0.22;
    ctx.beginPath();
    ctx.moveTo(PLOT_LEFT_MM - (is100 ? 2.2 : 1.2), y);
    ctx.lineTo(PLOT_LEFT_MM, y);
    ctx.stroke();

    if (is100 || page.topElevM - page.baseElevM <= 260) {
      ctx.font = `${is100 ? '700' : '400'} ${is100 ? '2.6' : '2.1'}px ${MONO_STACK}`;
      ctx.fillStyle = is100 ? '#182b20' : '#4a6252';
      ctx.fillText(`${elev}m`, PLOT_LEFT_MM - 2.8, y);
    }
  }

  // === X-Axis Distance Labels (every 0.5 km & 1.0 km) ===
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (let dKm = page.startKm; dKm <= page.endKm + 1e-6; dKm += 0.5) {
    const x = PLOT_LEFT_MM + (dKm - page.startKm) * MM_PER_KM_AT_1_20000;
    const isWholeKm = Math.abs(dKm - Math.round(dKm)) < 1e-4;
    ctx.strokeStyle = '#1f3627';
    ctx.lineWidth = isWholeKm ? 0.42 : 0.24;
    ctx.beginPath();
    ctx.moveTo(x, boxBottom);
    ctx.lineTo(x, boxBottom + (isWholeKm ? 2.2 : 1.3));
    ctx.stroke();

    ctx.font = `${isWholeKm ? '700' : '400'} ${isWholeKm ? '2.6' : '2.1'}px ${MONO_STACK}`;
    ctx.fillStyle = isWholeKm ? '#182b20' : '#4a6252';
    ctx.fillText(`${dKm.toFixed(isWholeKm ? 1 : 1)} km`, x, boxBottom + 2.8);
  }

  // === Multi-Page Tape-Alignment / Join Marks ===
  ctx.save();
  if (page.hasLeftJoin) {
    ctx.strokeStyle = '#b42318';
    ctx.lineWidth = 0.45;
    ctx.setLineDash([2, 1.5]);
    ctx.beginPath();
    ctx.moveTo(PLOT_LEFT_MM, PLOT_TOP_MM - 4);
    ctx.lineTo(PLOT_LEFT_MM, boxBottom + 8);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#b42318';
    ctx.font = `700 2.3px ${FONT_STACK}`;
    ctx.textAlign = 'left';
    ctx.fillText(`◀ 接合上一頁 (${page.startKm.toFixed(1)} km)`, PLOT_LEFT_MM + 1.2, PLOT_TOP_MM - 3.5);
  }
  if (page.hasRightJoin) {
    ctx.strokeStyle = '#b42318';
    ctx.lineWidth = 0.45;
    ctx.setLineDash([2, 1.5]);
    ctx.beginPath();
    ctx.moveTo(boxRight, PLOT_TOP_MM - 4);
    ctx.lineTo(boxRight, boxBottom + 8);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#b42318';
    ctx.font = `700 2.3px ${FONT_STACK}`;
    ctx.textAlign = 'right';
    ctx.fillText(`接合下一頁 (${page.endKm.toFixed(1)} km) ▶`, boxRight - 1.2, PLOT_TOP_MM - 3.5);
  }
  ctx.restore();

  // === Terrain Cross-Section Fill & Curve ===
  if (page.curvePoints.length >= 2) {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(page.curvePoints[0].xMm, boxBottom);
    for (const pt of page.curvePoints) {
      ctx.lineTo(pt.xMm, pt.yMm);
    }
    ctx.lineTo(page.curvePoints[page.curvePoints.length - 1].xMm, boxBottom);
    ctx.closePath();
    ctx.fillStyle = 'rgba(43, 10cb, 65, 0.14)';
    // Valid RGBA fill
    ctx.fillStyle = 'rgba(42, 108, 69, 0.16)';
    ctx.fill();

    ctx.beginPath();
    page.curvePoints.forEach((pt, idx) => {
      if (idx === 0) ctx.moveTo(pt.xMm, pt.yMm);
      else ctx.lineTo(pt.xMm, pt.yMm);
    });
    ctx.strokeStyle = '#1b4d2e';
    ctx.lineWidth = 0.7;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.restore();
  }

  // === Prominent Checkpoint Markers, Drop-Lines & Callout Badges ===
  page.cpMarks.forEach((cp, idx) => {
    // Vertical dashed drop-line from CP point down to bottom axis
    ctx.save();
    ctx.strokeStyle = '#b42318';
    ctx.lineWidth = 0.38;
    ctx.setLineDash([1.6, 1.2]);
    ctx.beginPath();
    ctx.moveTo(cp.xMm, cp.yMm);
    ctx.lineTo(cp.xMm, boxBottom);
    ctx.stroke();
    ctx.restore();

    // Point marker on terrain profile
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#b42318';
    ctx.lineWidth = 0.65;
    ctx.beginPath();
    ctx.arc(cp.xMm, cp.yMm, 1.45, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Stagger callout height slightly when two CPs are very close horizontally
    const prevCp = page.cpMarks[idx - 1];
    const closeToPrev = prevCp && Math.abs(cp.xMm - prevCp.xMm) < 16;
    const badgeOffsetMm = closeToPrev && idx % 2 === 1 ? 13 : 6.5;
    const labelY = Math.max(PLOT_TOP_MM + 4, cp.yMm - badgeOffsetMm);

    // Connector stem to badge
    ctx.strokeStyle = '#b42318';
    ctx.lineWidth = 0.28;
    ctx.beginPath();
    ctx.moveTo(cp.xMm, cp.yMm - 1.5);
    ctx.lineTo(cp.xMm, labelY + 2.2);
    ctx.stroke();

    const titleTxt = cp.label === 'SP' ? 'SP' : `CP ${cp.label}`;
    const subTxt = `${cp.elevM}m · ${cp.distKm.toFixed(2)}km`;
    const descTxt = cp.description ? cp.description.slice(0, 8) : '';

    ctx.font = `700 2.5px ${FONT_STACK}`;
    const w1 = ctx.measureText(titleTxt).width;
    ctx.font = `500 2.1px ${MONO_STACK}`;
    const w2 = ctx.measureText(subTxt).width;
    const w3 = descTxt ? ctx.measureText(descTxt).width + 2 : 0;
    const boxW = Math.max(w1, w2, w3) + 3.6;
    const boxH = descTxt ? 9.8 : 7.0;

    const clampedBoxX = Math.min(
      boxRight - boxW - 0.8,
      Math.max(PLOT_LEFT_MM + 0.8, cp.xMm - boxW / 2)
    );

    ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
    ctx.strokeStyle = '#b42318';
    ctx.lineWidth = 0.32;
    ctx.fillRect(clampedBoxX, labelY - boxH / 2, boxW, boxH);
    ctx.strokeRect(clampedBoxX, labelY - boxH / 2, boxW, boxH);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#b42318';
    ctx.font = `700 2.45px ${FONT_STACK}`;
    ctx.fillText(titleTxt, clampedBoxX + boxW / 2, labelY - (descTxt ? 2.6 : 1.4));

    ctx.fillStyle = '#1f2d24';
    ctx.font = `500 2.0px ${MONO_STACK}`;
    ctx.fillText(subTxt, clampedBoxX + boxW / 2, labelY + (descTxt ? 0.2 : 1.6));

    if (descTxt) {
      ctx.fillStyle = '#3c5243';
      ctx.font = `500 2.0px ${FONT_STACK}`;
      ctx.fillText(descTxt, clampedBoxX + boxW / 2, labelY + 3.0);
    }
  });

  // Footer summary
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#364d3e';
  ctx.font = `500 2.35px ${FONT_STACK}`;
  ctx.fillText(
    `總距離：${summary.totalDistanceKm.toFixed(2)} km   |   總上升：+${summary.totalAscentM} m (${summary.totalContoursUp} 條等高線)   |   總下降：-${summary.totalDescentM} m (${summary.totalContoursDown} 條等高線)   |   預算步行需時：${summary.totalMovingMins} 分鐘`,
    PLOT_LEFT_MM,
    A4_LANDSCAPE_H_MM - 7
  );

  ctx.textAlign = 'right';
  ctx.font = `400 2.05px ${FONT_STACK}`;
  ctx.fillStyle = '#5a685e';
  ctx.fillText(
    '© 香港特別行政區政府地政總署 iB20000 及 5米數碼地形模型 (DTM)',
    boxRight,
    A4_LANDSCAPE_H_MM - 7
  );

  return canvas;
}

export function downloadPlannerA4Pdf(
  project: PlannerProject,
  summariesByDay: Record<string, ComputedDaySummary>,
  mode: 'both' | 'profile-only' | 'chart-only' = 'both'
): void {
  const doc = new jsPDF({
    orientation: 'landscape',
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  let addedPages = 0;
  const appendCanvasPage = (c: HTMLCanvasElement) => {
    if (addedPages > 0) {
      doc.addPage('a4', 'landscape');
    }
    const imgData = c.toDataURL('image/png');
    doc.addImage(imgData, 'PNG', 0, 0, A4_LANDSCAPE_W_MM, A4_LANDSCAPE_H_MM, undefined, 'FAST');
    addedPages++;
  };

  for (const day of project.days) {
    const sum = summariesByDay[day.id] || {
      legs: [],
      fullProfile: [],
      totalAscentM: 0,
      totalDescentM: 0,
      totalContoursUp: 0,
      totalContoursDown: 0,
      totalDistanceKm: 0,
      totalMovingMins: 0,
      totalRestMins: 0,
      finalArrivalTime: day.startDepartureTime,
      ascentRateMPerHr: 400,
      descentRateMPerHr: 400,
    };

    if (mode === 'both' || mode === 'chart-only') {
      appendCanvasPage(renderRouteChartPageMm(day, sum, project));
    }

    if (mode === 'both' || mode === 'profile-only') {
      const stripPages = build1To20000ProfilePages(day, sum, project.verticalExaggeration);
      for (const p of stripPages) {
        appendCanvasPage(renderElevationStripPageMm(day, sum, p, project.verticalExaggeration));
      }
    }
  }

  const firstDay = project.days[0];
  const baseName =
    firstDay?.header.activityName?.trim() || `ScoutHike_${firstDay?.header.date || 'Plan'}`;
  const suffix =
    mode === 'profile-only' ? '_縱切面圖_A4' : mode === 'chart-only' ? '_行程表_A4' : '_行程表及縱切面圖_A4';
  doc.save(`${baseName}${suffix}.pdf`);
}
