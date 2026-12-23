export type MgrsZoneSquare = '50QJK' | '50QKK' | '49QGE' | '49QHE';

export type LegMode = 'snap' | 'direct';

export interface Waypoint {
  id: string;
  lng: number;
  lat: number;
}

export interface Checkpoint {
  id: string;
  lng: number;
  lat: number;
  mgrsZone: MgrsZoneSquare;
  mgrs8Digit: string;
  description: string;
  elevationM: number;
  elevationManual?: boolean;
  restMins: number;
  remarks: string;
  nearbyFeatures: string[];
}

export interface LegCustomization {
  mode: LegMode;
  waypoints: Waypoint[];
}

export interface ProfileSample {
  distKm: number;
  elevM: number;
  kind: 'cp' | 'contour' | 'terrain';
  cpLabel?: string;
  cpId?: string;
}

export interface ComputedLeg {
  fromCpId: string;
  toCpId: string;
  mode: LegMode;
  snapFallback?: boolean; // true when mode === 'snap' could not find a connected trail/road path
  geometry: [number, number][]; // [lng, lat][]
  forwardBearingDeg: number; // 0..360 direct CP-to-CP MGRS Grid Bearing
  contoursUp: number;
  contoursDown: number;
  ascentM: number; // 20 * contoursUp
  descentM: number; // 20 * contoursDown
  distanceKm: number;
  cumulativeKm: number;
  movingTimeMins: number;
  departureTime: string; // HH:mm
  arrivalTime: string; // HH:mm
  contourSequence: number[];
  profileSamples: ProfileSample[];
}

export interface RouteHeaderMeta {
  activityName: string;
  groupName: string;
  leaderContact: string;
  date: string; // Mandatory YYYY-MM-DD
  assemblyTimePlace: string;
  lunchTimePlace: string;
  dismissTimePlace: string;
  district: string;
  mapUsed: string;
  mapYear: string;
  mapEdition: string;
  membersContact: string;
}

export interface HkoForecastSummary {
  minTemp: number;
  maxTemp: number;
  wind: string;
  weather: string;
  psr: string;
}

export interface HkoDayInfo {
  sunrise: string;
  sunset: string;
  moonrise: string;
  moonset: string;
  tideSummary: string;
  tideStationCode: string;
  tideStationName: string;
  forecast?: HkoForecastSummary;
  source: 'hko' | 'astronomical-fallback' | 'loading';
}

export interface PaceSettings {
  baseSpeedKmh: number; // default 4 km/h
  contourUpMins: number; // default 3 mins per 20m contour -> 400 m/hr
  contourDownMins: number; // default 3 mins per 20m contour -> 400 m/hr
}

export interface DayPlan {
  id: string;
  label: string;
  startDepartureTime: string; // HH:mm for SP
  header: RouteHeaderMeta;
  hko: HkoDayInfo;
  hkoManualOverrides: {
    sunrise?: string;
    sunset?: string;
    moonrise?: string;
    moonset?: string;
    tideSummary?: string;
  };
  checkpoints: Checkpoint[];
  legs: Record<string, LegCustomization>;
}

export interface PlannerProject {
  version: 1;
  pace: PaceSettings;
  verticalExaggeration: number; // default 5 (1:4,000 vertical vs 1:20,000 horizontal)
  showMgrsGrid: boolean;
  activeDayId: string;
  days: DayPlan[];
}
