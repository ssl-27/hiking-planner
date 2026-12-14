import ExcelJS from 'exceljs';
import { getCpLabel, parseHhMmToMins, type ComputedDaySummary } from './routeCalculator';
import type { DayPlan, PlannerProject } from '../types/planner';

const FILL_HEADER_BLUE: ExcelJS.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FFC9DAF8' },
};

const FILL_ACTUAL_PURPLE: ExcelJS.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FFD9D2E9' },
};

const FILL_BLOCKED_PURPLE: ExcelJS.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FFB4A7D6' },
};

const FILL_FOOTER_ORANGE: ExcelJS.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FFFCE5CD' },
};

const FILL_ZONES_GRAY: ExcelJS.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FFB7B7B7' },
};

const BORDER_THIN_BLUE: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: { argb: 'FF4A86E8' } },
  left: { style: 'thin', color: { argb: 'FF4A86E8' } },
  bottom: { style: 'thin', color: { argb: 'FF4A86E8' } },
  right: { style: 'thin', color: { argb: 'FF4A86E8' } },
};

const BORDER_THIN_PURPLE: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: { argb: 'FF9900FF' } },
  left: { style: 'thin', color: { argb: 'FF9900FF' } },
  bottom: { style: 'thin', color: { argb: 'FF9900FF' } },
  right: { style: 'thin', color: { argb: 'FF9900FF' } },
};

const BORDER_THIN_ORANGE: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: { argb: 'FFE69138' } },
  left: { style: 'thin', color: { argb: 'FFE69138' } },
  bottom: { style: 'thin', color: { argb: 'FFE69138' } },
  right: { style: 'thin', color: { argb: 'FFE69138' } },
};

