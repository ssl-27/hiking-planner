import { hk80ToLngLat, lngLatToHk80 } from './mgrs';
import type { ProfileSample } from '../types/planner';

export const HK80_TILE_ORIGIN_E = 796000;
export const HK80_TILE_ORIGIN_N = 796000;
export const HK80_TILE_SIZE_M = 4000; // 4 km x 4 km shards
export const DTM_TILE_PX = 800; // 800 px * 5 m = 4000 m

export interface ShardIndex {
  dtmTiles: string[];
  vectorShards: string[];
  revisionDate?: string;
}

export interface RawShardEdge {
  /** Node A ID ("e_n") */
  u: string;
  /** Node B ID ("e_n") */
  v: string;
  /** Length in meters */
  len: number;
  /** 'trail' (AFCD/iB20000 footpath), 'ped' (LandsD 3D ped), 'road' (minor/country road), 'osm' (OSM supplement) */
  kind: 'trail' | 'ped' | 'road' | 'osm';
  /** HK1980 polyline [[e, n], ...] from u to v */
  pts: [number, number][];
}

export interface RawContourLine {
  /** Elevation in meters (multiple of 20) */
  elev: number;
  /** HK1980 polyline [[e, n], ...] */
  pts: [number, number][];
}

export interface RawFeaturePoint {
  kind: 'trig' | 'spot_height' | 'pavilion' | 'campsite' | 'bbq' | 'distance_post' | 'bridge';
  e: number;
  n: number;
  label?: string;
}

export interface RawLinearFeature {
  kind: 'stream' | 'catchwater' | 'road';
  pts: [number, number][];
}

export interface VectorShardData {
  nodes: Record<string, [number, number]>; // id -> [e, n]
  edges: RawShardEdge[];
  contours: RawContourLine[];
  points: RawFeaturePoint[];
  lines: RawLinearFeature[];
}

export interface AlternativeRouteCandidate {
  id: string;
  label: string;
  geometry: [number, number][]; // WGS84 [lng, lat][]
  distanceKm: number;
  anchorWaypoints: [number, number][]; // WGS84 [lng, lat][] anchor points that reproduce this route
}

interface DecodedDtmTile {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

interface GraphAdjEntry {
  to: string;
  edgeIdx: number;
  forward: boolean;
  cost: number;
  len: number;
}

class HksarSpatialEngine {
  private index: ShardIndex | null = null;
  private indexPromise: Promise<ShardIndex> | null = null;

  private dtmSet = new Set<string>();
  private shardSet = new Set<string>();

  private dtmCache = new Map<string, DecodedDtmTile | null>();
  private dtmInflight = new Map<string, Promise<DecodedDtmTile | null>>();

  private loadedShards = new Set<string>();
  private shardInflight = new Map<string, Promise<void>>();

  // Unified in-memory spatial data across loaded 4km x 4km shards
  private nodes = new Map<string, [number, number]>();
  private edges: RawShardEdge[] = [];
  private virtualEdgeFlags: boolean[] = [];
  private segGrid = new Map<string, Array<{ edgeIdx: number; segIdx: number }>>();
  private bridgedDeadEnds = new Set<string>();
  private lastBridgedShardCount = 0;
  private edgeDedup = new Set<string>();
  private adj = new Map<string, GraphAdjEntry[]>();

  private contours: RawContourLine[] = [];
  private featurePoints: RawFeaturePoint[] = [];
  private linearFeatures: RawLinearFeature[] = [];

  async ensureIndex(): Promise<ShardIndex> {
    if (this.index) return this.index;
    if (!this.indexPromise) {
      this.indexPromise = fetch('./data/shards_index.json')
        .then((r) => {
          if (!r.ok) throw new Error('shards_index.json unavailable');
          return r.json() as Promise<ShardIndex>;
        })
        .then((idx) => {
          this.index = idx;
          this.dtmSet = new Set(idx.dtmTiles);
          this.shardSet = new Set(idx.vectorShards);
          return idx;
        })
        .catch(() => {
          const empty: ShardIndex = { dtmTiles: [], vectorShards: [] };
          this.index = empty;
          return empty;
        });
    }
    return this.indexPromise;
  }

  public hk80ToTileKey(e: number, n: number): { tx: number; ty: number; key: string } {
    const tx = Math.floor((e - HK80_TILE_ORIGIN_E) / HK80_TILE_SIZE_M);
    const ty = Math.floor((n - HK80_TILE_ORIGIN_N) / HK80_TILE_SIZE_M);
    return { tx, ty, key: `${tx}_${ty}` };
  }

  async ensureBboxLoaded(minE: number, minN: number, maxE: number, maxN: number): Promise<void> {
    await this.ensureIndex();
    const pad = 2600; // 2.6 km padding around bounding box for steep hill / trailhead detours
    const tx0 = Math.floor((minE - pad - HK80_TILE_ORIGIN_E) / HK80_TILE_SIZE_M);
    const tx1 = Math.floor((maxE + pad - HK80_TILE_ORIGIN_E) / HK80_TILE_SIZE_M);
    const ty0 = Math.floor((minN - pad - HK80_TILE_ORIGIN_N) / HK80_TILE_SIZE_M);
    const ty1 = Math.floor((maxN + pad - HK80_TILE_ORIGIN_N) / HK80_TILE_SIZE_M);

    const tasks: Promise<unknown>[] = [];
    for (let tx = tx0; tx <= tx1; tx++) {
      for (let ty = ty0; ty <= ty1; ty++) {
        const key = `${tx}_${ty}`;
        if (this.dtmSet.has(key)) {
          tasks.push(this.loadDtmTile(key));
        }
        if (this.shardSet.has(key)) {
          tasks.push(this.loadVectorShard(key));
        }
      }
    }
    await Promise.all(tasks);

    if (this.loadedShards.size !== this.lastBridgedShardCount) {
      this.bridgeCurbsideTrailheadGaps();
      this.lastBridgedShardCount = this.loadedShards.size;
    }
  }

