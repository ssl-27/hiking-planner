import React, { useState } from 'react';
import { ChevronDown, ChevronUp, LayoutList, MapPin, Table2, Trash2 } from 'lucide-react';
import { HKO_TIDE_STATIONS } from '../lib/hko';
import { HK_MGRS_ZONES, mgrsToLngLat } from '../lib/mgrs';
import { getCpLabel, getLegKey, type ComputedDaySummary } from '../lib/routeCalculator';
import type {
  Checkpoint,
  DayPlan,
  MgrsZoneSquare,
  PaceSettings,
  RouteHeaderMeta,
} from '../types/planner';

interface RouteChartPanelProps {
  day: DayPlan;
  summary: ComputedDaySummary;
  pace: PaceSettings;
  highlightedCpId: string | null;
  isMobileViewport: boolean;
  onUpdateHeader: (patch: Partial<RouteHeaderMeta>) => void;
  onUpdateStartDeparture: (hhmm: string) => void;
  onUpdateCheckpoint: (cpId: string, patch: Partial<Checkpoint>) => void;
  onMoveCheckpointToMgrs: (cpId: string, zone: MgrsZoneSquare, digits8: string) => void;
  onDeleteCheckpoint: (cpId: string) => void;
  onToggleLegMode: (legKey: string) => void;
  onFocusCheckpoint: (cp: Checkpoint) => void;
  onUpdateHkoOverride: (
    field: 'sunrise' | 'sunset' | 'moonrise' | 'moonset' | 'tideSummary',
    val: string
  ) => void;
  onChangeTideStation: (stationCode: string) => void;
}

