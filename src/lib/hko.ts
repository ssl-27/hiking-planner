import type { HkoDayInfo, HkoForecastSummary } from '../types/planner';

export interface HkoTideStation {
  code: string;
  nameTc: string;
  nameEn: string;
  lng: number;
  lat: number;
}

// Active HKO & DSD real-time/predicted astronomical tide stations across Hong Kong
export const HKO_TIDE_STATIONS: HkoTideStation[] = [
  { code: 'QUB', nameTc: '鰂魚涌', nameEn: 'Quarry Bay', lng: 114.2133, lat: 22.2911 },
  { code: 'CCH', nameTc: '長洲', nameEn: 'Cheung Chau', lng: 114.0267, lat: 22.2108 },
  { code: 'CLK', nameTc: '赤鱲角(東)', nameEn: 'Chek Lap Kok (E)', lng: 113.9442, lat: 22.3164 },
  { code: 'KCT', nameTc: '葵涌', nameEn: 'Kwai Chung', lng: 114.1228, lat: 22.3458 },
  { code: 'KLW', nameTc: '高流灣', nameEn: 'Ko Lau Wan', lng: 114.3608, lat: 22.4594 },
  { code: 'MWC', nameTc: '馬灣', nameEn: 'Ma Wan', lng: 114.0608, lat: 22.3469 },
  { code: 'SPW', nameTc: '石壁', nameEn: 'Shek Pik', lng: 113.8939, lat: 22.2206 },
  { code: 'TAO', nameTc: '大澳', nameEn: 'Tai O', lng: 113.8622, lat: 22.2547 },
  { code: 'TBT', nameTc: '尖鼻咀', nameEn: 'Tsim Bei Tsui', lng: 114.0128, lat: 22.4878 },
  { code: 'TMW', nameTc: '大廟灣', nameEn: 'Tai Miu Wan', lng: 114.2894, lat: 22.2700 },
  { code: 'TPK', nameTc: '大埔滘', nameEn: 'Tai Po Kau', lng: 114.1842, lat: 22.4425 },
  { code: 'WAG', nameTc: '橫瀾島', nameEn: 'Waglan Island', lng: 114.3017, lat: 22.1822 },
];

export function findNearestTideStation(lng?: number, lat?: number): HkoTideStation {
  if (lng === undefined || lat === undefined) {
    return HKO_TIDE_STATIONS[0]; // Quarry Bay default
  }
  let best = HKO_TIDE_STATIONS[0];
  let bestDist = Infinity;
  for (const st of HKO_TIDE_STATIONS) {
    const d = Math.hypot((st.lng - lng) * Math.cos((22.3 * Math.PI) / 180), st.lat - lat);
    if (d < bestDist) {
      bestDist = d;
      best = st;
    }
  }
  return best;
}

/**
 * Pure astronomical Sunrise / Sunset fallback for Hong Kong (22.302°N, 114.174°E, UTC+8)
 * used if the user selects a far-future year not yet published in HKO's annual SRS table.
 */
function computeAstronomicalSunHk(year: number, month: number, day: number): {
  sunrise: string;
  sunset: string;
} {
  const lat = (22.3019 * Math.PI) / 180;
  const lng = 114.1742;
  const d0 = Date.UTC(year, 0, 1);
  const d1 = Date.UTC(year, month - 1, day);
  const doy = Math.floor((d1 - d0) / 86400000) + 1;

  const gamma = ((2 * Math.PI) / 365) * (doy - 1);
  const eqTime =
    229.18 *
    (0.000075 +
      0.001868 * Math.cos(gamma) -
      0.032077 * Math.sin(gamma) -
      0.014615 * Math.cos(2 * gamma) -
      0.040849 * Math.sin(2 * gamma));
  const decl =
    0.006918 -
    0.399912 * Math.cos(gamma) +
    0.070257 * Math.sin(gamma) -
    0.006758 * Math.cos(2 * gamma) +
    0.000907 * Math.sin(2 * gamma) -
    0.002697 * Math.cos(3 * gamma) +
    0.00148 * Math.sin(3 * gamma);

  const zenith = (90.833 * Math.PI) / 180;
  const cosHa =
    (Math.cos(zenith) - Math.sin(lat) * Math.sin(decl)) / (Math.cos(lat) * Math.cos(decl));
  const haDeg = (Math.acos(Math.min(1, Math.max(-1, cosHa))) * 180) / Math.PI;

  const sunriseUtcMin = 720 - 4 * (lng + haDeg) - eqTime;
  const sunsetUtcMin = 720 - 4 * (lng - haDeg) - eqTime;

  const fmtHk = (utcMins: number) => {
    const hkMins = ((Math.round(utcMins + 480) % 1440) + 1440) % 1440;
    const hh = Math.floor(hkMins / 60)
      .toString()
      .padStart(2, '0');
    const mm = (hkMins % 60).toString().padStart(2, '0');
    return `${hh}:${mm}`;
  };

  return {
    sunrise: fmtHk(sunriseUtcMin),
    sunset: fmtHk(sunsetUtcMin),
  };
}