  private async loadDtmTile(key: string): Promise<DecodedDtmTile | null> {
    if (this.dtmCache.has(key)) return this.dtmCache.get(key) ?? null;
    const inflight = this.dtmInflight.get(key);
    if (inflight) return inflight;

    const p = (async (): Promise<DecodedDtmTile | null> => {
      try {
        const resp = await fetch(`./data/dtm/${key}.png`);
        if (!resp.ok) {
          this.dtmCache.set(key, null);
          return null;
        }
        const blob = await resp.blob();
        const bmp = await createImageBitmap(blob);
        const canvas = document.createElement('canvas');
        canvas.width = bmp.width;
        canvas.height = bmp.height;
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;
        ctx.drawImage(bmp, 0, 0);
        const imgData = ctx.getImageData(0, 0, bmp.width, bmp.height);
        const decoded: DecodedDtmTile = {
          width: bmp.width,
          height: bmp.height,
          rgba: imgData.data,
        };
        this.dtmCache.set(key, decoded);
        return decoded;
      } catch {
        this.dtmCache.set(key, null);
        return null;
      } finally {
        this.dtmInflight.delete(key);
      }
    })();

    this.dtmInflight.set(key, p);
    return p;
  }

  private indexEdgeInSegGrid(edgeIdx: number, pts: [number, number][]): void {
    const CELL = 50;
    for (let si = 0; si < pts.length - 1; si++) {
      const ax = pts[si][0];
      const ay = pts[si][1];
      const bx = pts[si + 1][0];
      const by = pts[si + 1][1];
      const gx0 = Math.floor(Math.min(ax, bx) / CELL);
      const gx1 = Math.floor(Math.max(ax, bx) / CELL);
      const gy0 = Math.floor(Math.min(ay, by) / CELL);
      const gy1 = Math.floor(Math.max(ay, by) / CELL);
      for (let gx = gx0; gx <= gx1; gx++) {
        for (let gy = gy0; gy <= gy1; gy++) {
          const k = `${gx}_${gy}`;
          let bucket = this.segGrid.get(k);
          if (!bucket) {
            bucket = [];
            this.segGrid.set(k, bucket);
          }
          bucket.push({ edgeIdx, segIdx: si });
        }
      }
    }
  }

  private async loadVectorShard(key: string): Promise<void> {
    if (this.loadedShards.has(key)) return;
    const inflight = this.shardInflight.get(key);
    if (inflight) return inflight;

    const p = (async () => {
      try {
        const resp = await fetch(`./data/shards/${key}.json`);
        if (!resp.ok) return;
        const data = (await resp.json()) as VectorShardData;
        this.loadedShards.add(key);

        for (const [id, pt] of Object.entries(data.nodes || {})) {
          if (!this.nodes.has(id)) {
            this.nodes.set(id, pt);
          }
        }

        // Equal weight (1.0) across all walkable roads and mountain trails so true shortest distance wins
        for (const edge of data.edges || []) {
          const sig =
            edge.u < edge.v
              ? `${edge.u}|${edge.v}|${Math.round(edge.len)}`
              : `${edge.v}|${edge.u}|${Math.round(edge.len)}`;
          if (this.edgeDedup.has(sig)) continue;
          this.edgeDedup.add(sig);

          const edgeIdx = this.edges.length;
          this.edges.push(edge);
          this.virtualEdgeFlags.push(false);
          this.indexEdgeInSegGrid(edgeIdx, edge.pts);

          const cost = Math.max(0.5, edge.len);

          let listU = this.adj.get(edge.u);
          if (!listU) {
            listU = [];
            this.adj.set(edge.u, listU);
          }
          listU.push({ to: edge.v, edgeIdx, forward: true, cost, len: edge.len });

          let listV = this.adj.get(edge.v);
          if (!listV) {
            listV = [];
            this.adj.set(edge.v, listV);
          }
          listV.push({ to: edge.u, edgeIdx, forward: false, cost, len: edge.len });
        }

        for (const c of data.contours || []) {
          this.contours.push(c);
        }
        for (const fp of data.points || []) {
          this.featurePoints.push(fp);
        }
        for (const lf of data.lines || []) {
          this.linearFeatures.push(lf);
        }
      } catch {
        // ignore missing shard
      } finally {
        this.shardInflight.delete(key);
      }
    })();

    this.shardInflight.set(key, p);
    return p;
  }

  /**
   * Bridges curbside micro-gaps (<= 32m for trailheads meeting road centerlines, <= 14m for road micro-gaps)
   * by inserting exact-geometry virtual T-junction connector edges to both endpoints of the target edge.
   */
  private bridgeCurbsideTrailheadGaps(): void {
    const CELL = 50;
    const polyLen = (pts: [number, number][]) => {
      let d = 0;
      for (let i = 1; i < pts.length; i++) {
        d += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      }
      return d;
    };

    const candidateDeadEnds: Array<{ nid: string; incidentKind: RawShardEdge['kind'] }> = [];
    for (const [nid, nbs] of this.adj.entries()) {
      if (this.bridgedDeadEnds.has(nid)) continue;
      if (nbs.length === 1) {
        const incEdge = this.edges[nbs[0].edgeIdx];
        if (incEdge) {
          candidateDeadEnds.push({ nid, incidentKind: incEdge.kind });
        }
      }
    }

    for (const { nid, incidentKind } of candidateDeadEnds) {
      const pt = this.nodes.get(nid);
      if (!pt) continue;
      this.bridgedDeadEnds.add(nid);

      const [ex, ey] = pt;
      const gx0 = Math.floor(ex / CELL);
      const gy0 = Math.floor(ey / CELL);

      let best: {
        edgeIdx: number;
        segIdx: number;
        t: number;
        distM: number;
      } | null = null;
      let bestDistSq = 32 * 32;

      for (let gx = gx0 - 1; gx <= gx0 + 1; gx++) {
        for (let gy = gy0 - 1; gy <= gy0 + 1; gy++) {
          const bucket = this.segGrid.get(`${gx}_${gy}`);
          if (!bucket) continue;
          for (const { edgeIdx, segIdx } of bucket) {
            if (this.virtualEdgeFlags[edgeIdx]) continue;
            const ed = this.edges[edgeIdx];
            if (ed.u === nid || ed.v === nid) continue;
            const maxGap = incidentKind !== 'road' || ed.kind !== 'road' ? 32 : 14;
            const limitSq = Math.min(bestDistSq, maxGap * maxGap);

            const ax = ed.pts[segIdx][0];
            const ay = ed.pts[segIdx][1];
            const bx = ed.pts[segIdx + 1][0];
            const by = ed.pts[segIdx + 1][1];
            const vx = bx - ax;
            const vy = by - ay;
            const lenSq = vx * vx + vy * vy;
            const t =
              lenSq > 1e-6
                ? Math.max(0, Math.min(1, ((ex - ax) * vx + (ey - ay) * vy) / lenSq))
                : 0;
            const px = ax + t * vx;
            const py = ay + t * vy;
            const dSq = (ex - px) * (ex - px) + (ey - py) * (ey - py);
            if (dSq < limitSq) {
              bestDistSq = dSq;
              best = { edgeIdx, segIdx, t, distM: Math.sqrt(dSq) };
            }
          }
        }
      }

      if (!best) continue;
      const targetEdge = this.edges[best.edgeIdx];
      const sliceToU = this.sliceEdgePolyline(targetEdge.pts, best.segIdx, best.t, 0, 0);
      const sliceToV = this.sliceEdgePolyline(
        targetEdge.pts,
        best.segIdx,
        best.t,
        targetEdge.pts.length - 2,
        1
      );

      const addVirtualConnector = (goalNode: string, tailPts: [number, number][]) => {
        const pts: [number, number][] = [[ex, ey], ...tailPts];
        const len = Math.max(0.5, polyLen(pts));
        const vEdgeIdx = this.edges.length;
        this.edges.push({
          u: nid,
          v: goalNode,
          len,
          kind: 'trail',
          pts,
        });
        this.virtualEdgeFlags.push(true);

        let listA = this.adj.get(nid);
        if (!listA) {
          listA = [];
          this.adj.set(nid, listA);
        }
        listA.push({ to: goalNode, edgeIdx: vEdgeIdx, forward: true, cost: len, len });

        let listB = this.adj.get(goalNode);
        if (!listB) {
          listB = [];
          this.adj.set(goalNode, listB);
        }
        listB.push({ to: nid, edgeIdx: vEdgeIdx, forward: false, cost: len, len });
      };

      addVirtualConnector(targetEdge.u, sliceToU);
      addVirtualConnector(targetEdge.v, sliceToV);
    }
  }