export const RouteChartPanel: React.FC<RouteChartPanelProps> = ({
  day,
  summary,
  pace,
  highlightedCpId,
  isMobileViewport,
  onUpdateHeader,
  onUpdateStartDeparture,
  onUpdateCheckpoint,
  onMoveCheckpointToMgrs,
  onDeleteCheckpoint,
  onToggleLegMode,
  onFocusCheckpoint,
  onUpdateHkoOverride,
  onChangeTideStation,
}) => {
  const [focusedDescCpId, setFocusedDescCpId] = useState<string | null>(null);
  const [metaExpanded, setMetaExpanded] = useState<boolean>(() => !isMobileViewport);
  const [footerExpanded, setFooterExpanded] = useState<boolean>(true);
  const [viewStyle, setViewStyle] = useState<'table' | 'cards'>(() =>
    isMobileViewport ? 'cards' : 'table'
  );

  const cps = day.checkpoints;

  const effSunrise = day.hkoManualOverrides.sunrise ?? day.hko.sunrise;
  const effSunset = day.hkoManualOverrides.sunset ?? day.hko.sunset;
  const effMoonrise = day.hkoManualOverrides.moonrise ?? day.hko.moonrise;
  const effMoonset = day.hkoManualOverrides.moonset ?? day.hko.moonset;
  const effTide = day.hkoManualOverrides.tideSummary ?? day.hko.tideSummary;

  const applySuggestionChip = (cp: Checkpoint, chip: string) => {
    const current = (cp.description || '').trim();
    const next = current ? (current.includes(chip) ? current : `${current} ${chip}`) : chip;
    onUpdateCheckpoint(cp.id, { description: next });
  };

  return (
    <div className="rc-sheet-wrapper" id="route-chart-panel">
      {/* Compact Section Toggles Bar (Enlarge/Compact Metadata & Switch Mobile Cards vs Full Sheet) */}
      <div className="rc-compact-toolbar">
        <button
          id="toggle-rc-meta-btn"
          type="button"
          className="rc-collapse-toggle"
          onClick={() => setMetaExpanded((v) => !v)}
        >
          {metaExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          <span>
            頁首活動資料 {metaExpanded ? '（點擊收合省位）' : `（${day.header.date || '未填日期'} · 點擊展開填寫）`}
          </span>
        </button>

        <div className="rc-viewmode-pills" role="group" aria-label="行程表檢視模式">
          <button
            id="rc-view-cards-btn"
            type="button"
            className={`rc-mode-pill ${viewStyle === 'cards' ? 'active' : ''}`}
            onClick={() => setViewStyle('cards')}
            title="適合手機直向閱讀與快速編輯的卡片檢視"
          >
            <LayoutList size={13} />
            精簡卡片
          </button>
          <button
            id="rc-view-table-btn"
            type="button"
            className={`rc-mode-pill ${viewStyle === 'table' ? 'active' : ''}`}
            onClick={() => setViewStyle('table')}
            title="完整 19 欄傳統童軍行程表"
          >
            <Table2 size={13} />
            完整表格
          </button>
        </div>
      </div>

      {cps.length < 2 && (
        <div className="empty-route-hint">
          <strong>開始規劃路線 ({day.label})：</strong> 在地圖上點擊起點 (<strong>SP</strong>) 及各控制點 (
          <strong>1, 2…</strong>)，地圖即會畫出紅白山徑路線；<strong>拖曳路線上的「+」號</strong>{' '}
          或點擊路線即可隨時改道或切換直線越野。
        </div>
      )}

      {/* === Collapsible Metadata Header Block === */}
      {metaExpanded && (
        <div className="rc-meta-grid" aria-label="行程表頁首資料">
          <div className="rc-vertical-banner">行程表</div>

          <div className="rc-meta-cell lbl" style={{ gridColumn: 'span 2' }}>
            活動名稱
          </div>
          <div className="rc-meta-cell" style={{ gridColumn: 'span 5' }}>
            <input
              id="rc-activity-name"
              type="text"
              placeholder="童軍自行填寫"
              value={day.header.activityName}
              onChange={(e) => onUpdateHeader({ activityName: e.target.value })}
            />
          </div>
          <div className="rc-meta-cell lbl" style={{ gridColumn: 'span 2' }}>
            分組
          </div>
          <div className="rc-meta-cell" style={{ gridColumn: 'span 2' }}>
            <input
              id="rc-group-name"
              type="text"
              value={day.header.groupName}
              onChange={(e) => onUpdateHeader({ groupName: e.target.value })}
            />
          </div>
          <div className="rc-meta-cell lbl" style={{ gridColumn: 'span 2' }}>
            領隊(聯絡)
          </div>
          <div className="rc-meta-cell" style={{ gridColumn: 'span 5' }}>
            <input
              id="rc-leader-contact"
              type="text"
              value={day.header.leaderContact}
              onChange={(e) => onUpdateHeader({ leaderContact: e.target.value })}
            />
          </div>

          <div className="rc-meta-cell lbl" style={{ gridColumn: 'span 2' }}>
            日期 *
          </div>
          <div className="rc-meta-cell" style={{ gridColumn: 'span 5' }}>
            <input
              id="rc-hike-date-inline"
              type="date"
              required
              value={day.header.date}
              onChange={(e) => onUpdateHeader({ date: e.target.value })}
            />
          </div>
          <div className="rc-meta-cell lbl" style={{ gridColumn: 'span 2' }}>
            集合時間/地點
          </div>
          <div className="rc-meta-cell" style={{ gridColumn: 'span 2' }}>
            <input
              id="rc-assembly"
              type="text"
              value={day.header.assemblyTimePlace}
              onChange={(e) => onUpdateHeader({ assemblyTimePlace: e.target.value })}
            />
          </div>
          <div className="rc-meta-cell lbl" style={{ gridColumn: 'span 2' }}>
            午饍時間/地點
          </div>
          <div className="rc-meta-cell" style={{ gridColumn: 'span 2' }}>
            <input
              id="rc-lunch"
              type="text"
              value={day.header.lunchTimePlace}
              onChange={(e) => onUpdateHeader({ lunchTimePlace: e.target.value })}
            />
          </div>
          <div className="rc-meta-cell lbl" style={{ gridColumn: 'span 2' }}>
            解散時間/地點
          </div>
          <div className="rc-meta-cell" style={{ gridColumn: 'span 1' }}>
            <input
              id="rc-dismiss"
              type="text"
              value={day.header.dismissTimePlace}
              onChange={(e) => onUpdateHeader({ dismissTimePlace: e.target.value })}
            />
          </div>

          <div className="rc-meta-cell lbl" style={{ gridColumn: 'span 2' }}>
            地區
          </div>
          <div className="rc-meta-cell" style={{ gridColumn: 'span 5' }}>
            <input
              id="rc-district"
              type="text"
              value={day.header.district}
              onChange={(e) => onUpdateHeader({ district: e.target.value })}
            />
          </div>
          <div className="rc-meta-cell lbl" style={{ gridColumn: 'span 2' }}>
            使用地圖
          </div>
          <div className="rc-meta-cell" style={{ gridColumn: 'span 2' }}>
            <input
              id="rc-map-used"
              type="text"
              value={day.header.mapUsed}
              onChange={(e) => onUpdateHeader({ mapUsed: e.target.value })}
            />
          </div>
          <div className="rc-meta-cell lbl" style={{ gridColumn: 'span 2' }}>
            地圖年份
          </div>
          <div className="rc-meta-cell" style={{ gridColumn: 'span 2' }}>
            <input
              id="rc-map-year"
              type="text"
              value={day.header.mapYear}
              onChange={(e) => onUpdateHeader({ mapYear: e.target.value })}
            />
          </div>
          <div className="rc-meta-cell lbl" style={{ gridColumn: 'span 2' }}>
            地圖版次
          </div>
          <div className="rc-meta-cell" style={{ gridColumn: 'span 1' }}>
            <input
              id="rc-map-edition"
              type="text"
              value={day.header.mapEdition}
              onChange={(e) => onUpdateHeader({ mapEdition: e.target.value })}
            />
          </div>

          <div className="rc-meta-cell lbl" style={{ gridColumn: 'span 2' }}>
            隊員(聯絡)
          </div>
          <div className="rc-meta-cell" style={{ gridColumn: 'span 16' }}>
            <input
              id="rc-members-contact"
              type="text"
              value={day.header.membersContact}
              onChange={(e) => onUpdateHeader({ membersContact: e.target.value })}
            />
          </div>
        </div>
      )}

      {/* === View 1: Mobile-Friendly Checkpoint Cards (Zero horizontal scrolling!) === */}
      {viewStyle === 'cards' ? (
        <div className="cp-cards-list">
          {cps.map((cp, idx) => {
            const isFinalRow = cps.length >= 2 && idx === cps.length - 1;
            const leg = summary.legs[idx];
            const legKey = idx < cps.length - 1 ? getLegKey(cp.id, cps[idx + 1].id) : '';
            const isHighlighted = highlightedCpId === cp.id;
            const label = getCpLabel(idx);

            return (
              <div
                key={cp.id}
                className={`cp-mobile-card ${isHighlighted ? 'highlighted' : ''}`}
              >
                <div className="cp-card-top">
                  <button
                    type="button"
                    className={`cp-badge-btn ${idx === 0 ? 'is-sp' : ''}`}
                    onClick={() => onFocusCheckpoint(cp)}
                  >
                    <MapPin size={12} />
                    {label === 'SP' ? 'SP 起點' : `CP ${label}`}
                  </button>

                  <div className="cp-mgrs-inline">
                    <select
                      value={cp.mgrsZone}
                      onChange={(e) =>
                        onMoveCheckpointToMgrs(cp.id, e.target.value as MgrsZoneSquare, cp.mgrs8Digit)
                      }
                      aria-label={`${label} MGRS Zone`}
                    >
                      {HK_MGRS_ZONES.map((z) => (
                        <option key={z} value={z}>
                          {z}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      maxLength={9}
                      value={cp.mgrs8Digit}
                      onChange={(e) => {
                        const raw = e.target.value.replace(/[^\d\s]/g, '');
                        onUpdateCheckpoint(cp.id, { mgrs8Digit: raw });
                        const clean = raw.replace(/\s+/g, '');
                        if (clean.length === 8 && mgrsToLngLat(cp.mgrsZone, clean)) {
                          onMoveCheckpointToMgrs(cp.id, cp.mgrsZone, clean);
                        }
                      }}
                      aria-label={`${label} 8位坐標`}
                    />
                  </div>

                  <div className="cp-elev-inline">
                    <input
                      type="number"
                      value={cp.elevationM}
                      onChange={(e) =>
                        onUpdateCheckpoint(cp.id, {
                          elevationM: Math.max(0, parseInt(e.target.value || '0', 10)),
                          elevationManual: true,
                        })
                      }
                      aria-label={`${label} 高度`}
                    />
                    <span>m</span>
                  </div>

                  <button
                    type="button"
                    className="row-action-btn"
                    onClick={() => onDeleteCheckpoint(cp.id)}
                    title={`刪除 ${label}`}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>

                {/* 描述 + Neighboring Terrain Chips */}
                <div className="cp-card-fields">
                  <div className="cp-field-group">
                    <label>地點/地形描述</label>
                    <input
                      id={`cp-card-desc-${idx}`}
                      type="text"
                      placeholder="留空或點選下方地形特徵..."
                      value={cp.description}
                      onFocus={() => setFocusedDescCpId(cp.id)}
                      onChange={(e) => onUpdateCheckpoint(cp.id, { description: e.target.value })}
                    />
                    {(focusedDescCpId === cp.id || !cp.description) && cp.nearbyFeatures.length > 0 && (
                      <div className="feature-chips-wrap" style={{ marginTop: '4px' }}>
                        {cp.nearbyFeatures.slice(0, 4).map((chip) => (
                          <button
                            key={chip}
                            type="button"
                            className="feature-chip-btn"
                            onClick={() => applySuggestionChip(cp, chip)}
                          >
                            + {chip}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="cp-field-row-2col">
                    {idx === 0 && (
                      <div className="cp-field-group">
                        <label>起點出發時間</label>
                        <input
                          type="time"
                          value={day.startDepartureTime}
                          onChange={(e) => onUpdateStartDeparture(e.target.value || '08:30')}
                        />
                      </div>
                    )}
                    {!isFinalRow && leg && (
                      <div className="cp-field-group">
                        <label>到達下一點休息 (mins)</label>
                        <input
                          type="number"
                          min={0}
                          max={240}
                          value={cp.restMins}
                          onChange={(e) =>
                            onUpdateCheckpoint(cp.id, {
                              restMins: Math.max(0, parseInt(e.target.value || '0', 10)),
                            })
                          }
                        />
                      </div>
                    )}
                    <div className="cp-field-group" style={{ flex: 1 }}>
                      <label>領航 / 備註</label>
                      <input
                        type="text"
                        placeholder="備註 / 逃生路線"
                        value={cp.remarks}
                        onChange={(e) => onUpdateCheckpoint(cp.id, { remarks: e.target.value })}
                      />
                    </div>
                  </div>
                </div>

                {/* Leg Connector Strip to Next CP */}
                {!isFinalRow && leg && (
                  <div className="cp-leg-connector">
                    <div className="leg-metrics-wrap">
                      <span>
                        往 <strong>CP {getCpLabel(idx + 1)}</strong>
                      </span>
                      <span>方位 {leg.forwardBearingDeg}°</span>
                      <span>距離 {leg.distanceKm.toFixed(2)} km</span>
                      <span>+{leg.ascentM}m / -{leg.descentM}m</span>
                      <span>
                        需時 <strong>{leg.movingTimeMins}m</strong> ({leg.departureTime}→{leg.arrivalTime})
                      </span>
                    </div>
                    <button
                      type="button"
                      className={`leg-mode-pill ${leg.mode === 'direct' ? 'direct' : ''}`}
                      onClick={() => onToggleLegMode(legKey)}
                    >
                      {leg.mode === 'direct' ? '直線越野 (點擊改貼山徑)' : '山徑貼合 (點擊改直線)'}
                    </button>
                  </div>
                )}

                {isFinalRow && (
                  <div className="cp-leg-connector final-totals">
                    <strong>全程總計：</strong>
                    <span>{summary.totalDistanceKm.toFixed(2)} km</span>
                    <span>+{summary.totalAscentM}m / -{summary.totalDescentM}m</span>
                    <span>步行 {summary.totalMovingMins} mins</span>
                    <span>休息 {summary.totalRestMins} mins</span>
                    <span>預計到達 {summary.finalArrivalTime}</span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        /* === View 2: Full 19-Column Traditional Troop RouteChart Table === */
        <div className="rc-table-scroll-box">
          <table className="rc-table" aria-label="控制點及路段行程表">
            <colgroup>
              <col style={{ width: '42px' }} />
              <col style={{ width: '66px' }} />
              <col style={{ width: '78px' }} />
              <col style={{ width: '140px' }} />
              <col style={{ width: '54px' }} />
              <col style={{ width: '56px' }} />
              <col style={{ width: '52px' }} />
              <col style={{ width: '52px' }} />
              <col style={{ width: '72px' }} />
              <col style={{ width: '56px' }} />
              <col style={{ width: '62px' }} />
              <col style={{ width: '48px' }} />
              <col style={{ width: '58px' }} />
              <col style={{ width: '50px' }} />
              <col style={{ width: '50px' }} />
              <col style={{ width: '44px' }} />
              <col style={{ width: '50px' }} />
              <col style={{ width: '44px' }} />
              <col style={{ width: '124px' }} />
            </colgroup>
            <thead>
              <tr>
                <th colSpan={5}>控制點</th>
                <th colSpan={5}>往下一控制點</th>
                <th colSpan={4}>預算時間</th>
                <th colSpan={4} className="actual-col">
                  實際時間
                </th>
                <th rowSpan={2} className="actual-col">
                  領航/備註
                </th>
              </tr>
              <tr>
                <th>CP</th>
                <th colSpan={2}>坐標</th>
                <th>描述</th>
                <th>
                  高度
                  <br />
                  (m)
                </th>
                <th>
                  前視方位
                  <br />
                  (°)
                </th>
                <th>
                  上升
                  <br />
                  (m)
                </th>
                <th>
                  下降
                  <br />
                  (m)
                </th>
                <th>
                  距離
                  <br />
                  (km)
                </th>
                <th>
                  累積
                  <br />
                  (km)
                </th>
                <th>
                  出發
                  <br />
                  (hh:mm)
                </th>
                <th>
                  需時
                  <br />
                  (mins)
                </th>
                <th>
                  到達
                  <br />
                  (hh:mm)
                </th>
                <th>
                  休息
                  <br />
                  (mins)
                </th>
                <th className="actual-col">
                  出發
                  <br />
                  (hh:mm)
                </th>
                <th className="actual-col">
                  需時
                  <br />
                  (mins)
                </th>
                <th className="actual-col">
                  到達
                  <br />
                  (hh:mm)
                </th>
                <th className="actual-col">
                  休息
                  <br />
                  (mins)
                </th>
              </tr>
            </thead>
            <tbody>
              {cps.map((cp, idx) => {
                const isFinalRow = cps.length >= 2 && idx === cps.length - 1;
                const leg = summary.legs[idx];
                const legKey = idx < cps.length - 1 ? getLegKey(cp.id, cps[idx + 1].id) : '';
                const isHighlighted = highlightedCpId === cp.id;

                return (
                  <tr
                    key={cp.id}
                    style={
                      isHighlighted ? { outline: '2px solid #b42318', outlineOffset: '-2px' } : undefined
                    }
                  >
                    <td className="calc-blue" style={{ padding: '2px' }}>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => onFocusCheckpoint(cp)}
                          style={{
                            border: 'none',
                            background: 'transparent',
                            fontWeight: 700,
                            cursor: 'pointer',
                            color: '#102542',
                            padding: '0 2px',
                          }}
                          title="在地圖定位此控制點"
                        >
                          {getCpLabel(idx)}
                        </button>
                        <button
                          type="button"
                          className="row-action-btn"
                          onClick={() => onDeleteCheckpoint(cp.id)}
                          title={`刪除控制點 ${getCpLabel(idx)}`}
                        >
                          <Trash2 size={11} />
                        </button>
                      </div>
                    </td>

                    <td>
                      <select
                        className="rc-cell-input mono"
                        value={cp.mgrsZone}
                        onChange={(e) => {
                          const nz = e.target.value as MgrsZoneSquare;
                          onMoveCheckpointToMgrs(cp.id, nz, cp.mgrs8Digit);
                        }}
                        aria-label={`${getCpLabel(idx)} MGRS Zone`}
                      >
                        {HK_MGRS_ZONES.map((z) => (
                          <option key={z} value={z}>
                            {z}
                          </option>
                        ))}
                      </select>
                    </td>

                    <td>
                      <input
                        className="rc-cell-input mono"
                        type="text"
                        maxLength={9}
                        value={cp.mgrs8Digit}
                        onChange={(e) => {
                          const raw = e.target.value.replace(/[^\d\s]/g, '');
                          onUpdateCheckpoint(cp.id, { mgrs8Digit: raw });
                          const clean = raw.replace(/\s+/g, '');
                          if (clean.length === 8 && mgrsToLngLat(cp.mgrsZone, clean)) {
                            onMoveCheckpointToMgrs(cp.id, cp.mgrsZone, clean);
                          }
                        }}
                        aria-label={`${getCpLabel(idx)} 8位坐標`}
                      />
                    </td>

                    <td className="desc-cell-container">
                      <input
                        id={`cp-desc-input-${idx}`}
                        className="rc-cell-input align-left"
                        type="text"
                        placeholder="點擊查看地形建議..."
                        value={cp.description}
                        onFocus={() => setFocusedDescCpId(cp.id)}
                        onBlur={() =>
                          setTimeout(
                            () => setFocusedDescCpId((prev) => (prev === cp.id ? null : prev)),
                            150
                          )
                        }
                        onChange={(e) => onUpdateCheckpoint(cp.id, { description: e.target.value })}
                      />
                      {focusedDescCpId === cp.id && cp.nearbyFeatures.length > 0 && (
                        <div
                          className="feature-chips-popover"
                          role="listbox"
                          aria-label="鄰近地圖特徵建議"
                        >
                          <span className="feature-chips-title">
                            鄰近 iB20000 地形特徵建議（點擊填入）：
                          </span>
                          <div className="feature-chips-wrap">
                            {cp.nearbyFeatures.map((chip) => (
                              <button
                                key={chip}
                                type="button"
                                className="feature-chip-btn"
                                onMouseDown={(ev) => {
                                  ev.preventDefault();
                                  applySuggestionChip(cp, chip);
                                }}
                              >
                                {chip}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </td>

                    <td>
                      <input
                        className="rc-cell-input mono"
                        type="number"
                        value={cp.elevationM}
                        onChange={(e) =>
                          onUpdateCheckpoint(cp.id, {
                            elevationM: Math.max(0, parseInt(e.target.value || '0', 10)),
                            elevationManual: true,
                          })
                        }
                        aria-label={`${getCpLabel(idx)} 高度 (m)`}
                      />
                    </td>

                    {!isFinalRow ? (
                      <>
                        <td style={{ fontFamily: 'var(--font-mono)' }}>
                          {leg ? `${leg.forwardBearingDeg}°` : ''}
                        </td>
                        <td
                          style={{ fontFamily: 'var(--font-mono)' }}
                          title={leg ? `上高 ${leg.contoursUp} 條 20m 等高線` : undefined}
                        >
                          {leg ? leg.ascentM : ''}
                        </td>
                        <td
                          style={{ fontFamily: 'var(--font-mono)' }}
                          title={leg ? `下降 ${leg.contoursDown} 條 20m 等高線` : undefined}
                        >
                          {leg ? leg.descentM : ''}
                        </td>
                        <td>
                          {leg && (
                            <div
                              style={{
                                display: 'flex',
                                flexDirection: 'column',
                                alignItems: 'center',
                                gap: '2px',
                              }}
                            >
                              <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 600 }}>
                                {leg.distanceKm.toFixed(2)}
                              </span>
                              <button
                                type="button"
                                className={`leg-mode-pill ${leg.mode === 'direct' ? 'direct' : ''}`}
                                onClick={() => onToggleLegMode(legKey)}
                                title="點擊切換：自動貼合山徑 / 直線越野"
                              >
                                {leg.mode === 'direct' ? '直線' : '山徑'}
                              </button>
                            </div>
                          )}
                        </td>
                        <td className="calc-blue">{leg ? leg.cumulativeKm.toFixed(2) : ''}</td>
                        <td className={idx === 0 ? '' : 'calc-blue'}>
                          {idx === 0 ? (
                            <input
                              id="rc-sp-departure-time"
                              className="rc-cell-input mono"
                              type="time"
                              value={day.startDepartureTime}
                              onChange={(e) => onUpdateStartDeparture(e.target.value || '08:30')}
                            />
                          ) : leg ? (
                            leg.departureTime
                          ) : (
                            ''
                          )}
                        </td>
                        <td className="calc-blue">{leg ? leg.movingTimeMins : ''}</td>
                        <td className="calc-blue">{leg ? leg.arrivalTime : ''}</td>
                        <td>
                          {leg && (
                            <input
                              className="rc-cell-input mono"
                              type="number"
                              min={0}
                              max={240}
                              value={cp.restMins}
                              onChange={(e) =>
                                onUpdateCheckpoint(cp.id, {
                                  restMins: Math.max(0, parseInt(e.target.value || '0', 10)),
                                })
                              }
                              aria-label="到達下一點後休息分鐘"
                            />
                          )}
                        </td>
                        <td className="actual-col" />
                        <td className="actual-col actual-calc" />
                        <td className="actual-col" />
                        <td className="actual-col actual-calc" />
                      </>
                    ) : (
                      <>
                        <td className="blocked-purple" />
                        <td className="calc-blue">{summary.totalAscentM}</td>
                        <td className="calc-blue">{summary.totalDescentM}</td>
                        <td className="calc-blue">{summary.totalDistanceKm.toFixed(2)}</td>
                        <td className="blocked-purple" />
                        <td className="blocked-purple" />
                        <td className="calc-blue">{summary.totalMovingMins}</td>
                        <td className="blocked-purple" />
                        <td className="calc-blue">{summary.totalRestMins}</td>
                        <td className="actual-col blocked-purple" />
                        <td className="actual-col actual-calc">0</td>
                        <td className="actual-col blocked-purple" />
                        <td className="actual-col actual-calc">0</td>
                      </>
                    )}

                    <td className="actual-col">
                      <input
                        className="rc-cell-input align-left"
                        type="text"
                        value={cp.remarks}
                        onChange={(e) => onUpdateCheckpoint(cp.id, { remarks: e.target.value })}
                        placeholder="備註/領航員"
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* === Collapsible Orange Footer: 行程指標 & HKO Astronomical / Tide Auto-Fill === */}
      <div style={{ marginTop: '10px' }}>
        <button
          id="toggle-rc-footer-btn"
          type="button"
          className="rc-collapse-toggle"
          onClick={() => setFooterExpanded((v) => !v)}
        >
          {footerExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          <span>
            行程指標與天文潮汐 {footerExpanded ? '（點擊收合）' : `（日出 ${effSunrise} · 日落 ${effSunset}）`}
          </span>
        </button>

        {footerExpanded && (
          <div className="rc-footer-row">
            <table className="rc-orange-table" aria-label="尼斯美行程指標">
              <tbody>
                <tr>
                  <th rowSpan={2}>
                    行程
                    <br />
                    指標
                  </th>
                  <th>
                    上升
                    <br />
                    (m/hr)
                  </th>
                  <th>
                    總下降
                    <br />
                    (m/hr)
                  </th>
                  <th>
                    總距離
                    <br />
                    (km/hr)
                  </th>
                </tr>
                <tr style={{ fontFamily: 'var(--font-mono)', fontWeight: 600 }}>
                  <td>{summary.ascentRateMPerHr}</td>
                  <td>{summary.descentRateMPerHr}</td>
                  <td>{pace.baseSpeedKmh}</td>
                </tr>
              </tbody>
            </table>

            <div style={{ flex: 1, minWidth: '280px', overflowX: 'auto' }}>
              <table className="rc-orange-table" style={{ width: '100%' }} aria-label="天文及潮汐資料">
                <thead>
                  <tr>
                    <th>
                      日出
                      <br />
                      (hh:mm)
                    </th>
                    <th>
                      日落
                      <br />
                      (hh:mm)
                    </th>
                    <th>
                      月出
                      <br />
                      (hh:mm)
                    </th>
                    <th>
                      月落
                      <br />
                      (hh:mm)
                    </th>
                    <th>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: '4px',
                          flexWrap: 'wrap',
                        }}
                      >
                        <span>潮水 (hh:mm)/(m)</span>
                        <select
                          id="hko-tide-station-select"
                          value={day.hko.tideStationCode}
                          onChange={(e) => onChangeTideStation(e.target.value)}
                          style={{
                            fontSize: '0.7rem',
                            padding: '1px 4px',
                            borderRadius: '3px',
                            border: '1px solid #d48837',
                            background: '#fffaf3',
                          }}
                          title="選擇香港天文台潮汐站"
                        >
                          {HKO_TIDE_STATIONS.map((st) => (
                            <option key={st.code} value={st.code}>
                              {st.nameTc}站
                            </option>
                          ))}
                        </select>
                      </div>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>
                      <input
                        className="rc-cell-input mono"
                        value={effSunrise}
                        onChange={(e) => onUpdateHkoOverride('sunrise', e.target.value)}
                      />
                    </td>
                    <td>
                      <input
                        className="rc-cell-input mono"
                        value={effSunset}
                        onChange={(e) => onUpdateHkoOverride('sunset', e.target.value)}
                      />
                    </td>
                    <td>
                      <input
                        className="rc-cell-input mono"
                        value={effMoonrise}
                        onChange={(e) => onUpdateHkoOverride('moonrise', e.target.value)}
                      />
                    </td>
                    <td>
                      <input
                        className="rc-cell-input mono"
                        value={effMoonset}
                        onChange={(e) => onUpdateHkoOverride('moonset', e.target.value)}
                      />
                    </td>
                    <td>
                      <input
                        className="rc-cell-input"
                        value={effTide}
                        placeholder="依日期自動載入天文台潮汐..."
                        onChange={(e) => onUpdateHkoOverride('tideSummary', e.target.value)}
                      />
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