interface HkoTableResponse {
  fields?: string[];
  data?: string[][];
}

function normalizeTimeCell(val?: string): string {
  if (!val) return '';
  const trimmed = val.trim();
  if (/^\d{2}:\d{2}$/.test(trimmed)) return trimmed;
  if (/^\d{4}$/.test(trimmed)) return `${trimmed.slice(0, 2)}:${trimmed.slice(2)}`;
  return '';
}

export async function fetchHkoDayInfo(
  dateIso: string,
  station: HkoTideStation
): Promise<HkoDayInfo> {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateIso);
  if (!match) {
    return {
      sunrise: '',
      sunset: '',
      moonrise: '',
      moonset: '',
      tideSummary: '',
      tideStationCode: station.code,
      tideStationName: station.nameTc,
      source: 'astronomical-fallback',
    };
  }

  const year = parseInt(match[1], 10);
  const month = parseInt(match[2], 10);
  const day = parseInt(match[3], 10);
  const yyyymmdd = `${match[1]}${match[2]}${match[3]}`;

  const base = 'https://data.weather.gov.hk/weatherAPI/opendata/opendata.php';
  const srsUrl = `${base}?dataType=SRS&rformat=json&year=${year}&month=${month}&day=${day}`;
  const mrsUrl = `${base}?dataType=MRS&rformat=json&year=${year}&month=${month}&day=${day}`;
  const hltUrl = `${base}?dataType=HLT&rformat=json&station=${station.code}&year=${year}&month=${month}&day=${day}`;
  const fndUrl = 'https://data.weather.gov.hk/weatherAPI/opendata/weather.php?dataType=fnd&lang=tc';

  let sunrise = '';
  let sunset = '';
  let moonrise = '';
  let moonset = '';
  let tideSummary = '';
  let forecast: HkoForecastSummary | undefined;
  let gotHko = false;

  const fetchJsonSafe = async <T>(url: string): Promise<T | null> => {
    try {
      const res = await fetch(url);
      if (!res.ok) return null;
      return (await res.json()) as T;
    } catch {
      return null;
    }
  };

  const [srsData, mrsData, hltData, fndData] = await Promise.all([
    fetchJsonSafe<HkoTableResponse>(srsUrl),
    fetchJsonSafe<HkoTableResponse>(mrsUrl),
    fetchJsonSafe<HkoTableResponse>(hltUrl),
    fetchJsonSafe<{
      weatherForecast?: Array<{
        forecastDate: string;
        forecastMaxtemp?: { value: number };
        forecastMintemp?: { value: number };
        forecastWind?: string;
        forecastWeather?: string;
        PSR?: string;
      }>;
    }>(fndUrl),
  ]);

  // Parse SRS: ["YYYY-MM-DD", "RISE", "TRAN.", "SET"] or ["Year","Month","Day","Sunrise",...]
  if (srsData?.data && srsData.data.length > 0) {
    const fields = (srsData.fields || []).map((f) => f.toUpperCase());
    const row =
      srsData.data.find((r) => {
        if (r[0]?.includes('-')) return r[0].trim() === dateIso;
        return parseInt(r[0], 10) === year && parseInt(r[1], 10) === month && parseInt(r[2], 10) === day;
      }) || srsData.data[0];

    if (row) {
      const riseIdx = fields.findIndex((f) => f.includes('RISE'));
      const setIdx = fields.findIndex((f) => f.includes('SET'));
      sunrise = normalizeTimeCell(row[riseIdx >= 0 ? riseIdx : 1]);
      sunset = normalizeTimeCell(row[setIdx >= 0 ? setIdx : row.length - 1]);
      if (sunrise || sunset) gotHko = true;
    }
  }

  // Parse MRS: ["YYYY-MM-DD", "RISE", "TRAN.", "SET"]
  if (mrsData?.data && mrsData.data.length > 0) {
    const fields = (mrsData.fields || []).map((f) => f.toUpperCase());
    const row =
      mrsData.data.find((r) => {
        if (r[0]?.includes('-')) return r[0].trim() === dateIso;
        return parseInt(r[0], 10) === year && parseInt(r[1], 10) === month && parseInt(r[2], 10) === day;
      }) || mrsData.data[0];

    if (row) {
      const riseIdx = fields.findIndex((f) => f.includes('RISE'));
      const setIdx = fields.findIndex((f) => f.includes('SET'));
      moonrise = normalizeTimeCell(row[riseIdx >= 0 ? riseIdx : 1]) || '--:--';
      moonset = normalizeTimeCell(row[setIdx >= 0 ? setIdx : row.length - 1]) || '--:--';
      gotHko = true;
    }
  }

  // Parse HLT: ["Month", "Day", "Time", "Height(m)", "Time", "Height(m)", ...]
  if (hltData?.data && hltData.data.length > 0) {
    const row =
      hltData.data.find(
        (r) => parseInt(r[0], 10) === month && parseInt(r[1], 10) === day
      ) || hltData.data[0];

    if (row && row.length >= 4) {
      const pairs: string[] = [];
      for (let i = 2; i + 1 < row.length; i += 2) {
        const t = normalizeTimeCell(row[i]);
        const h = (row[i + 1] || '').trim();
        if (t && h) {
          pairs.push(`${t}/${h}m`);
        }
      }
      if (pairs.length > 0) {
        tideSummary = `${station.nameTc}: ${pairs.join(' · ')}`;
        gotHko = true;
      }
    }
  }

  // Parse 9-day forecast if date matches
  if (fndData?.weatherForecast) {
    const matched = fndData.weatherForecast.find((f) => f.forecastDate === yyyymmdd);
    if (matched) {
      forecast = {
        minTemp: matched.forecastMintemp?.value ?? 0,
        maxTemp: matched.forecastMaxtemp?.value ?? 0,
        wind: matched.forecastWind || '',
        weather: matched.forecastWeather || '',
        psr: matched.PSR || '',
      };
    }
  }

  // Offline / local bundled official HKO tables fallback (public/data/hko_tables.json)
  if (!sunrise || !moonrise || !tideSummary) {
    const localBundle = await loadLocalHkoTables();
    if (localBundle) {
      const srsEntry = localBundle.srs?.[dateIso];
      if (srsEntry) {
        sunrise = sunrise || srsEntry[0] || '';
        sunset = sunset || srsEntry[1] || '';
        gotHko = true;
      }
      const mrsEntry = localBundle.mrs?.[dateIso];
      if (mrsEntry) {
        moonrise = moonrise || mrsEntry[0] || '';
        moonset = moonset || mrsEntry[1] || '';
        gotHko = true;
      }
      const hltEntry = localBundle.hlt?.[station.code]?.[dateIso];
      if (hltEntry && !tideSummary) {
        tideSummary = `${station.nameTc}: ${hltEntry}`;
        gotHko = true;
      }
    }
  }

  if (!sunrise || !sunset) {
    const astro = computeAstronomicalSunHk(year, month, day);
    sunrise = sunrise || astro.sunrise;
    sunset = sunset || astro.sunset;
  }

  return {
    sunrise,
    sunset,
    moonrise,
    moonset,
    tideSummary,
    tideStationCode: station.code,
    tideStationName: station.nameTc,
    forecast,
    source: gotHko ? 'hko' : 'astronomical-fallback',
  };
}

interface BundledHkoTables {
  srs?: Record<string, [string, string]>;
  mrs?: Record<string, [string, string]>;
  hlt?: Record<string, Record<string, string>>;
}

let cachedHkoBundle: BundledHkoTables | null | undefined;
async function loadLocalHkoTables(): Promise<BundledHkoTables | null> {
  if (cachedHkoBundle !== undefined) return cachedHkoBundle;
  try {
    const res = await fetch('./data/hko_tables.json');
    if (!res.ok) {
      cachedHkoBundle = null;
      return null;
    }
    cachedHkoBundle = (await res.json()) as BundledHkoTables;
    return cachedHkoBundle;
  } catch {
    cachedHkoBundle = null;
    return null;
  }
}