  /**
   * Synchronously samples LandsD 5m DTM height (in meters above HKPD) at HK1980 [e, n]
   * using bilinear interpolation across the 5m Terrain-RGB grid.
   */
  public sampleElevationHk80Sync(e: number, n: number): number {
    const { tx, ty, key } = this.hk80ToTileKey(e, n);
    const tile = this.dtmCache.get(key);
    if (!tile) return 0;

    const tileWestE = HK80_TILE_ORIGIN_E + tx * HK80_TILE_SIZE_M;
    const tileNorthN = HK80_TILE_ORIGIN_N + (ty + 1) * HK80_TILE_SIZE_M;
    const cellM = HK80_TILE_SIZE_M / tile.width;

    const fx = Math.min(tile.width - 1.001, Math.max(0, (e - tileWestE) / cellM - 0.5));
    const fy = Math.min(tile.height - 1.001, Math.max(0, (tileNorthN - n) / cellM - 0.5));

    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const x1 = Math.min(tile.width - 1, x0 + 1);
    const y1 = Math.min(tile.height - 1, y0 + 1);
    const dx = fx - x0;
    const dy = fy - y0;

    const readPx = (px: number, py: number): number | null => {
      const idx = (py * tile.width + px) * 4;
      if (tile.rgba[idx + 3] === 0) return null;
      const encoded = (tile.rgba[idx] << 8) | tile.rgba[idx + 1];
      return encoded / 10 - 100;
    };

    const h00 = readPx(x0, y0);
    const h10 = readPx(x1, y0);
    const h01 = readPx(x0, y1);
    const h11 = readPx(x1, y1);

    if (h00 === null) return h10 ?? h01 ?? h11 ?? 0;
    const top = h00 * (1 - dx) + (h10 ?? h00) * dx;
    const bot = (h01 ?? h00) * (1 - dx) + (h11 ?? h00) * dx;
    return Math.max(0, Math.round((top * (1 - dy) + bot * dy) * 10) / 10);
  }

  public async sampleElevationLngLat(lng: number, lat: number): Promise<number> {
    const [e, n] = lngLatToHk80(lng, lat);
    await this.ensureBboxLoaded(e, n, e, n);
    return Math.round(this.sampleElevationHk80Sync(e, n));
  }

  /**
   * Projects HK80 point [e, n] onto the closest trail/road edge within maxSnapDistM (default 220m).
   */
  private findNearestEdgeProjection(
    e: number,
    n: number,
    maxSnapDistM = 300
  ): {
    edgeIdx: number;
    segIdx: number;
    t: number;
    projE: number;
    projN: number;
    distM: number;
  } | null {
    let best: {
      edgeIdx: number;
      segIdx: number;
      t: number;
      projE: number;
      projN: number;
      distM: number;
    } | null = null;
    let bestDistSq = maxSnapDistM * maxSnapDistM;

    for (let ei = 0; ei < this.edges.length; ei++) {
      if (this.virtualEdgeFlags[ei]) continue;
      const pts = this.edges[ei].pts;
      if (pts.length < 2) continue;
      const pFirst = pts[0];
      if (Math.abs(pFirst[0] - e) > 4500 || Math.abs(pFirst[1] - n) > 4500) continue;

      for (let si = 0; si < pts.length - 1; si++) {
        const ax = pts[si][0];
        const ay = pts[si][1];
        const bx = pts[si + 1][0];
        const by = pts[si + 1][1];
        const vx = bx - ax;
        const vy = by - ay;
        const lenSq = vx * vx + vy * vy;
        let t = 0;
        if (lenSq > 1e-6) {
          t = Math.max(0, Math.min(1, ((e - ax) * vx + (n - ay) * vy) / lenSq));
        }
        const px = ax + t * vx;
        const py = ay + t * vy;
        const dSq = (e - px) * (e - px) + (n - py) * (n - py);
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          best = {
            edgeIdx: ei,
            segIdx: si,
            t,
            projE: px,
            projN: py,
            distM: Math.sqrt(dSq),
          };
        }
      }
    }
    return best;
  }

  /**
   * Slices an edge polyline between two projections (or from projection to u/v endpoint).
   */
  private sliceEdgePolyline(
    pts: [number, number][],
    segA: number,
    tA: number,
    segB: number,
    tB: number
  ): [number, number][] {
    const ptAt = (seg: number, t: number): [number, number] => [
      pts[seg][0] + t * (pts[seg + 1][0] - pts[seg][0]),
      pts[seg][1] + t * (pts[seg + 1][1] - pts[seg][1]),
    ];

    const posA = segA + tA;
    const posB = segB + tB;
    if (Math.abs(posA - posB) < 1e-6) {
      return [ptAt(segA, tA)];
    }

    if (posA < posB) {
      const out: [number, number][] = [ptAt(segA, tA)];
      for (let i = segA + 1; i <= segB; i++) {
        out.push(pts[i]);
      }
      out.push(ptAt(segB, tB));
      return out;
    } else {
      const out: [number, number][] = [ptAt(segA, tA)];
      for (let i = segA; i > segB; i--) {
        out.push(pts[i]);
      }
      out.push(ptAt(segB, tB));
      return out;
    }
  }

