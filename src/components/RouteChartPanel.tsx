import React, { useState } from 'react';
import { Trash2 } from 'lucide-react';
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
      {cps.length < 2 && (
        <div className="empty-route-hint">
          <strong>開始規劃今日路線 ({day.label})：</strong> 在左側 <strong>1:20,000 iB20000 地形圖</strong>{' '}
          上依序點擊起點 (<strong>SP</strong>) 及各個控制點 (<strong>1, 2, 3…</strong>)。系統會自動沿山徑貼合路線、計算
          8 位 MGRS 坐標、點算 20 米等高線升降及尼斯美預算時間。點擊「描述」欄可選用鄰近地形特徵建議（如{' '}
          <code>三叉路口</code>、<code>公路小徑交界</code>）。
        </div>
      )}

      {/* === Metadata Header Block (Rows 2..5 of RouteChart 的副本) === */}
      <div className="rc-meta-grid" aria-label="行程表頁首資料">
        <div className="rc-vertical-banner">行程表</div>

        {/* Row 2 */}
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

        {/* Row 3 */}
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

        {/* Row 4 */}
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

        {/* Row 5 */}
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

      {/* === Main Route Chart Table (Rows 7..20) === */}
      <table className="rc-table" aria-label="控制點及路段行程表">
        <colgroup>
          <col style={{ width: '42px' }} /> {/* CP */}
          <col style={{ width: '66px' }} /> {/* Zone */}
          <col style={{ width: '78px' }} /> {/* 8-digit GR */}
          <col style={{ width: '140px' }} /> {/* 描述 */}
          <col style={{ width: '54px' }} /> {/* 高度 */}
          <col style={{ width: '56px' }} /> {/* 前視方位 */}
          <col style={{ width: '52px' }} /> {/* 上升 */}
          <col style={{ width: '52px' }} /> {/* 下降 */}
          <col style={{ width: '72px' }} /> {/* 距離 + 模式 */}
          <col style={{ width: '56px' }} /> {/* 累積 */}
          <col style={{ width: '62px' }} /> {/* 預算出發 */}
          <col style={{ width: '48px' }} /> {/* 需時 */}
          <col style={{ width: '58px' }} /> {/* 到達 */}
          <col style={{ width: '50px' }} /> {/* 休息 */}
          <col style={{ width: '50px' }} /> {/* 實際出發 */}
          <col style={{ width: '44px' }} /> {/* 實際需時 */}
          <col style={{ width: '50px' }} /> {/* 實際到達 */}
          <col style={{ width: '44px' }} /> {/* 實際休息 */}
          <col style={{ width: '124px' }} /> {/* 領航/備註 */}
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
            const legKey =
              idx < cps.length - 1 ? getLegKey(cp.id, cps[idx + 1].id) : '';
            const isHighlighted = highlightedCpId === cp.id;

            return (
              <tr
                key={cp.id}
                style={isHighlighted ? { outline: '2px solid #b42318', outlineOffset: '-2px' } : undefined}
              >
                {/* CP Label + Delete */}
                <td className="calc-blue" style={{ padding: '2px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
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

                {/* MGRS Zone Dropdown */}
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

                {/* 8-digit MGRS GR */}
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

                {/* 描述 (Blank by default + Neighboring Map-Feature Suggestion Chips!) */}
                <td className="desc-cell-container">
                  <input
                    id={`cp-desc-input-${idx}`}
                    className="rc-cell-input align-left"
                    type="text"
                    placeholder="點擊查看地形建議..."
                    value={cp.description}
                    onFocus={() => setFocusedDescCpId(cp.id)}
                    onBlur={() => setTimeout(() => setFocusedDescCpId((prev) => (prev === cp.id ? null : prev)), 150)}
                    onChange={(e) => onUpdateCheckpoint(cp.id, { description: e.target.value })}
                  />
                  {focusedDescCpId === cp.id && cp.nearbyFeatures.length > 0 && (
                    <div className="feature-chips-popover" role="listbox" aria-label="鄰近地圖特徵建議">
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

                {/* 高度 (m) */}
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

                {/* Leg vs Final Summary Row */}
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
                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '2px' }}>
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

                    {/* 出發 (SP editable, subsequent calculated) */}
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

                    {/* 休息 (mins) */}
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
                          aria-label={`到達下一點後休息分鐘`}
                        />
                      )}
                    </td>

                    {/* 實際時間 (blank for field recording) */}
                    <td className="actual-col" />
                    <td className="actual-col actual-calc" />
                    <td className="actual-col" />
                    <td className="actual-col actual-calc" />
                  </>
                ) : (
                  <>
                    {/* Final Checkpoint Totals Row */}
                    <td className="blocked-purple" />
                    <td className="calc-blue" title={`總上高 ${summary.totalContoursUp} 條等高線`}>
                      {summary.totalAscentM}
                    </td>
                    <td className="calc-blue" title={`總下降 ${summary.totalContoursDown} 條等高線`}>
                      {summary.totalDescentM}
                    </td>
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

                {/* 領航/備註 */}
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

      {/* === Orange Footer: 行程指標 & HKO Astronomical / Tide Auto-Fill === */}
      <div className="rc-footer-row">
        <table className="rc-orange-table" aria-label="尼斯美行程指標">
          <thead>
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
          </thead>
          <tbody>
            <tr style={{ fontFamily: 'var(--font-mono)', fontWeight: 600 }}>
              <td>{summary.ascentRateMPerHr}</td>
              <td>{summary.descentRateMPerHr}</td>
              <td>{pace.baseSpeedKmh}</td>
            </tr>
          </tbody>
        </table>

        <table className="rc-orange-table" style={{ flex: 1, minWidth: '420px' }} aria-label="天文及潮汐資料">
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
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}>
                  <span>潮水時間 / 潮水高度 (hh:mm)/(m)</span>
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
  );
};