function populateDayWorksheet(
  ws: ExcelJS.Worksheet,
  day: DayPlan,
  summary: ComputedDaySummary,
  project: PlannerProject
): void {
  ws.pageSetup = {
    paperSize: 9, // A4
    orientation: 'landscape',
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    margins: { left: 0.3, right: 0.3, top: 0.35, bottom: 0.35, header: 0.2, footer: 0.2 },
  };

  ws.columns = [
    { width: 2.5 }, // A: margin
    { width: 5.5 }, // B: CP
    { width: 8.5 }, // C: MGRS Zone
    { width: 10.5 }, // D: 8-digit GR
    { width: 18 }, // E: 描述
    { width: 7.5 }, // F: 高度(m)
    { width: 9 }, // G: 前視方位(°)
    { width: 7.5 }, // H: 上升(m)
    { width: 7.5 }, // I: 下降(m)
    { width: 8 }, // J: 距離(km)
    { width: 8 }, // K: 累積(km)
    { width: 8.5 }, // L: 預算出發
    { width: 7.5 }, // M: 預算需時
    { width: 8.5 }, // N: 預算到達
    { width: 7.5 }, // O: 預算休息
    { width: 8.5 }, // P: 實際出發
    { width: 7.5 }, // Q: 實際需時
    { width: 8.5 }, // R: 實際到達
    { width: 7.5 }, // S: 實際休息
    { width: 18 }, // T: 領航/備註
  ];

  const baseFont: Partial<ExcelJS.Font> = { name: 'Microsoft JhengHei', size: 9 };
  const boldFont: Partial<ExcelJS.Font> = { name: 'Microsoft JhengHei', size: 9, bold: true };

  // === Top Metadata Block (Rows 2..5) ===
  ws.mergeCells('B2:B5');
  ws.getCell('B2').value = '行\n程\n表';
  ws.getCell('B2').font = { name: 'Microsoft JhengHei', size: 13, bold: true };
  ws.getCell('B2').alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
  ws.getCell('B2').fill = FILL_HEADER_BLUE;

  const setMetaLabelVal = (
    lblRange: string,
    lblCell: string,
    lblText: string,
    valRange: string | null,
    valCell: string,
    valText: string
  ) => {
    ws.mergeCells(lblRange);
    const lc = ws.getCell(lblCell);
    lc.value = lblText;
    lc.font = boldFont;
    lc.fill = FILL_HEADER_BLUE;
    lc.alignment = { vertical: 'middle', horizontal: 'center' };

    if (valRange) ws.mergeCells(valRange);
    const vc = ws.getCell(valCell);
    vc.value = valText;
    vc.font = baseFont;
    vc.alignment = { vertical: 'middle', horizontal: 'center' };
  };

  setMetaLabelVal('C2:D2', 'C2', '活動名稱', 'E2:I2', 'E2', day.header.activityName);
  setMetaLabelVal('J2:K2', 'J2', '分組', 'L2:M2', 'L2', day.header.groupName);
  setMetaLabelVal('N2:O2', 'N2', '領隊(聯絡)', 'P2:T2', 'P2', day.header.leaderContact);

  setMetaLabelVal('C3:D3', 'C3', '日期', 'E3:I3', 'E3', day.header.date);
  setMetaLabelVal('J3:K3', 'J3', '集合時間/地點', 'L3:M3', 'L3', day.header.assemblyTimePlace);
  setMetaLabelVal('N3:O3', 'N3', '午饍時間/地點', 'P3:Q3', 'P3', day.header.lunchTimePlace);
  setMetaLabelVal('R3:S3', 'R3', '解散時間/地點', null, 'T3', day.header.dismissTimePlace);

  setMetaLabelVal('C4:D4', 'C4', '地區', 'E4:I4', 'E4', day.header.district);
  setMetaLabelVal('J4:K4', 'J4', '使用地圖', 'L4:M4', 'L4', day.header.mapUsed || 'HM20C');
  setMetaLabelVal('N4:O4', 'N4', '地圖年份', 'P4:Q4', 'P4', day.header.mapYear);
  setMetaLabelVal('R4:S4', 'R4', '地圖版次', null, 'T4', day.header.mapEdition);

  setMetaLabelVal('C5:D5', 'C5', '隊員(聯絡)', 'E5:T5', 'E5', day.header.membersContact);

  for (let r = 2; r <= 5; r++) {
    ws.getRow(r).height = 20;
    for (let c = 2; c <= 20; c++) {
      ws.getCell(r, c).border = BORDER_THIN_BLUE;
    }
  }

  // === Table Header (Rows 7..8) ===
  ws.mergeCells('B7:F7');
  ws.getCell('B7').value = '控制點';
  ws.mergeCells('G7:K7');
  ws.getCell('G7').value = '往下一控制點';
  ws.mergeCells('L7:O7');
  ws.getCell('L7').value = '預算時間';
  ws.mergeCells('P7:S7');
  ws.getCell('P7').value = '實際時間';
  ws.mergeCells('T7:T8');
  ws.getCell('T7').value = '領航/備註';

  ws.mergeCells('C8:D8');
  const row8Headers: Array<[number, string]> = [
    [2, 'CP'],
    [3, '坐標'],
    [5, '描述'],
    [6, '高度\n(m)'],
    [7, '前視方位\n(°)'],
    [8, '上升\n(m)'],
    [9, '下降\n(m)'],
    [10, '距離\n(km)'],
    [11, '累積\n(km)'],
    [12, '出發\n(hh:mm)'],
    [13, '需時\n(mins)'],
    [14, '到達\n(hh:mm)'],
    [15, '休息\n(mins)'],
    [16, '出發\n(hh:mm)'],
    [17, '需時\n(mins)'],
    [18, '到達\n(hh:mm)'],
    [19, '休息\n(mins)'],
  ];
  for (const [colIdx, text] of row8Headers) {
    ws.getCell(8, colIdx).value = text;
  }

  ws.getRow(7).height = 19;
  ws.getRow(8).height = 28;
  for (const r of [7, 8]) {
    for (let c = 2; c <= 20; c++) {
      const cell = ws.getCell(r, c);
      cell.font = boldFont;
      cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
      if (c >= 16) {
        cell.fill = FILL_ACTUAL_PURPLE;
        cell.border = BORDER_THIN_PURPLE;
      } else {
        cell.fill = FILL_HEADER_BLUE;
        cell.border = BORDER_THIN_BLUE;
      }
    }
  }

  // === Checkpoint Rows ===
  const cps = day.checkpoints;
  // Minimum 12 rows (SP + 1..11) like the original template, expanding automatically if cps.length > 12
  const totalCpSlots = Math.max(12, cps.length);
  const startRow = 9;
  const lastRow = startRow + totalCpSlots - 1;
  const footerHdrRow = lastRow + 2;
  const footerValRow = lastRow + 3;
  const zonesStartRow = footerValRow + 2;

  for (let slot = 0; slot < totalCpSlots; slot++) {
    const r = startRow + slot;
    ws.getRow(r).height = 21;
    const isFinalSummaryRow = slot === totalCpSlots - 1;

    // Determine which CP sits in this row:
    // If cps.length >= 2 and cps.length < totalCpSlots, place the final CP on its natural index OR keep empty rows before summary?
    // Wait: in RouteChart 的副本, Row 9..19 are legs and Row 20 is the final/summary row!
    // If cps.length >= 2, placing CPs 0..(cps.length-2) on rows 9..(9+cps.length-2) and placing the final CP (cps.length-1)
    // either right on row (9+cps.length-1) when totalCpSlots = Math.max(2, cps.length) when populated, or 12 when blank!
    const cp = cps[slot];
    const leg = summary.legs[slot];

    ws.getCell(r, 2).value = getCpLabel(slot);
    ws.getCell(r, 2).fill = FILL_HEADER_BLUE;
    ws.getCell(r, 2).font = boldFont;

    if (cp) {
      ws.getCell(r, 3).value = cp.mgrsZone;
      ws.getCell(r, 4).value = cp.mgrs8Digit;
      ws.getCell(r, 5).value = cp.description || '';
      ws.getCell(r, 6).value = cp.elevationM;
      ws.getCell(r, 20).value = cp.remarks || '';
    }

    // MGRS Zone dropdown validation on Column C
    ws.getCell(r, 3).dataValidation = {
      type: 'list',
      allowBlank: true,
      formulae: [`$C$${zonesStartRow + 1}:$C$${zonesStartRow + 4}`],
      showInputMessage: true,
      prompt: 'Please enter MGRS Zone',
    };

    if (!isFinalSummaryRow) {
      if (leg) {
        ws.getCell(r, 7).value = leg.forwardBearingDeg;
        ws.getCell(r, 8).value = leg.ascentM;
        ws.getCell(r, 9).value = leg.descentM;
        ws.getCell(r, 10).value = leg.distanceKm;
        ws.getCell(r, 10).numFmt = '0.00';
      }

      // Live Cumulative Distance (K)
      ws.getCell(r, 11).fill = FILL_HEADER_BLUE;
      ws.getCell(r, 11).numFmt = '0.00';
      ws.getCell(r, 11).value = {
        formula: r === startRow ? `IF(ISBLANK(J${r}),"",J${r})` : `IF(ISBLANK(J${r}),"",N(K${r - 1})+J${r})`,
        result: leg ? leg.cumulativeKm : '',
      };

      // Departure Time (L)
      ws.getCell(r, 12).numFmt = 'hh:mm';
      if (r === startRow) {
        const startFraction = parseHhMmToMins(day.startDepartureTime || '08:30') / 1440;
        ws.getCell(r, 12).value = startFraction;
      } else {
        ws.getCell(r, 12).fill = FILL_HEADER_BLUE;
        ws.getCell(r, 12).value = {
          formula: `IF(OR(N${r - 1}="",ISBLANK(J${r})),"",MOD(N${r - 1}+N(O${r - 1})/1440,1))`,
          result: leg ? parseHhMmToMins(leg.departureTime) / 1440 : '',
        };
      }

      // Naismith Moving Time (M) linked to 行程指標 row!
      ws.getCell(r, 13).fill = FILL_HEADER_BLUE;
      ws.getCell(r, 13).value = {
        formula: `IF(ISBLANK(J${r}),"",ROUND((J${r}/$J$${footerValRow})*60+IF($H$${footerValRow}>0,(N(H${r})/$H$${footerValRow})*60,0)+IF($I$${footerValRow}>0,(N(I${r})/$I$${footerValRow})*60,0),0))`,
        result: leg ? leg.movingTimeMins : '',
      };

      // Arrival Time (N)
      ws.getCell(r, 14).fill = FILL_HEADER_BLUE;
      ws.getCell(r, 14).numFmt = 'hh:mm';
      ws.getCell(r, 14).value = {
        formula: `IF(OR(L${r}="",M${r}=""),"",MOD(L${r}+M${r}/1440,1))`,
        result: leg ? parseHhMmToMins(leg.arrivalTime) / 1440 : '',
      };

      // Rest Time (O)
      if (cp && leg) {
        ws.getCell(r, 15).value = cp.restMins || 0;
      }

      // Actual Time formulas (Q, S)
      ws.getCell(r, 16).numFmt = 'hh:mm';
      ws.getCell(r, 18).numFmt = 'hh:mm';
      ws.getCell(r, 17).fill = FILL_ACTUAL_PURPLE;
      ws.getCell(r, 17).value = {
        formula: `IF(AND(NOT(ISBLANK(P${r})),NOT(ISBLANK(R${r}))),(R${r}-P${r})*24*60,"")`,
        result: '',
      };
      ws.getCell(r, 19).fill = FILL_ACTUAL_PURPLE;
      ws.getCell(r, 19).value = {
        formula: `IF(AND(NOT(ISBLANK(P${r + 1})),NOT(ISBLANK(R${r}))),(P${r + 1}-R${r})*24*60,"")`,
        result: '',
      };
    } else {
      // Final Checkpoint + Summary Totals Row (matching Row 20 of RouteChart 的副本)
      // If cps.length >= 2 and cps.length < totalCpSlots, make sure final CP wasn't already placed above;
      // actually when cps.length >= 2, we set totalCpSlots = cps.length when exporting populated routes?
      // Below we size totalCpSlots cleanly: if cps.length >= 2, totalCpSlots = cps.length so the final CP IS lastRow!
      for (const blockedCol of [7, 11, 12, 14, 16, 18]) {
        ws.getCell(r, blockedCol).fill = FILL_BLOCKED_PURPLE;
      }

      const prevEnd = r - 1;
      ws.getCell(r, 8).fill = FILL_HEADER_BLUE;
      ws.getCell(r, 8).font = boldFont;
      ws.getCell(r, 8).value = { formula: `SUM(H${startRow}:H${prevEnd})`, result: summary.totalAscentM };

      ws.getCell(r, 9).fill = FILL_HEADER_BLUE;
      ws.getCell(r, 9).font = boldFont;
      ws.getCell(r, 9).value = { formula: `SUM(I${startRow}:I${prevEnd})`, result: summary.totalDescentM };

      ws.getCell(r, 10).fill = FILL_HEADER_BLUE;
      ws.getCell(r, 10).font = boldFont;
      ws.getCell(r, 10).numFmt = '0.00';
      ws.getCell(r, 10).value = {
        formula: `SUM(J${startRow}:J${prevEnd})`,
        result: summary.totalDistanceKm,
      };

      ws.getCell(r, 13).fill = FILL_HEADER_BLUE;
      ws.getCell(r, 13).font = boldFont;
      ws.getCell(r, 13).value = {
        formula: `SUM(M${startRow}:M${prevEnd})`,
        result: summary.totalMovingMins,
      };

      ws.getCell(r, 15).fill = FILL_HEADER_BLUE;
      ws.getCell(r, 15).font = boldFont;
      ws.getCell(r, 15).value = {
        formula: `SUM(O${startRow}:O${prevEnd})`,
        result: summary.totalRestMins,
      };

      ws.getCell(r, 17).fill = FILL_ACTUAL_PURPLE;
      ws.getCell(r, 17).font = boldFont;
      ws.getCell(r, 17).value = { formula: `SUM(Q${startRow}:Q${prevEnd})`, result: 0 };

      ws.getCell(r, 19).fill = FILL_ACTUAL_PURPLE;
      ws.getCell(r, 19).font = boldFont;
      ws.getCell(r, 19).value = { formula: `SUM(S${startRow}:S${prevEnd})`, result: 0 };
    }

    for (let c = 2; c <= 20; c++) {
      const cell = ws.getCell(r, c);
      if (!cell.font) cell.font = baseFont;
      cell.alignment = {
        vertical: 'middle',
        horizontal: c === 5 || c === 20 ? 'left' : 'center',
        wrapText: true,
      };
      cell.border = c >= 16 ? BORDER_THIN_PURPLE : BORDER_THIN_BLUE;
    }
  }

  // === Footer Indicators & HKO Astronomical / Tide Block ===
  ws.getRow(footerHdrRow).height = 26;
  ws.getRow(footerValRow).height = 22;

  ws.getCell(footerHdrRow, 7).value = '行程\n指標';
  ws.getCell(footerHdrRow, 8).value = '上升\n(m/hr)';
  ws.getCell(footerHdrRow, 9).value = '總下降\n(m/hr)';
  ws.getCell(footerHdrRow, 10).value = '總距離\n(km/hr)';

  ws.getCell(footerValRow, 8).value = summary.ascentRateMPerHr;
  ws.getCell(footerValRow, 9).value = summary.descentRateMPerHr;
  ws.getCell(footerValRow, 10).value = project.pace.baseSpeedKmh;

  for (const c of [7, 8, 9, 10]) {
    const hc = ws.getCell(footerHdrRow, c);
    hc.fill = FILL_FOOTER_ORANGE;
    hc.font = boldFont;
    hc.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    hc.border = BORDER_THIN_ORANGE;

    if (c >= 8) {
      const vc = ws.getCell(footerValRow, c);
      vc.font = baseFont;
      vc.alignment = { vertical: 'middle', horizontal: 'center' };
      vc.border = BORDER_THIN_ORANGE;
    }
  }

  ws.mergeCells(`P${footerHdrRow}:S${footerHdrRow}`);
  ws.mergeCells(`P${footerValRow}:S${footerValRow}`);
  ws.getCell(footerHdrRow, 12).value = '日出\n(hh:mm)';
  ws.getCell(footerHdrRow, 13).value = '日落\n(hh:mm)';
  ws.getCell(footerHdrRow, 14).value = '月出\n(hh:mm)';
  ws.getCell(footerHdrRow, 15).value = '月落\n(hh:mm)';
  ws.getCell(footerHdrRow, 16).value = '潮水時間 / 潮水高度\n(hh:mm) / (m)';

  const effSunrise = day.hkoManualOverrides.sunrise ?? day.hko.sunrise;
  const effSunset = day.hkoManualOverrides.sunset ?? day.hko.sunset;
  const effMoonrise = day.hkoManualOverrides.moonrise ?? day.hko.moonrise;
  const effMoonset = day.hkoManualOverrides.moonset ?? day.hko.moonset;
  const effTide = day.hkoManualOverrides.tideSummary ?? day.hko.tideSummary;

  ws.getCell(footerValRow, 12).value = effSunrise;
  ws.getCell(footerValRow, 13).value = effSunset;
  ws.getCell(footerValRow, 14).value = effMoonrise;
  ws.getCell(footerValRow, 15).value = effMoonset;
  ws.getCell(footerValRow, 16).value = effTide;

  for (let c = 12; c <= 19; c++) {
    const hc = ws.getCell(footerHdrRow, c);
    hc.fill = FILL_FOOTER_ORANGE;
    hc.font = boldFont;
    hc.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    hc.border = BORDER_THIN_ORANGE;

    const vc = ws.getCell(footerValRow, c);
    vc.font = baseFont;
    vc.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    vc.border = BORDER_THIN_ORANGE;
  }

  // === MGRS Zones Reference List ===
  const zoneEntries = ['Zones', '50QJK', '50QKK', '49QGE', '49QHE'];
  zoneEntries.forEach((z, idx) => {
    const cell = ws.getCell(zonesStartRow + idx, 3);
    cell.value = z;
    cell.font = idx === 0 ? boldFont : baseFont;
    cell.fill = FILL_ZONES_GRAY;
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
  });
}