  private async runPenaltyAStar(
    from: [number, number],
    to: [number, number],
    edgePenalties?: Map<number, number>
  ): Promise<{
    path: [number, number][];
    hk80Path: [number, number][];
    chainEdges: Array<{ edgeIdx: number; len: number }>;
    totalLenM: number;
    snapFallback: boolean;
  }> {
    const [e1, n1] = lngLatToHk80(from[0], from[1]);
    const [e2, n2] = lngLatToHk80(to[0], to[1]);
    await this.ensureBboxLoaded(
      Math.min(e1, e2),
      Math.min(n1, n2),
      Math.max(e1, e2),
      Math.max(n1, n2)
    );

    const polyLen = (pts: [number, number][]) => {
      let d = 0;
      for (let i = 1; i < pts.length; i++) {
        d += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      }
      return d;
    };

    const snapStart = this.findNearestEdgeProjection(e1, n1, 300);
    const snapEnd = this.findNearestEdgeProjection(e2, n2, 300);
    if (!snapStart || !snapEnd) {
      return {
        path: [from, to],
        hk80Path: [
          [e1, n1],
          [e2, n2],
        ],
        chainEdges: [],
        totalLenM: Math.hypot(e2 - e1, n2 - n1),
        snapFallback: true,
      };
    }

    if (snapStart.edgeIdx === snapEnd.edgeIdx && !edgePenalties) {
      const edge = this.edges[snapStart.edgeIdx];
      const sub = this.sliceEdgePolyline(
        edge.pts,
        snapStart.segIdx,
        snapStart.t,
        snapEnd.segIdx,
        snapEnd.t
      );
      const subLen = polyLen(sub);
      return {
        path: [from, ...sub.map((p) => hk80ToLngLat(p[0], p[1])), to],
        hk80Path: sub,
        chainEdges: [{ edgeIdx: snapStart.edgeIdx, len: subLen }],
        totalLenM: subLen,
        snapFallback: false,
      };
    }

    const startEdge = this.edges[snapStart.edgeIdx];
    const endEdge = this.edges[snapEnd.edgeIdx];

    const startPtsToU = this.sliceEdgePolyline(
      startEdge.pts,
      snapStart.segIdx,
      snapStart.t,
      0,
      0
    );
    const startPtsToV = this.sliceEdgePolyline(
      startEdge.pts,
      snapStart.segIdx,
      snapStart.t,
      startEdge.pts.length - 2,
      1
    );
    const endPtsFromU = this.sliceEdgePolyline(
      endEdge.pts,
      0,
      0,
      snapEnd.segIdx,
      snapEnd.t
    );
    const endPtsFromV = this.sliceEdgePolyline(
      endEdge.pts,
      endEdge.pts.length - 2,
      1,
      snapEnd.segIdx,
      snapEnd.t
    );

    const gScore = new Map<string, number>();
    const prev = new Map<string, { parent: string; edgeIdx: number; forward: boolean }>();

    const heap: Array<{ node: string; f: number }> = [];
    const pushHeap = (item: { node: string; f: number }) => {
      heap.push(item);
      let idx = heap.length - 1;
      while (idx > 0) {
        const p = (idx - 1) >> 1;
        if (heap[p].f <= heap[idx].f) break;
        [heap[p], heap[idx]] = [heap[idx], heap[p]];
        idx = p;
      }
    };
    const popHeap = () => {
      const top = heap[0];
      const last = heap.pop()!;
      if (heap.length > 0) {
        heap[0] = last;
        let idx = 0;
        while (true) {
          let smallest = idx;
          const l = idx * 2 + 1;
          const r = idx * 2 + 2;
          if (l < heap.length && heap[l].f < heap[smallest].f) smallest = l;
          if (r < heap.length && heap[r].f < heap[smallest].f) smallest = r;
          if (smallest === idx) break;
          [heap[idx], heap[smallest]] = [heap[smallest], heap[idx]];
          idx = smallest;
        }
      }
      return top;
    };

    const heuristic = (nodeId: string) => {
      const pt = this.nodes.get(nodeId);
      if (!pt) return 0;
      return Math.hypot(pt[0] - snapEnd.projE, pt[1] - snapEnd.projN);
    };

    const seedStart = (nodeId: string, initCost: number) => {
      const existing = gScore.get(nodeId);
      if (existing === undefined || initCost < existing) {
        gScore.set(nodeId, initCost);
        pushHeap({ node: nodeId, f: initCost + heuristic(nodeId) });
      }
    };

    const startMult = edgePenalties?.get(snapStart.edgeIdx) ?? 1.0;
    const lenStartU = polyLen(startPtsToU) * startMult;
    const lenStartV = polyLen(startPtsToV) * startMult;
    seedStart(startEdge.u, lenStartU);
    seedStart(startEdge.v, lenStartV);

    const endMult = edgePenalties?.get(snapEnd.edgeIdx) ?? 1.0;
    const lenEndU = polyLen(endPtsFromU) * endMult;
    const lenEndV = polyLen(endPtsFromV) * endMult;
    const goals = new Set([endEdge.u, endEdge.v]);
    const reachedGoals = new Set<string>();

    const directDist = Math.hypot(e2 - e1, n2 - n1);
    const maxSearchCost = Math.max(24000, directDist * (edgePenalties ? 28 : 14));
    let expansions = 0;

    while (heap.length > 0 && expansions < 95000) {
      const cur = popHeap();
      expansions++;
      const curG = gScore.get(cur.node) ?? Infinity;
      if (cur.f > maxSearchCost) break;
      if (cur.f > curG + heuristic(cur.node) + 1) continue;

      if (goals.has(cur.node)) {
        reachedGoals.add(cur.node);
        if (reachedGoals.size === goals.size) break;
      }

      const neighbors = this.adj.get(cur.node);
      if (!neighbors) continue;
      for (const nb of neighbors) {
        const mult = edgePenalties?.get(nb.edgeIdx) ?? 1.0;
        const tentative = curG + nb.cost * mult;
        if (tentative < (gScore.get(nb.to) ?? Infinity)) {
          gScore.set(nb.to, tentative);
          prev.set(nb.to, { parent: cur.node, edgeIdx: nb.edgeIdx, forward: nb.forward });
          pushHeap({ node: nb.to, f: tentative + heuristic(nb.to) });
        }
      }
    }

    const totalU = (gScore.get(endEdge.u) ?? Infinity) + lenEndU;
    const totalV = (gScore.get(endEdge.v) ?? Infinity) + lenEndV;
    if (!Number.isFinite(totalU) && !Number.isFinite(totalV)) {
      return {
        path: [from, to],
        hk80Path: [
          [e1, n1],
          [e2, n2],
        ],
        chainEdges: [],
        totalLenM: directDist,
        snapFallback: true,
      };
    }

    const bestGoal = totalU <= totalV ? endEdge.u : endEdge.v;
    const endTail = bestGoal === endEdge.u ? endPtsFromU : endPtsFromV;

    const rawChain: Array<{ edgeIdx: number; forward: boolean; len: number }> = [];
    let cursor = bestGoal;
    let safety = 0;
    while (prev.has(cursor) && safety < 10000) {
      safety++;
      const step = prev.get(cursor)!;
      rawChain.push({
        edgeIdx: step.edgeIdx,
        forward: step.forward,
        len: this.edges[step.edgeIdx]?.len ?? 1,
      });
      cursor = step.parent;
    }
    rawChain.reverse();

    const startLead = cursor === startEdge.u ? startPtsToU : startPtsToV;
    const hk80Path: [number, number][] = [...startLead];

    for (const step of rawChain) {
      const ePts = this.edges[step.edgeIdx].pts;
      const ordered = step.forward ? ePts : [...ePts].reverse();
      for (let i = 1; i < ordered.length; i++) {
        hk80Path.push(ordered[i]);
      }
    }
    for (let i = 1; i < endTail.length; i++) {
      hk80Path.push(endTail[i]);
    }

    const wgsPath: [number, number][] = [from];
    for (const pt of hk80Path) {
      wgsPath.push(hk80ToLngLat(pt[0], pt[1]));
    }
    wgsPath.push(to);

    return {
      path: wgsPath,
      hk80Path,
      chainEdges: rawChain.map((c) => ({ edgeIdx: c.edgeIdx, len: c.len })),
      totalLenM: polyLen(hk80Path),
      snapFallback: false,
    };
  }

