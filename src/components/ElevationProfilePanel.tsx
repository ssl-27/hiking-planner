import React from 'react';
import { Printer } from 'lucide-react';
import {
  A4_LANDSCAPE_H_MM,
  A4_LANDSCAPE_W_MM,
  build1To20000ProfilePages,
  MM_PER_KM_AT_1_20000,
  PLOT_HEIGHT_MM,
  PLOT_LEFT_MM,
  PLOT_TOP_MM,
  PLOT_WIDTH_MM,
} from '../lib/elevationProfileLayout';
import type { ComputedDaySummary } from '../lib/routeCalculator';
import type { DayPlan } from '../types/planner';

interface ElevationProfilePanelProps {
  day: DayPlan;
  summary: ComputedDaySummary;
  verticalExaggeration: number;
  highlightedCpId: string | null;
  onChangeVe: (ve: number) => void;
  onSelectCpId: (cpId: string) => void;
  onExportProfilePdf: () => void;
}

export const ElevationProfilePanel: React.FC<ElevationProfilePanelProps> = ({
  day,
  summary,
  verticalExaggeration,
  highlightedCpId,
  onChangeVe,
  onSelectCpId,
  onExportProfilePdf,
}) => {
  const pages = build1To20000ProfilePages(day, summary, verticalExaggeration);
  const boxRight = PLOT_LEFT_MM + PLOT_WIDTH_MM;
  const boxBottom = PLOT_TOP_MM + PLOT_HEIGHT_MM;

  return (
    <div id="elevation-profile-panel">
      <div className="profile-toolbar">
        <div className="ve-selector-group">
          <span>水平比例固定 1:20,000 (1 km = 5 cm) · 垂直誇大率 (VE)：</span>
          {[4, 5, 10].map((preset) => (
            <button
              key={preset}
              id={`ve-preset-${preset}-btn`}
              type="button"
              className={`ve-btn ${verticalExaggeration === preset ? 'active' : ''}`}
              onClick={() => onChangeVe(preset)}
            >
              {preset}x (1:{Math.round(20000 / preset).toLocaleString()})
            </button>
          ))}
          <input
            id="ve-custom-input"
            type="number"
            min={1}
            max={20}
            step={1}
            value={verticalExaggeration}
            onChange={(e) => onChangeVe(Math.max(1, Math.min(20, Number(e.target.value) || 5)))}
            style={{
              width: '52px',
              height: '28px',
              padding: '0 6px',
              borderRadius: '4px',
              border: '1px solid var(--border-strong)',
              fontFamily: 'var(--font-mono)',
            }}
            aria-label="自訂垂直誇大倍數"
          />
        </div>

        <button
          id="export-profile-a4-pdf-btn"
          type="button"
          className="btn-primary"
          style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}
          onClick={onExportProfilePdf}
        >
          <Printer size={14} />
          下載 1:20,000 縱切面圖 (A4 PDF)
        </button>
      </div>

      {day.checkpoints.length < 2 ? (
        <div className="empty-route-hint">
          請先在地圖上設定至少兩個控制點（<strong>SP</strong> 及 <strong>CP 1</strong>），即可自動繪製{' '}
          <strong>1:20,000 傳統童軍方格紙縱切面圖</strong> 並標示所有控制點位置。
        </div>
      ) : (
        <div className="a4-sheet-preview-stage">
          {pages.map((page) => {
            const areaPath =
              page.curvePoints.length >= 2
                ? `M ${page.curvePoints[0].xMm} ${boxBottom} ` +
                  page.curvePoints.map((p) => `L ${p.xMm} ${p.yMm}`).join(' ') +
                  ` L ${page.curvePoints[page.curvePoints.length - 1].xMm} ${boxBottom} Z`
                : '';

            const strokePath =
              page.curvePoints.length >= 2
                ? page.curvePoints
                    .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.xMm} ${p.yMm}`)
                    .join(' ')
                : '';

            const patternId = `mm-grid-${day.id}-${page.pageIndex}`;

            return (
              <div key={page.pageIndex} className="a4-paper-card">
                <svg
                  className="a4-svg-responsive"
                  viewBox={`0 0 ${A4_LANDSCAPE_W_MM} ${A4_LANDSCAPE_H_MM}`}
                  role="img"
                  aria-label={`${day.label} 1:20,000 A4 方格紙縱切面圖 第 ${page.pageIndex + 1} 頁`}
                >
                  <defs>
                    {/* Millimeter Graph-Paper Pattern aligned to (PLOT_LEFT_MM, boxBottom) */}
                    <pattern
                      id={`${patternId}-1mm`}
                      x={PLOT_LEFT_MM}
                      y={boxBottom}
                      width="1"
                      height="1"
                      patternUnits="userSpaceOnUse"
                    >
                      <path
                        d="M 1 0 L 0 0 0 1"
                        fill="none"
                        stroke="#e1ede2"
                        strokeWidth="0.11"
                      />
                    </pattern>
                    <pattern
                      id={`${patternId}-5mm`}
                      x={PLOT_LEFT_MM}
                      y={boxBottom}
                      width="5"
                      height="5"
                      patternUnits="userSpaceOnUse"
                    >
                      <rect width="5" height="5" fill={`url(#${patternId}-1mm)`} />
                      <path
                        d="M 5 0 L 0 0 0 5"
                        fill="none"
                        stroke="#b9d1bc"
                        strokeWidth="0.18"
                      />
                    </pattern>
                    <pattern
                      id={`${patternId}-10mm`}
                      x={PLOT_LEFT_MM}
                      y={boxBottom}
                      width="10"
                      height="10"
                      patternUnits="userSpaceOnUse"
                    >
                      <rect width="10" height="10" fill={`url(#${patternId}-5mm)`} />
                      <path
                        d="M 10 0 L 0 0 0 10"
                        fill="none"
                        stroke="#8ab08f"
                        strokeWidth="0.26"
                      />
                    </pattern>
                    <pattern
                      id={`${patternId}-50mm`}
                      x={PLOT_LEFT_MM}
                      y={boxBottom}
                      width="50"
                      height="50"
                      patternUnits="userSpaceOnUse"
                    >
                      <rect width="50" height="50" fill={`url(#${patternId}-10mm)`} />
                      <path
                        d="M 50 0 L 0 0 0 50"
                        fill="none"
                        stroke="#588460"
                        strokeWidth="0.4"
                      />
                    </pattern>
                  </defs>

                  <rect width={A4_LANDSCAPE_W_MM} height={A4_LANDSCAPE_H_MM} fill="#ffffff" />

                  {/* Title & Scale Metadata */}
                  <text
                    x={PLOT_LEFT_MM}
                    y={13}
                    fontSize="4.6"
                    fontWeight="700"
                    fill="#182b20"
                  >
                    {day.header.activityName ? `${day.header.activityName} — ` : ''}路線縱切面圖 ({day.label})
                  </text>
                  <text
                    x={PLOT_LEFT_MM}
                    y={20}
                    fontSize="2.85"
                    fontWeight="500"
                    fill="#364d3e"
                  >
                    日期：{day.header.date || '未填寫'} | 水平比例：1:20,000 (1 km = 5 cm) | 垂直比例：1:
                    {page.verticalScaleDenom.toLocaleString()} | 垂直誇大率 (VE)：{verticalExaggeration} 倍
                    {page.totalPages > 1 ? ` | A4 分段：第 ${page.pageIndex + 1} / ${page.totalPages} 頁` : ''}
                  </text>

                  {/* 5 cm = 1 km Calibration Ruler */}
                  <g transform={`translate(${boxRight - 50}, 13)`}>
                    <line x1="0" y1="3" x2="50" y2="3" stroke="#182b20" strokeWidth="0.42" />
                    {[0, 10, 20, 30, 40, 50].map((mm) => (
                      <line
                        key={mm}
                        x1={mm}
                        y1="0.5"
                        x2={mm}
                        y2="3"
                        stroke="#182b20"
                        strokeWidth="0.4"
                      />
                    ))}
                    <text x="25" y="7" fontSize="2.25" fontWeight="600" textAnchor="middle" fill="#182b20">
                      列印比例尺檢核：5.0 cm = 1.0 km (A4 100% 實際大小)
                    </text>
                  </g>

                  {/* Millimeter 方格紙 Plot Area */}
                  <rect
                    x={PLOT_LEFT_MM}
                    y={PLOT_TOP_MM}
                    width={PLOT_WIDTH_MM}
                    height={PLOT_HEIGHT_MM}
                    fill={`url(#${patternId}-50mm)`}
                    stroke="#1f3627"
                    strokeWidth="0.5"
                  />

                  {/* Y-Axis Elevation Ticks & Labels (every 20m contour) */}
                  {Array.from(
                    { length: Math.floor((page.topElevM - page.baseElevM) / 20) + 1 },
                    (_, k) => page.baseElevM + k * 20
                  ).map((elev) => {
                    const y = boxBottom - (elev - page.baseElevM) * page.mmPerMeterElev;
                    if (y < PLOT_TOP_MM - 0.1) return null;
                    const is100 = elev % 100 === 0;
                    return (
                      <g key={elev}>
                        <line
                          x1={PLOT_LEFT_MM - (is100 ? 2.2 : 1.2)}
                          y1={y}
                          x2={PLOT_LEFT_MM}
                          y2={y}
                          stroke="#1f3627"
                          strokeWidth={is100 ? 0.4 : 0.22}
                        />
                        {(is100 || page.topElevM - page.baseElevM <= 260) && (
                          <text
                            x={PLOT_LEFT_MM - 2.8}
                            y={y + 0.9}
                            fontSize={is100 ? '2.6' : '2.05'}
                            fontWeight={is100 ? '700' : '400'}
                            fontFamily="JetBrains Mono, monospace"
                            textAnchor="end"
                            fill={is100 ? '#182b20' : '#4a6252'}
                          >
                            {elev}m
                          </text>
                        )}
                      </g>
                    );
                  })}

                  {/* X-Axis 0.5 km & 1.0 km Distance Labels */}
                  {Array.from({ length: 11 }, (_, k) => page.startKm + k * 0.5).map((dKm) => {
                    const x = PLOT_LEFT_MM + (dKm - page.startKm) * MM_PER_KM_AT_1_20000;
                    const isWhole = Math.abs(dKm - Math.round(dKm)) < 1e-4;
                    return (
                      <g key={dKm.toFixed(1)}>
                        <line
                          x1={x}
                          y1={boxBottom}
                          x2={x}
                          y2={boxBottom + (isWhole ? 2.2 : 1.2)}
                          stroke="#1f3627"
                          strokeWidth={isWhole ? 0.42 : 0.24}
                        />
                        <text
                          x={x}
                          y={boxBottom + 5.2}
                          fontSize={isWhole ? '2.55' : '2.1'}
                          fontWeight={isWhole ? '700' : '400'}
                          fontFamily="JetBrains Mono, monospace"
                          textAnchor="middle"
                          fill={isWhole ? '#182b20' : '#4a6252'}
                        >
                          {dKm.toFixed(1)} km
                        </text>
                      </g>
                    );
                  })}

                  {/* Multi-page Join Alignment Marks */}
                  {page.hasLeftJoin && (
                    <g>
                      <line
                        x1={PLOT_LEFT_MM}
                        y1={PLOT_TOP_MM - 3.5}
                        x2={PLOT_LEFT_MM}
                        y2={boxBottom + 7}
                        stroke="#b42318"
                        strokeWidth="0.45"
                        strokeDasharray="2 1.4"
                      />
                      <text x={PLOT_LEFT_MM + 1.2} y={PLOT_TOP_MM - 1.5} fontSize="2.3" fontWeight="700" fill="#b42318">
                        ◀ 接合上一頁 ({page.startKm.toFixed(1)} km)
                      </text>
                    </g>
                  )}
                  {page.hasRightJoin && (
                    <g>
                      <line
                        x1={boxRight}
                        y1={PLOT_TOP_MM - 3.5}
                        x2={boxRight}
                        y2={boxBottom + 7}
                        stroke="#b42318"
                        strokeWidth="0.45"
                        strokeDasharray="2 1.4"
                      />
                      <text
                        x={boxRight - 1.2}
                        y={PLOT_TOP_MM - 1.5}
                        fontSize="2.3"
                        fontWeight="700"
                        textAnchor="end"
                        fill="#b42318"
                      >
                        接合下一頁 ({page.endKm.toFixed(1)} km) ▶
                      </text>
                    </g>
                  )}

                  {/* Shaded Terrain Area & Profile Curve */}
                  {areaPath && <path d={areaPath} fill="rgba(42, 108, 69, 0.16)" />}
                  {strokePath && (
                    <path
                      d={strokePath}
                      fill="none"
                      stroke="#1b4d2e"
                      strokeWidth="0.72"
                      strokeLinejoin="round"
                    />
                  )}

                  {/* Prominent Checkpoint Locations Marked on the Profile Chart */}
                  {page.cpMarks.map((cp, idx) => {
                    const prevCp = page.cpMarks[idx - 1];
                    const closeToPrev = prevCp && Math.abs(cp.xMm - prevCp.xMm) < 16;
                    const badgeOffsetMm = closeToPrev && idx % 2 === 1 ? 14 : 7.2;
                    const labelY = Math.max(PLOT_TOP_MM + 5, cp.yMm - badgeOffsetMm);
                    const titleTxt = cp.label === 'SP' ? 'SP' : `CP ${cp.label}`;
                    const subTxt = `${cp.elevM}m · ${cp.distKm.toFixed(2)}km`;
                    const descTxt = cp.description ? cp.description.slice(0, 8) : '';
                    const boxW = Math.max(19, descTxt.length * 2.6 + 6);
                    const boxH = descTxt ? 10 : 7.2;
                    const bx = Math.min(
                      boxRight - boxW - 0.8,
                      Math.max(PLOT_LEFT_MM + 0.8, cp.xMm - boxW / 2)
                    );
                    const isHi = highlightedCpId === cp.cpId;

                    return (
                      <g
                        key={cp.cpId}
                        style={{ cursor: 'pointer' }}
                        onClick={() => onSelectCpId(cp.cpId)}
                      >
                        <line
                          x1={cp.xMm}
                          y1={cp.yMm}
                          x2={cp.xMm}
                          y2={boxBottom}
                          stroke="#b42318"
                          strokeWidth={isHi ? 0.65 : 0.38}
                          strokeDasharray="1.6 1.2"
                        />
                        <circle
                          cx={cp.xMm}
                          cy={cp.yMm}
                          r={isHi ? 2.1 : 1.5}
                          fill="#ffffff"
                          stroke="#b42318"
                          strokeWidth="0.68"
                        />
                        <line
                          x1={cp.xMm}
                          y1={cp.yMm - 1.6}
                          x2={cp.xMm}
                          y2={labelY + boxH / 2}
                          stroke="#b42318"
                          strokeWidth="0.3"
                        />
                        <rect
                          x={bx}
                          y={labelY - boxH / 2}
                          width={boxW}
                          height={boxH}
                          rx="0.8"
                          fill={isHi ? '#fff5f5' : 'rgba(255,255,255,0.95)'}
                          stroke="#b42318"
                          strokeWidth={isHi ? 0.55 : 0.32}
                        />
                        <text
                          x={bx + boxW / 2}
                          y={labelY - (descTxt ? 1.8 : 0.6)}
                          fontSize="2.45"
                          fontWeight="700"
                          textAnchor="middle"
                          fill="#b42318"
                        >
                          {titleTxt}
                        </text>
                        <text
                          x={bx + boxW / 2}
                          y={labelY + (descTxt ? 0.9 : 2.3)}
                          fontSize="2.0"
                          fontFamily="JetBrains Mono, monospace"
                          textAnchor="middle"
                          fill="#1f2d24"
                        >
                          {subTxt}
                        </text>
                        {descTxt && (
                          <text
                            x={bx + boxW / 2}
                            y={labelY + 3.6}
                            fontSize="2.0"
                            textAnchor="middle"
                            fill="#3c5243"
                          >
                            {descTxt}
                          </text>
                        )}
                      </g>
                    );
                  })}

                  {/* Bottom Summary Strip */}
                  <text x={PLOT_LEFT_MM} y={A4_LANDSCAPE_H_MM - 6} fontSize="2.35" fill="#364d3e">
                    總距離：{summary.totalDistanceKm.toFixed(2)} km | 總上升：+{summary.totalAscentM} m (
                    {summary.totalContoursUp} 條等高線) | 總下降：-{summary.totalDescentM} m (
                    {summary.totalContoursDown} 條等高線) | 預算步行需時：{summary.totalMovingMins} 分鐘
                  </text>
                  <text
                    x={boxRight}
                    y={A4_LANDSCAPE_H_MM - 6}
                    fontSize="2.05"
                    textAnchor="end"
                    fill="#5a685e"
                  >
                    © 香港特別行政區政府地政總署 iB20000 及 5米數碼地形模型 (DTM)
                  </text>
                </svg>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