export async function buildRouteChartWorkbookBuffer(
  project: PlannerProject,
  summariesByDay: Record<string, ComputedDaySummary>
): Promise<ArrayBuffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'HK Scout Hike Planner';
  wb.created = new Date();

  project.days.forEach((day, idx) => {
    const safeTitle = (day.label || `Day ${idx + 1}`).replace(/[\\/*?:[\]]/g, ' ').slice(0, 28);
    // Ensure final CP lands cleanly on the summary row when >= 2 CPs exist
    const adjustedDay: DayPlan =
      day.checkpoints.length >= 2 && day.checkpoints.length < 12
        ? {
            ...day,
            // Pad empty slots only when <2 CPs; when >=2 CPs, use exact CP count so final CP is on the summary row!
          }
        : day;

    const ws = wb.addWorksheet(safeTitle);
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
    populateDayWorksheetExactCount(ws, adjustedDay, sum, project);
  });

  return await wb.xlsx.writeBuffer();
}

/**
 * Wrapper ensuring that when a Day has >= 2 Checkpoints, the table has exact `cps.length` rows
 * so the final destination Checkpoint sits directly on the Totals/Summary row (no trailing blank rows
 * between the last CP and Totals!). When < 2 CPs exist, renders the blank 12-row template.
 */
function populateDayWorksheetExactCount(
  ws: ExcelJS.Worksheet,
  day: DayPlan,
  summary: ComputedDaySummary,
  project: PlannerProject
): void {
  if (day.checkpoints.length >= 2 && day.checkpoints.length < 12) {
    // Temporarily clone & call with exact slot count
    populateDayWorksheetWithSlots(ws, day, summary, project, day.checkpoints.length);
  } else {
    populateDayWorksheet(ws, day, summary, project);
  }
}

function populateDayWorksheetWithSlots(
  ws: ExcelJS.Worksheet,
  day: DayPlan,
  summary: ComputedDaySummary,
  project: PlannerProject,
  exactSlots: number
): void {
  // Reuse the exact same layout with exactSlots rows (SP .. N-1)
  ws.pageSetup = {
    paperSize: 9,
    orientation: 'landscape',
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    margins: { left: 0.3, right: 0.3, top: 0.35, bottom: 0.35, header: 0.2, footer: 0.2 },
  };

  ws.columns = [
    { width: 2.5 },
    { width: 5.5 },
    { width: 8.5 },
    { width: 10.5 },
    { width: 18 },
    { width: 7.5 },
    { width: 9 },
    { width: 7.5 },
    { width: 7.5 },
    { width: 8 },
    { width: 8 },
    { width: 8.5 },
    { width: 7.5 },
    { width: 8.5 },
    { width: 7.5 },
    { width: 8.5 },
    { width: 7.5 },
    { width: 8.5 },
    { width: 7.5 },
    { width: 18 },
  ];

  const baseFont: Partial<ExcelJS.Font> = { name: 'Microsoft JhengHei', size: 9 };
  const boldFont: Partial<ExcelJS.Font> = { name: 'Microsoft JhengHei', size: 9, bold: true };

  ws.mergeCells('B2:B5');
  ws.getCell('B2').value = '行\n程\n表';
  ws.getCell('B2').font = { name: 'Microsoft JhengHei', size: 13, bold: true };
  ws.getCell('B2').alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
  ws.getCell('B2').fill = FILL_HEADER_BLUE;

  const setMeta = (
    lblRange: string,
    lblCell: string,
    lblText: string,
    valRange: string | null,
    valCell: string,
    valText: string
  ) => {
    ws.mergeCells(lblRange);
    const lc = ws.getCell(lblCell);
    lc.value = lblText;
    lc.font = boldFont;
    lc.fill = FILL_HEADER_BLUE;
    lc.alignment = { vertical: 'middle', horizontal: 'center' };
    if (valRange) ws.mergeCells(valRange);
    const vc = ws.getCell(valCell);
    vc.value = valText;
    vc.font = baseFont;
    vc.alignment = { vertical: 'middle', horizontal: 'center' };
  };

  setMeta('C2:D2', 'C2', '活動名稱', 'E2:I2', 'E2', day.header.activityName);
  setMeta('J2:K2', 'J2', '分組', 'L2:M2', 'L2', day.header.groupName);
  setMeta('N2:O2', 'N2', '領隊(聯絡)', 'P2:T2', 'P2', day.header.leaderContact);
  setMeta('C3:D3', 'C3', '日期', 'E3:I3', 'E3', day.header.date);
  setMeta('J3:K3', 'J3', '集合時間/地點', 'L3:M3', 'L3', day.header.assemblyTimePlace);
  setMeta('N3:O3', 'N3', '午饍時間/地點', 'P3:Q3', 'P3', day.header.lunchTimePlace);
  setMeta('R3:S3', 'R3', '解散時間/地點', null, 'T3', day.header.dismissTimePlace);
  setMeta('C4:D4', 'C4', '地區', 'E4:I4', 'E4', day.header.district);
  setMeta('J4:K4', 'J4', '使用地圖', 'L4:M4', 'L4', day.header.mapUsed || 'HM20C');
  setMeta('N4:O4', 'N4', '地圖年份', 'P4:Q4', 'P4', day.header.mapYear);
  setMeta('R4:S4', 'R4', '地圖版次', null, 'T4', day.header.mapEdition);
  setMeta('C5:D5', 'C5', '隊員(聯絡)', 'E5:T5', 'E5', day.header.membersContact);

  for (let r = 2; r <= 5; r++) {
    ws.getRow(r).height = 20;
    for (let c = 2; c <= 20; c++) ws.getCell(r, c).border = BORDER_THIN_BLUE;
  }

  ws.mergeCells('B7:F7');
  ws.getCell('B7').value = '控制點';
  ws.mergeCells('G7:K7');
  ws.getCell('G7').value = '往下一控制點';
  ws.mergeCells('L7:O7');
  ws.getCell('L7').value = '預算時間';
  ws.mergeCells('P7:S7');
  ws.getCell('P7').value = '實際時間';
  ws.mergeCells('T7:T8');
  ws.getCell('T7').value = '領航/備註';
  ws.mergeCells('C8:D8');

  const row8Headers: Array<[number, string]> = [
    [2, 'CP'],
    [3, '坐標'],
    [5, '描述'],
    [6, '高度\n(m)'],
    [7, '前視方位\n(°)'],
    [8, '上升\n(m)'],
    [9, '下降\n(m)'],
    [10, '距離\n(km)'],
    [11, '累積\n(km)'],
    [12, '出發\n(hh:mm)'],
    [13, '需時\n(mins)'],
    [14, '到達\n(hh:mm)'],
    [15, '休息\n(mins)'],
    [16, '出發\n(hh:mm)'],
    [17, '需時\n(mins)'],
    [18, '到達\n(hh:mm)'],
    [19, '休息\n(mins)'],
  ];
  for (const [colIdx, text] of row8Headers) ws.getCell(8, colIdx).value = text;

  ws.getRow(7).height = 19;
  ws.getRow(8).height = 28;
  for (const r of [7, 8]) {
    for (let c = 2; c <= 20; c++) {
      const cell = ws.getCell(r, c);
      cell.font = boldFont;
      cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
      cell.fill = c >= 16 ? FILL_ACTUAL_PURPLE : FILL_HEADER_BLUE;
      cell.border = c >= 16 ? BORDER_THIN_PURPLE : BORDER_THIN_BLUE;
    }
  }

  const startRow = 9;
  const lastRow = startRow + exactSlots - 1;
  const footerHdrRow = lastRow + 2;
  const footerValRow = lastRow + 3;
  const zonesStartRow = footerValRow + 2;

  for (let slot = 0; slot < exactSlots; slot++) {
    const r = startRow + slot;
    ws.getRow(r).height = 21;
    const isFinal = slot === exactSlots - 1;
    const cp = day.checkpoints[slot];
    const leg = summary.legs[slot];

    ws.getCell(r, 2).value = getCpLabel(slot);
    ws.getCell(r, 2).fill = FILL_HEADER_BLUE;
    ws.getCell(r, 2).font = boldFont;

    if (cp) {
      ws.getCell(r, 3).value = cp.mgrsZone;
      ws.getCell(r, 4).value = cp.mgrs8Digit;
      ws.getCell(r, 5).value = cp.description || '';
      ws.getCell(r, 6).value = cp.elevationM;
      ws.getCell(r, 20).value = cp.remarks || '';
    }

    ws.getCell(r, 3).dataValidation = {
      type: 'list',
      allowBlank: true,
      formulae: [`$C$${zonesStartRow + 1}:$C$${zonesStartRow + 4}`],
      showInputMessage: true,
      prompt: 'Please enter MGRS Zone',
    };

    if (!isFinal) {
      if (leg) {
        ws.getCell(r, 7).value = leg.forwardBearingDeg;
        ws.getCell(r, 8).value = leg.ascentM;
        ws.getCell(r, 9).value = leg.descentM;
        ws.getCell(r, 10).value = leg.distanceKm;
        ws.getCell(r, 10).numFmt = '0.00';
      }
      ws.getCell(r, 11).fill = FILL_HEADER_BLUE;
      ws.getCell(r, 11).numFmt = '0.00';
      ws.getCell(r, 11).value = {
        formula: r === startRow ? `IF(ISBLANK(J${r}),"",J${r})` : `IF(ISBLANK(J${r}),"",N(K${r - 1})+J${r})`,
        result: leg ? leg.cumulativeKm : '',
      };

      ws.getCell(r, 12).numFmt = 'hh:mm';
      if (r === startRow) {
        ws.getCell(r, 12).value = parseHhMmToMins(day.startDepartureTime || '08:30') / 1440;
      } else {
        ws.getCell(r, 12).fill = FILL_HEADER_BLUE;
        ws.getCell(r, 12).value = {
          formula: `IF(OR(N${r - 1}="",ISBLANK(J${r})),"",MOD(N${r - 1}+N(O${r - 1})/1440,1))`,
          result: leg ? parseHhMmToMins(leg.departureTime) / 1440 : '',
        };
      }

      ws.getCell(r, 13).fill = FILL_HEADER_BLUE;
      ws.getCell(r, 13).value = {
        formula: `IF(ISBLANK(J${r}),"",ROUND((J${r}/$J$${footerValRow})*60+IF($H$${footerValRow}>0,(N(H${r})/$H$${footerValRow})*60,0)+IF($I$${footerValRow}>0,(N(I${r})/$I$${footerValRow})*60,0),0))`,
        result: leg ? leg.movingTimeMins : '',
      };

      ws.getCell(r, 14).fill = FILL_HEADER_BLUE;
      ws.getCell(r, 14).numFmt = 'hh:mm';
      ws.getCell(r, 14).value = {
        formula: `IF(OR(L${r}="",M${r}=""),"",MOD(L${r}+M${r}/1440,1))`,
        result: leg ? parseHhMmToMins(leg.arrivalTime) / 1440 : '',
      };

      ws.getCell(r, 15).value = cp?.restMins || 0;
      ws.getCell(r, 16).numFmt = 'hh:mm';
      ws.getCell(r, 18).numFmt = 'hh:mm';
      ws.getCell(r, 17).fill = FILL_ACTUAL_PURPLE;
      ws.getCell(r, 17).value = {
        formula: `IF(AND(NOT(ISBLANK(P${r})),NOT(ISBLANK(R${r}))),(R${r}-P${r})*24*60,"")`,
        result: '',
      };
      ws.getCell(r, 19).fill = FILL_ACTUAL_PURPLE;
      ws.getCell(r, 19).value = {
        formula: `IF(AND(NOT(ISBLANK(P${r + 1})),NOT(ISBLANK(R${r}))),(P${r + 1}-R${r})*24*60,"")`,
        result: '',
      };
    } else {
      for (const blockedCol of [7, 11, 12, 14, 16, 18]) {
        ws.getCell(r, blockedCol).fill = FILL_BLOCKED_PURPLE;
      }
      const prevEnd = r - 1;
      ws.getCell(r, 8).fill = FILL_HEADER_BLUE;
      ws.getCell(r, 8).font = boldFont;
      ws.getCell(r, 8).value = { formula: `SUM(H${startRow}:H${prevEnd})`, result: summary.totalAscentM };

      ws.getCell(r, 9).fill = FILL_HEADER_BLUE;
      ws.getCell(r, 9).font = boldFont;
      ws.getCell(r, 9).value = { formula: `SUM(I${startRow}:I${prevEnd})`, result: summary.totalDescentM };

      ws.getCell(r, 10).fill = FILL_HEADER_BLUE;
      ws.getCell(r, 10).font = boldFont;
      ws.getCell(r, 10).numFmt = '0.00';
      ws.getCell(r, 10).value = {
        formula: `SUM(J${startRow}:J${prevEnd})`,
        result: summary.totalDistanceKm,
      };

      ws.getCell(r, 13).fill = FILL_HEADER_BLUE;
      ws.getCell(r, 13).font = boldFont;
      ws.getCell(r, 13).value = {
        formula: `SUM(M${startRow}:M${prevEnd})`,
        result: summary.totalMovingMins,
      };

      ws.getCell(r, 15).fill = FILL_HEADER_BLUE;
      ws.getCell(r, 15).font = boldFont;
      ws.getCell(r, 15).value = {
        formula: `SUM(O${startRow}:O${prevEnd})`,
        result: summary.totalRestMins,
      };

      ws.getCell(r, 17).fill = FILL_ACTUAL_PURPLE;
      ws.getCell(r, 17).font = boldFont;
      ws.getCell(r, 17).value = { formula: `SUM(Q${startRow}:Q${prevEnd})`, result: 0 };

      ws.getCell(r, 19).fill = FILL_ACTUAL_PURPLE;
      ws.getCell(r, 19).font = boldFont;
      ws.getCell(r, 19).value = { formula: `SUM(S${startRow}:S${prevEnd})`, result: 0 };
    }

    for (let c = 2; c <= 20; c++) {
      const cell = ws.getCell(r, c);
      if (!cell.font) cell.font = baseFont;
      cell.alignment = {
        vertical: 'middle',
        horizontal: c === 5 || c === 20 ? 'left' : 'center',
        wrapText: true,
      };
      cell.border = c >= 16 ? BORDER_THIN_PURPLE : BORDER_THIN_BLUE;
    }
  }

  ws.getRow(footerHdrRow).height = 26;
  ws.getRow(footerValRow).height = 22;
  ws.getCell(footerHdrRow, 7).value = '行程\n指標';
  ws.getCell(footerHdrRow, 8).value = '上升\n(m/hr)';
  ws.getCell(footerHdrRow, 9).value = '總下降\n(m/hr)';
  ws.getCell(footerHdrRow, 10).value = '總距離\n(km/hr)';
  ws.getCell(footerValRow, 8).value = summary.ascentRateMPerHr;
  ws.getCell(footerValRow, 9).value = summary.descentRateMPerHr;
  ws.getCell(footerValRow, 10).value = project.pace.baseSpeedKmh;

  for (const c of [7, 8, 9, 10]) {
    const hc = ws.getCell(footerHdrRow, c);
    hc.fill = FILL_FOOTER_ORANGE;
    hc.font = boldFont;
    hc.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    hc.border = BORDER_THIN_ORANGE;
    if (c >= 8) {
      const vc = ws.getCell(footerValRow, c);
      vc.font = baseFont;
      vc.alignment = { vertical: 'middle', horizontal: 'center' };
      vc.border = BORDER_THIN_ORANGE;
    }
  }

  ws.mergeCells(`P${footerHdrRow}:S${footerHdrRow}`);
  ws.mergeCells(`P${footerValRow}:S${footerValRow}`);
  ws.getCell(footerHdrRow, 12).value = '日出\n(hh:mm)';
  ws.getCell(footerHdrRow, 13).value = '日落\n(hh:mm)';
  ws.getCell(footerHdrRow, 14).value = '月出\n(hh:mm)';
  ws.getCell(footerHdrRow, 15).value = '月落\n(hh:mm)';
  ws.getCell(footerHdrRow, 16).value = '潮水時間 / 潮水高度\n(hh:mm) / (m)';

  ws.getCell(footerValRow, 12).value = day.hkoManualOverrides.sunrise ?? day.hko.sunrise;
  ws.getCell(footerValRow, 13).value = day.hkoManualOverrides.sunset ?? day.hko.sunset;
  ws.getCell(footerValRow, 14).value = day.hkoManualOverrides.moonrise ?? day.hko.moonrise;
  ws.getCell(footerValRow, 15).value = day.hkoManualOverrides.moonset ?? day.hko.moonset;
  ws.getCell(footerValRow, 16).value = day.hkoManualOverrides.tideSummary ?? day.hko.tideSummary;

  for (let c = 12; c <= 19; c++) {
    const hc = ws.getCell(footerHdrRow, c);
    hc.fill = FILL_FOOTER_ORANGE;
    hc.font = boldFont;
    hc.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    hc.border = BORDER_THIN_ORANGE;
    const vc = ws.getCell(footerValRow, c);
    vc.font = baseFont;
    vc.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    vc.border = BORDER_THIN_ORANGE;
  }

  ['Zones', '50QJK', '50QKK', '49QGE', '49QHE'].forEach((z, idx) => {
    const cell = ws.getCell(zonesStartRow + idx, 3);
    cell.value = z;
    cell.font = idx === 0 ? boldFont : baseFont;
    cell.fill = FILL_ZONES_GRAY;
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
  });
}

export async function downloadRouteChartXlsx(
  project: PlannerProject,
  summariesByDay: Record<string, ComputedDaySummary>
): Promise<void> {
  const buffer = await buildRouteChartWorkbookBuffer(project, summariesByDay);
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const firstDay = project.days[0];
  const baseName =
    firstDay?.header.activityName?.trim() || `RouteChart_${firstDay?.header.date || 'Hike'}`;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${baseName}.xlsx`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        oauth2?: {
          initTokenClient: (cfg: {
            client_id: string;
            scope: string;
            callback: (resp: { access_token?: string; error?: string }) => void;
          }) => { requestAccessToken: () => void };
        };
      };
    };
  }
}

function ensureGoogleGisScript(): Promise<void> {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const existing = document.querySelector('script[data-gis-client]');
    if (existing) {
      existing.addEventListener('load', () => resolve());
      existing.addEventListener('error', () => reject(new Error('Failed to load Google Sign-In')));
      return;
    }
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.defer = true;
    s.setAttribute('data-gis-client', '1');
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('Failed to load Google Sign-In'));
    document.head.appendChild(s);
  });
}

/**
 * One-click export directly to a native multi-tab Google Sheet in the user's Google Drive
 * using Google Identity Services OAuth 2.0 (`drive.file` scope) + Drive v3 conversion upload.
 */
export async function exportToGoogleSheetsInDrive(
  project: PlannerProject,
  summariesByDay: Record<string, ComputedDaySummary>,
  clientId: string
): Promise<{ webViewLink: string; id: string }> {
  await ensureGoogleGisScript();
  const oauth2 = window.google?.accounts?.oauth2;
  if (!oauth2) {
    throw new Error('Google Identity Services unavailable');
  }

  const accessToken = await new Promise<string>((resolve, reject) => {
    const client = oauth2.initTokenClient({
      client_id: clientId,
      scope: 'https://www.googleapis.com/auth/drive.file',
      callback: (resp) => {
        if (resp.error || !resp.access_token) {
          reject(new Error(resp.error || 'OAuth authorization cancelled'));
        } else {
          resolve(resp.access_token);
        }
      },
    });
    client.requestAccessToken();
  });

  const xlsxBuffer = await buildRouteChartWorkbookBuffer(project, summariesByDay);
  const firstDay = project.days[0];
  const sheetTitle =
    firstDay?.header.activityName?.trim() || `行程表 RouteChart (${firstDay?.header.date || ''})`;

  const boundary = '-------hkscoutroutechart314159';
  const metadata = JSON.stringify({
    name: sheetTitle,
    mimeType: 'application/vnd.google-apps.spreadsheet',
  });

  const metaPart =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${metadata}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet\r\n\r\n`;
  const endPart = `\r\n--${boundary}--`;

  const enc = new TextEncoder();
  const bodyBlob = new Blob([enc.encode(metaPart), xlsxBuffer, enc.encode(endPart)], {
    type: `multipart/related; boundary=${boundary}`,
  });

  const uploadRes = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
      body: bodyBlob,
    }
  );

  if (!uploadRes.ok) {
    const errTxt = await uploadRes.text();
    throw new Error(`Google Drive upload failed (${uploadRes.status}): ${errTxt}`);
  }

  const created = (await uploadRes.json()) as { id: string; webViewLink?: string };
  return {
    id: created.id,
    webViewLink: created.webViewLink || `https://docs.google.com/spreadsheets/d/${created.id}/edit`,
  };
}