  /**
   * Routes a single sub-segment from [lng1, lat1] to [lng2, lat2] using equal-weight A* Snap-to-Trail/Road,
   * returning both the geometry and whether auto-snap had to fall back to a straight line.
   */
  public async routeSegmentWithStatus(
    from: [number, number],
    to: [number, number],
    snapToTrail: boolean
  ): Promise<{ path: [number, number][]; snapFallback: boolean }> {
    if (!snapToTrail) {
      return { path: [from, to], snapFallback: false };
    }
    const res = await this.runPenaltyAStar(from, to);
    return { path: res.path, snapFallback: res.snapFallback };
  }

  public async routeSegment(
    from: [number, number],
    to: [number, number],
    snapToTrail: boolean
  ): Promise<[number, number][]> {
    const res = await this.routeSegmentWithStatus(from, to, snapToTrail);
    return res.path;
  }

  /**
   * Computes up to 3 genuinely distinct alternative walking/trail candidate routes between `from` and `to`
   * so mobile & desktop users can tap a grey candidate route to reroute in 1 touch without placing waypoints.
   */
  public async findAlternativeRoutes(
    from: [number, number],
    to: [number, number],
    currentGeometryWgs84: [number, number][],
    hasExistingWaypoints: boolean
  ): Promise<AlternativeRouteCandidate[]> {
    const p0 = await this.runPenaltyAStar(from, to);
    if (p0.snapFallback || p0.hk80Path.length < 2) {
      return [];
    }

    const ptToPolyDist = (pt: [number, number], poly: [number, number][]): number => {
      let bestSq = Infinity;
      for (let i = 0; i < poly.length - 1; i++) {
        const ax = poly[i][0];
        const ay = poly[i][1];
        const bx = poly[i + 1][0];
        const by = poly[i + 1][1];
        const vx = bx - ax;
        const vy = by - ay;
        const l2 = vx * vx + vy * vy;
        const t =
          l2 > 1e-4 ? Math.max(0, Math.min(1, ((pt[0] - ax) * vx + (pt[1] - ay) * vy) / l2)) : 0;
        const dx = pt[0] - (ax + t * vx);
        const dy = pt[1] - (ay + t * vy);
        const dSq = dx * dx + dy * dy;
        if (dSq < bestSq) bestSq = dSq;
      }
      return Math.sqrt(bestSq);
    };

    const isGeometricallyDistinct = (
      candHk80: [number, number][],
      refs: [number, number][][]
    ): boolean => {
      for (const ref of refs) {
        if (ref.length < 2) continue;
        let divergentLen = 0;
        let totalLen = 0;
        let maxSep = 0;
        for (let i = 1; i < candHk80.length; i++) {
          const segL = Math.hypot(
            candHk80[i][0] - candHk80[i - 1][0],
            candHk80[i][1] - candHk80[i - 1][1]
          );
          totalLen += segL;
          const mid: [number, number] = [
            (candHk80[i][0] + candHk80[i - 1][0]) / 2,
            (candHk80[i][1] + candHk80[i - 1][1]) / 2,
          ];
          const sep = ptToPolyDist(mid, ref);
          if (sep > maxSep) maxSep = sep;
          if (sep > 34) divergentLen += segL;
        }
        if (maxSep < 52 || divergentLen / Math.max(1, totalLen) < 0.18) {
          return false;
        }
      }
      return true;
    };

    const extractAnchorWaypoints = (
      candHk80: [number, number][],
      baseHk80: [number, number][]
    ): [number, number][] => {
      const divergentPts: [number, number][] = [];
      for (let i = 1; i < candHk80.length - 1; i++) {
        if (ptToPolyDist(candHk80[i], baseHk80) > 26) {
          divergentPts.push(candHk80[i]);
        }
      }
      const pool = divergentPts.length >= 3 ? divergentPts : candHk80;
      if (pool.length === 0) return [];

      let divLen = 0;
      for (let i = 1; i < pool.length; i++) {
        divLen += Math.hypot(pool[i][0] - pool[i - 1][0], pool[i][1] - pool[i - 1][1]);
      }

      const fractions =
        divLen > 1600 ? [0.22, 0.5, 0.78] : divLen > 420 ? [0.32, 0.68] : [0.5];
      const anchors: [number, number][] = [];
      for (const f of fractions) {
        const idx = Math.min(pool.length - 1, Math.max(0, Math.floor(pool.length * f)));
        anchors.push(hk80ToLngLat(pool[idx][0], pool[idx][1]));
      }
      return anchors;
    };

    const curHk80 =
      currentGeometryWgs84.length >= 2
        ? currentGeometryWgs84.map(([lng, lat]) => lngLatToHk80(lng, lat))
        : p0.hk80Path;

    const acceptedRefs: [number, number][][] = [curHk80];
    const results: AlternativeRouteCandidate[] = [];

    // If the leg currently has detour waypoints, offer the clean 0-waypoint shortest route first if distinct!
    if (hasExistingWaypoints && isGeometricallyDistinct(p0.hk80Path, acceptedRefs)) {
      acceptedRefs.push(p0.hk80Path);
      results.push({
        id: 'alt-shortest',
        label: '最短原線',
        geometry: p0.path,
        distanceKm: Math.round((p0.totalLenM / 1000) * 100) / 100,
        anchorWaypoints: [],
      });
    } else if (!hasExistingWaypoints) {
      acceptedRefs.push(p0.hk80Path);
    }

    const penalties = new Map<number, number>();
    const discoveredChains: Array<Array<{ edgeIdx: number; len: number }>> = [p0.chainEdges];
    const labels = ['路線 B', '路線 C', '路線 D'];

    for (const mult of [2.5, 3.5, 5.0, 7.0]) {
      if (results.length >= 3) break;
      const latestChain = discoveredChains[discoveredChains.length - 1];
      const chainTotal = latestChain.reduce((acc, c) => acc + c.len, 0);
      let acc = 0;
      for (const step of latestChain) {
        if (chainTotal * 0.08 <= acc && acc <= chainTotal * 0.92) {
          penalties.set(step.edgeIdx, Math.max(penalties.get(step.edgeIdx) ?? 1.0, mult));
        }
        acc += step.len;
      }

      const cand = await this.runPenaltyAStar(from, to, penalties);
      if (cand.snapFallback || cand.totalLenM > Math.max(p0.totalLenM * 2.5, p0.totalLenM + 2200)) {
        continue;
      }
      discoveredChains.push(cand.chainEdges);

      if (isGeometricallyDistinct(cand.hk80Path, acceptedRefs)) {
        acceptedRefs.push(cand.hk80Path);
        const label = labels[results.length] || `替代 ${results.length + 1}`;
        results.push({
          id: `alt-${results.length + 1}`,
          label,
          geometry: cand.path,
          distanceKm: Math.round((cand.totalLenM / 1000) * 100) / 100,
          anchorWaypoints: extractAnchorWaypoints(cand.hk80Path, p0.hk80Path),
        });
      }
    }

    return results;
  }

  /**
   * Intersects a leg's WGS84 polyline with iB20000 20m vector contour lines and samples
   * LandsD 5m DTM to compute exact Scout contour-crossing counts and elevation profile samples.
   */
  public async analyzeLegContoursAndProfile(
    geometryWgs84: [number, number][],
    startElevM: number,
    endElevM: number,
    startDistKm: number,
    fromCpLabel: string,
    fromCpId: string
  ): Promise<{
    contoursUp: number;
    contoursDown: number;
    contourSequence: number[];
    profileSamples: ProfileSample[];
  }> {
    if (geometryWgs84.length < 2) {
      return { contoursUp: 0, contoursDown: 0, contourSequence: [], profileSamples: [] };
    }

    const ptsHk80 = geometryWgs84.map(([lng, lat]) => lngLatToHk80(lng, lat));
    let minE = Infinity,
      minN = Infinity,
      maxE = -Infinity,
      maxN = -Infinity;
    for (const [e, n] of ptsHk80) {
      if (e < minE) minE = e;
      if (n < minN) minN = n;
      if (e > maxE) maxE = e;
      if (n > maxN) maxN = n;
    }

    await this.ensureBboxLoaded(minE, minN, maxE, maxN);

    // Cumulative distances along the leg in meters
    const cumM: number[] = [0];
    for (let i = 1; i < ptsHk80.length; i++) {
      const segD = Math.hypot(
        ptsHk80[i][0] - ptsHk80[i - 1][0],
        ptsHk80[i][1] - ptsHk80[i - 1][1]
      );
      cumM.push(cumM[i - 1] + segD);
    }
    const totalM = cumM[cumM.length - 1];

    // Index route segments into 200m grid buckets for fast contour intersection
    const CELL = 200;
    const routeBuckets = new Map<string, number[]>();
    for (let i = 0; i < ptsHk80.length - 1; i++) {
      const ax = ptsHk80[i][0],
        ay = ptsHk80[i][1];
      const bx = ptsHk80[i + 1][0],
        by = ptsHk80[i + 1][1];
      const gx0 = Math.floor(Math.min(ax, bx) / CELL);
      const gx1 = Math.floor(Math.max(ax, bx) / CELL);
      const gy0 = Math.floor(Math.min(ay, by) / CELL);
      const gy1 = Math.floor(Math.max(ay, by) / CELL);
      for (let gx = gx0; gx <= gx1; gx++) {
        for (let gy = gy0; gy <= gy1; gy++) {
          const k = `${gx}_${gy}`;
          let arr = routeBuckets.get(k);
          if (!arr) {
            arr = [];
            routeBuckets.set(k, arr);
          }
          arr.push(i);
        }
      }
    }

    const crossings: Array<{ sM: number; elev: number }> = [];

    const segIntersectT = (
      ax: number,
      ay: number,
      bx: number,
      by: number,
      cx: number,
      cy: number,
      dx: number,
      dy: number
    ): number | null => {
      const rX = bx - ax,
        rY = by - ay;
      const sX = dx - cx,
        sY = dy - cy;
      const denom = rX * sY - rY * sX;
      if (Math.abs(denom) < 1e-9) return null;
      const qpX = cx - ax,
        qpY = cy - ay;
      const t = (qpX * sY - qpY * sX) / denom;
      const u = (qpX * rY - qpY * rX) / denom;
      if (t >= 0 && t <= 1 && u >= 0 && u <= 1) {
        return t;
      }
      return null;
    };

    // Intersect with iB20000 20m vector contour lines
    for (const contour of this.contours) {
      const cPts = contour.pts;
      if (cPts.length < 2) continue;
      // Quick coarse reject
      if (
        Math.abs(cPts[0][0] - (minE + maxE) / 2) > (maxE - minE) / 2 + 4500 ||
        Math.abs(cPts[0][1] - (minN + maxN) / 2) > (maxN - minN) / 2 + 4500
      ) {
        continue;
      }

      for (let j = 0; j < cPts.length - 1; j++) {
        const cx = cPts[j][0],
          cy = cPts[j][1];
        const dx = cPts[j + 1][0],
          dy = cPts[j + 1][1];
        if (
          Math.max(cx, dx) < minE - 5 ||
          Math.min(cx, dx) > maxE + 5 ||
          Math.max(cy, dy) < minN - 5 ||
          Math.min(cy, dy) > maxN + 5
        ) {
          continue;
        }
        const gx0 = Math.floor(Math.min(cx, dx) / CELL);
        const gx1 = Math.floor(Math.max(cx, dx) / CELL);
        const gy0 = Math.floor(Math.min(cy, dy) / CELL);
        const gy1 = Math.floor(Math.max(cy, dy) / CELL);

        const tested = new Set<number>();
        for (let gx = gx0; gx <= gx1; gx++) {
          for (let gy = gy0; gy <= gy1; gy++) {
            const cands = routeBuckets.get(`${gx}_${gy}`);
            if (!cands) continue;
            for (const ri of cands) {
              if (tested.has(ri)) continue;
              tested.add(ri);
              const t = segIntersectT(
                ptsHk80[ri][0],
                ptsHk80[ri][1],
                ptsHk80[ri + 1][0],
                ptsHk80[ri + 1][1],
                cx,
                cy,
                dx,
                dy
              );
              if (t !== null) {
                const sM = cumM[ri] + t * (cumM[ri + 1] - cumM[ri]);
                crossings.push({ sM, elev: contour.elev });
              }
            }
          }
        }
      }
    }

    crossings.sort((a, b) => a.sM - b.sM);

    // Deduplicate micro-grazings within 4m at the exact same contour elevation
    const cleanCrossings: Array<{ sM: number; elev: number }> = [];
    for (const cr of crossings) {
      const last = cleanCrossings[cleanCrossings.length - 1];
      if (last && last.elev === cr.elev && Math.abs(cr.sM - last.sM) < 4.0) {
        continue;
      }
      cleanCrossings.push(cr);
    }

    // Fallback if vector contours weren't present in an offshore/edge shard: derive 20m crossings from 5m DTM
    if (cleanCrossings.length === 0 && totalM > 10 && this.contours.length === 0) {
      let prevH = startElevM;
      const stepM = 15;
      for (let s = stepM; s < totalM; s += stepM) {
        const pt = this.interpolateAlongPolyline(ptsHk80, cumM, s);
        const h = this.sampleElevationHk80Sync(pt[0], pt[1]);
        const b0 = Math.floor(prevH / 20);
        const b1 = Math.floor(h / 20);
        if (b1 > b0) {
          for (let b = b0 + 1; b <= b1; b++) cleanCrossings.push({ sM: s, elev: b * 20 });
        } else if (b1 < b0) {
          for (let b = b0; b > b1; b--) cleanCrossings.push({ sM: s, elev: b * 20 });
        }
        prevH = h;
      }
    }

    // Also include start/end anchor bands if startElevM -> first contour or last contour -> endElevM crosses a 20m boundary?
    // Wait: every physical 20m contour line between SP and CP IS already in cleanCrossings!
    // Apply exact Scout rule: count net changes in 20m contour elevation between consecutive crossings
    // (e.g., 100 -> 120 = +1 up, 120 -> 120 = 0, 120 -> 100 = +1 down).
    let contoursUp = 0;
    let contoursDown = 0;
    const contourSequence = cleanCrossings.map((c) => c.elev);

    if (cleanCrossings.length >= 2) {
      for (let i = 1; i < cleanCrossings.length; i++) {
        const diff = cleanCrossings[i].elev - cleanCrossings[i - 1].elev;
        if (diff > 0) {
          contoursUp += Math.max(1, Math.round(diff / 20));
        } else if (diff < 0) {
          contoursDown += Math.max(1, Math.round(-diff / 20));
        }
      }
    } else if (cleanCrossings.length === 1) {
      // Single 20m contour crossed between two CPs: compare startElevM & endElevM to determine direction!
      if (endElevM > startElevM + 2) {
        contoursUp = 1;
      } else if (startElevM > endElevM + 2) {
        contoursDown = 1;
      }
    }

    // Build rich elevation profile samples for the 1:20,000 縱切面圖
    const samples: ProfileSample[] = [
      {
        distKm: startDistKm,
        elevM: startElevM,
        kind: 'cp',
        cpLabel: fromCpLabel,
        cpId: fromCpId,
      },
    ];

    for (const cr of cleanCrossings) {
      if (cr.sM > 2 && cr.sM < totalM - 2) {
        samples.push({
          distKm: startDistKm + cr.sM / 1000,
          elevM: cr.elev,
          kind: 'contour',
        });
      }
    }

    // Add 30m DTM samples to render true hilltop crests & valley saddles between identical 20m contours
    const sampleStep = 30;
    for (let s = sampleStep; s < totalM - 5; s += sampleStep) {
      // Skip if right on top of an exact 20m contour crossing
      const nearContour = cleanCrossings.some((c) => Math.abs(c.sM - s) < 10);
      if (nearContour) continue;
      const pt = this.interpolateAlongPolyline(ptsHk80, cumM, s);
      const h = this.sampleElevationHk80Sync(pt[0], pt[1]);
      if (h > 0) {
        samples.push({
          distKm: startDistKm + s / 1000,
          elevM: Math.round(h),
          kind: 'terrain',
        });
      }
    }

    samples.sort((a, b) => a.distKm - b.distKm);

    return {
      contoursUp,
      contoursDown,
      contourSequence,
      profileSamples: samples,
    };
  }

  private interpolateAlongPolyline(
    pts: [number, number][],
    cumM: number[],
    targetM: number
  ): [number, number] {
    if (targetM <= 0) return pts[0];
    const lastIdx = cumM.length - 1;
    if (targetM >= cumM[lastIdx]) return pts[lastIdx];
    let lo = 0,
      hi = lastIdx;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (cumM[mid] <= targetM) lo = mid;
      else hi = mid;
    }
    const span = cumM[hi] - cumM[lo] || 1;
    const t = (targetM - cumM[lo]) / span;
    return [
      pts[lo][0] + t * (pts[hi][0] - pts[lo][0]),
      pts[lo][1] + t * (pts[hi][1] - pts[lo][1]),
    ];
  }

  /**
   * Detects neighboring Scout map features (e.g. 三叉路口, 公路小徑交界, 小徑溪澗交界, 三角網測站)
   * within ~30m of a Checkpoint to display as clickable 描述 suggestion chips.
   */
  public async detectNearbyScoutFeatures(lng: number, lat: number): Promise<string[]> {
    const [e, n] = lngLatToHk80(lng, lat);
    await this.ensureBboxLoaded(e, n, e, n);

    const chips: string[] = [];
    const addChip = (tag: string) => {
      if (!chips.includes(tag)) chips.push(tag);
    };

    // 1. Routing graph node degree & road-vs-trail topology within 28m
    let bestNodeId: string | null = null;
    let bestNodeDist = 28;
    for (const [nid, pt] of this.nodes) {
      if (Math.abs(pt[0] - e) > 28 || Math.abs(pt[1] - n) > 28) continue;
      const d = Math.hypot(pt[0] - e, pt[1] - n);
      if (d < bestNodeDist) {
        bestNodeDist = d;
        bestNodeId = nid;
      }
    }

    let nearTrail = false;
    let nearRoad = false;

    if (bestNodeId) {
      const inc = this.adj.get(bestNodeId) || [];
      const deg = inc.length;
      const kinds = new Set(inc.map((x) => this.edges[x.edgeIdx].kind));
      const hasRoad = kinds.has('road');
      const hasFoot = kinds.has('trail') || kinds.has('ped') || kinds.has('osm');
      if (hasRoad) nearRoad = true;
      if (hasFoot) nearTrail = true;

      if (hasRoad && hasFoot) {
        addChip('公路小徑交界');
      }
      if (deg >= 4) {
        addChip('十字路口');
      } else if (deg === 3) {
        addChip(hasRoad && !hasFoot ? '三岔車路口' : '三叉路口');
      } else if (deg === 1 && hasFoot) {
        addChip('小徑盡頭');
      }
    }

    // Also check proximity to road/trail edges even if not directly at a vertex
    const distToPolyline = (pts: [number, number][]): number => {
      let minD = Infinity;
      for (let i = 0; i < pts.length - 1; i++) {
        const ax = pts[i][0],
          ay = pts[i][1];
        if (Math.abs(ax - e) > 500 || Math.abs(ay - n) > 500) continue;
        const bx = pts[i + 1][0],
          by = pts[i + 1][1];
        const vx = bx - ax,
          vy = by - ay;
        const l2 = vx * vx + vy * vy;
        const t = l2 > 1e-6 ? Math.max(0, Math.min(1, ((e - ax) * vx + (n - ay) * vy) / l2)) : 0;
        const d = Math.hypot(e - (ax + t * vx), n - (ay + t * vy));
        if (d < minD) minD = d;
      }
      return minD;
    };

    if (!nearTrail) {
      const snap = this.findNearestEdgeProjection(e, n, 25);
      if (snap && this.edges[snap.edgeIdx].kind !== 'road') nearTrail = true;
      if (snap && this.edges[snap.edgeIdx].kind === 'road') nearRoad = true;
    }

    // 2. Linear topographic features (streams, catchwaters, roads) within 26m
    for (const lf of this.linearFeatures) {
      if (Math.abs(lf.pts[0][0] - e) > 4500 || Math.abs(lf.pts[0][1] - n) > 4500) continue;
      const d = distToPolyline(lf.pts);
      if (d <= 26) {
        if (lf.kind === 'stream') {
          addChip(nearTrail ? '小徑溪澗交界' : '溪澗旁');
        } else if (lf.kind === 'catchwater') {
          addChip(nearTrail ? '引水道小徑交界' : '引水道');
        } else if (lf.kind === 'road') {
          nearRoad = true;
          if (nearTrail) addChip('公路小徑交界');
        }
      }
    }
    if (nearRoad && nearTrail) {
      addChip('公路小徑交界');
    } else if (nearRoad) {
      addChip('車路旁');
    }

    // 3. Point topographic landmarks within 38m
    for (const fp of this.featurePoints) {
      if (Math.abs(fp.e - e) > 40 || Math.abs(fp.n - n) > 40) continue;
      const d = Math.hypot(fp.e - e, fp.n - n);
      if (d <= 38) {
        switch (fp.kind) {
          case 'trig':
            addChip(fp.label ? `三角網測站 (${fp.label}m)` : '三角網測站');
            break;
          case 'spot_height':
            addChip(fp.label ? `高程點 (${fp.label}m)` : '高程點');
            break;
          case 'distance_post':
            addChip(fp.label ? `標距柱 ${fp.label}` : '標距柱');
            break;
          case 'pavilion':
            addChip('涼亭');
            break;
          case 'campsite':
            addChip('營地');
            break;
          case 'bbq':
            addChip('燒烤場');
            break;
          case 'bridge':
            addChip('橋樑');
            break;
        }
      }
    }

    // 4. Landform classification from 5m DTM ring (r = 45m)
    const hCenter = this.sampleElevationHk80Sync(e, n);
    if (hCenter > 15) {
      const r = 45;
      const hN = this.sampleElevationHk80Sync(e, n + r);
      const hS = this.sampleElevationHk80Sync(e, n - r);
      const hE = this.sampleElevationHk80Sync(e + r, n);
      const hW = this.sampleElevationHk80Sync(e - r, n);
      const hNE = this.sampleElevationHk80Sync(e + r * 0.7, n + r * 0.7);
      const hSW = this.sampleElevationHk80Sync(e - r * 0.7, n - r * 0.7);
      const hNW = this.sampleElevationHk80Sync(e - r * 0.7, n + r * 0.7);
      const hSE = this.sampleElevationHk80Sync(e + r * 0.7, n - r * 0.7);
      const ring = [hN, hS, hE, hW, hNE, hSW, hNW, hSE];

      if (ring.every((h) => hCenter >= h + 3.5)) {
        addChip('山頂');
      } else if (
        (hN > hCenter + 3 && hS > hCenter + 3 && hE < hCenter - 3 && hW < hCenter - 3) ||
        (hE > hCenter + 3 && hW > hCenter + 3 && hN < hCenter - 3 && hS < hCenter - 3) ||
        (hNE > hCenter + 3 && hSW > hCenter + 3 && hNW < hCenter - 3 && hSE < hCenter - 3) ||
        (hNW > hCenter + 3 && hSE > hCenter + 3 && hNE < hCenter - 3 && hSW < hCenter - 3)
      ) {
        addChip('山坳');
      } else if (ring.filter((h) => hCenter >= h + 4).length >= 5) {
        addChip('山咀');
      }
    }

    // Always offer a couple of standard Scout fallback tags at the end if in open terrain
    for (const fallback of ['三叉路口', '公路小徑交界', '小徑轉彎處']) {
      if (chips.length < 4) addChip(fallback);
    }

    return chips.slice(0, 6);
  }
}

export const spatialEngine = new HksarSpatialEngine();
