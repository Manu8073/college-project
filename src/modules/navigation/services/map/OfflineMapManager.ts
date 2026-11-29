import NetInfo from '@react-native-community/netinfo';
import * as RNFS from '@dr.pogodin/react-native-fs';
import { NativeModules } from 'react-native';
import { OfflineManager, type OfflinePack } from '@maplibre/maplibre-react-native';
import type { OfflineMapStatus } from '../../types/navigation.types';
import { KARWAR_BOUNDS } from '../../utils/geoUtils';

export const OSM_STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';

const KARWAR_DIR = `${RNFS.DocumentDirectoryPath}/karwar_offline`;
export const KARWAR_GRAPH_PATH = `${KARWAR_DIR}/karwar_graph.json`;
export const KARWAR_POIS_PATH = `${KARWAR_DIR}/karwar_pois.json`;
export const KARWAR_MANIFEST_PATH = `${KARWAR_DIR}/karwar_manifest.json`;

const KARWAR_PACK_NAME = 'karwar_offline_v1';
const MIN_REQUIRED_FREE_BYTES = 150 * 1024 * 1024; // 150 MB safety margin

const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

const OVERPASS_KARWAR_QUERY = `
[out:json][timeout:60];
(
  way["highway"~"^(footway|pedestrian|path|steps|living_street|residential|unclassified|service|tertiary|secondary|primary)$"](14.75,74.08,14.86,74.18);
  node["name"](14.75,74.08,14.86,74.18);
  way["name"](14.75,74.08,14.86,74.18);
);
out body;
>;
out skel qt;
`.trim();

interface OverpassElement {
  type: 'node' | 'way';
  id: number;
  lat?: number;
  lon?: number;
  nodes?: number[];
  tags?: Record<string, string>;
}

export interface KarwarPoi {
  id: string;
  name: string;
  category: string;
  latitude: number;
  longitude: number;
}

type StatusListener = (status: OfflineMapStatus) => void;

/**
 * Manages automatic first-time download, local storage, verification, and retry
 * of the Karwar offline map tiles, pedestrian routing graph, and POI search index.
 */
class OfflineMapManagerImpl {
  private status: OfflineMapStatus = {
    isKarwarReady: false,
    isDownloading: false,
    downloadProgressPercent: 0,
    errorMessage: null,
  };
  private listeners = new Set<StatusListener>();
  private netInfoUnsubscribe: (() => void) | null = null;

  getStatus(): OfflineMapStatus {
    return this.status;
  }

  subscribe(listener: StatusListener): () => void {
    this.listeners.add(listener);
    listener(this.status);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(partial: Partial<OfflineMapStatus>): void {
    this.status = { ...this.status, ...partial };
    this.listeners.forEach(fn => fn(this.status));
  }

  /**
   * Checks local verification state on startup; if not ready and online,
   * automatically begins the Karwar download. If offline, listens for internet
   * restoration to start automatically.
   */
  async initialize(): Promise<void> {
    const verified = await this.verifyExistingData();
    if (verified) {
      this.emit({
        isKarwarReady: true,
        isDownloading: false,
        downloadProgressPercent: 100,
        errorMessage: null,
      });
      return;
    }

    const netState = await NetInfo.fetch();
    if (netState.isConnected && netState.isInternetReachable !== false) {
      await this.startDownload();
    } else {
      this.emit({
        isKarwarReady: false,
        isDownloading: false,
        downloadProgressPercent: 0,
        errorMessage:
          'Karwar offline map is not downloaded. Connect to the internet to download automatically.',
      });
      this.watchForInternetRestoration();
    }
  }

  private watchForInternetRestoration(): void {
    if (this.netInfoUnsubscribe) {
      return;
    }
    this.netInfoUnsubscribe = NetInfo.addEventListener(state => {
      if (
        state.isConnected &&
        state.isInternetReachable !== false &&
        !this.status.isKarwarReady &&
        !this.status.isDownloading
      ) {
        this.netInfoUnsubscribe?.();
        this.netInfoUnsubscribe = null;
        this.startDownload();
      }
    });
  }

  async verifyExistingData(): Promise<boolean> {
    try {
      const [graphExists, poisExists, manifestExists] = await Promise.all([
        RNFS.exists(KARWAR_GRAPH_PATH),
        RNFS.exists(KARWAR_POIS_PATH),
        RNFS.exists(KARWAR_MANIFEST_PATH),
      ]);
      if (!graphExists || !poisExists || !manifestExists) {
        return false;
      }

      const verifyRes = await NativeModules.OfflineRouting.verifyGraphFile(
        KARWAR_GRAPH_PATH,
      );
      if (!verifyRes?.valid || verifyRes.nodeCount < 100) {
        return false;
      }

      const packs = await OfflineManager.getPacks();
      const karwarPack = packs.find(
        p => p.metadata?.name === KARWAR_PACK_NAME,
      );
      if (!karwarPack) {
        return false;
      }
      const packStatus = await karwarPack.status();
      return packStatus.state === 'complete';
    } catch {
      return false;
    }
  }

  async startDownload(): Promise<void> {
    if (this.status.isDownloading) {
      return;
    }

    const netState = await NetInfo.fetch();
    if (!netState.isConnected || netState.isInternetReachable === false) {
      this.emit({
        isDownloading: false,
        errorMessage: 'No internet connection. Waiting for network to download Karwar map.',
      });
      this.watchForInternetRestoration();
      return;
    }

    try {
      const fsInfo = await RNFS.getFSInfo();
      if (fsInfo.freeSpace < MIN_REQUIRED_FREE_BYTES) {
        this.emit({
          isDownloading: false,
          errorMessage:
            'Insufficient storage space. At least 150 MB free space is required for Karwar offline data.',
        });
        return;
      }

      this.emit({
        isKarwarReady: false,
        isDownloading: true,
        downloadProgressPercent: 5,
        errorMessage: null,
      });

      await RNFS.mkdir(KARWAR_DIR);

      // Step 1: Download & build Karwar OSM pedestrian routing graph + POIs (0 -> 40%)
      await this.downloadAndSaveKarwarOsmData();
      this.emit({ downloadProgressPercent: 40 });

      // Step 2: Download MapLibre vector tile pack for Karwar (40 -> 95%)
      await this.downloadMapLibrePack();
      this.emit({ downloadProgressPercent: 95 });

      // Step 3: Verify everything before marking ready
      const ok = await this.verifyExistingData();
      if (!ok) {
        throw new Error('Downloaded Karwar data failed integrity verification.');
      }

      this.emit({
        isKarwarReady: true,
        isDownloading: false,
        downloadProgressPercent: 100,
        errorMessage: null,
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Karwar offline download failed.';
      await this.cleanupPartialFiles();
      this.emit({
        isKarwarReady: false,
        isDownloading: false,
        downloadProgressPercent: 0,
        errorMessage: message,
      });
    }
  }

  private async downloadAndSaveKarwarOsmData(): Promise<void> {
    let rawJson: { elements?: OverpassElement[] } | null = null;
    let lastError: Error | null = null;

    for (const endpoint of OVERPASS_ENDPOINTS) {
      try {
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: `data=${encodeURIComponent(OVERPASS_KARWAR_QUERY)}`,
        });
        if (!response.ok) {
          throw new Error(`Overpass HTTP ${response.status}`);
        }
        rawJson = await response.json();
        if (rawJson?.elements && rawJson.elements.length > 0) {
          break;
        }
      } catch (e) {
        lastError = e instanceof Error ? e : new Error('Overpass request failed');
      }
    }

    if (!rawJson?.elements || rawJson.elements.length === 0) {
      throw lastError ?? new Error('Could not download Karwar OSM pedestrian data.');
    }

    const nodes: Record<string, [number, number]> = {};
    const ways: Array<{ name: string; highway: string; nodes: number[] }> = [];
    const pois: KarwarPoi[] = [];
    const seenPoiNames = new Set<string>();

    for (const el of rawJson.elements) {
      if (el.type === 'node' && el.lat !== undefined && el.lon !== undefined) {
        nodes[String(el.id)] = [el.lat, el.lon];
        const name = el.tags?.name?.trim();
        if (name) {
          const category =
            el.tags?.amenity ||
            el.tags?.shop ||
            el.tags?.tourism ||
            el.tags?.highway ||
            'place';
          const key = `${name.toLowerCase()}|${category}`;
          if (!seenPoiNames.has(key)) {
            seenPoiNames.add(key);
            pois.push({
              id: `node_${el.id}`,
              name,
              category,
              latitude: el.lat,
              longitude: el.lon,
            });
          }
        }
      }
    }

    for (const el of rawJson.elements) {
      if (el.type === 'way' && el.nodes && el.nodes.length >= 2) {
        const highway = el.tags?.highway;
        const name = el.tags?.name?.trim() ?? '';
        if (highway) {
          ways.push({ name, highway, nodes: el.nodes });
        }
        if (name) {
          const firstCoord = nodes[String(el.nodes[0])];
          if (firstCoord) {
            const category =
              el.tags?.amenity || el.tags?.tourism || highway || 'street';
            const key = `${name.toLowerCase()}|${category}`;
            if (!seenPoiNames.has(key)) {
              seenPoiNames.add(key);
              pois.push({
                id: `way_${el.id}`,
                name,
                category,
                latitude: firstCoord[0],
                longitude: firstCoord[1],
              });
            }
          }
        }
      }
    }

    await Promise.all([
      RNFS.writeFile(KARWAR_GRAPH_PATH, JSON.stringify({ nodes, ways }), 'utf8'),
      RNFS.writeFile(KARWAR_POIS_PATH, JSON.stringify(pois), 'utf8'),
      RNFS.writeFile(
        KARWAR_MANIFEST_PATH,
        JSON.stringify({
          version: 1,
          downloadedAt: new Date().toISOString(),
          nodeCount: Object.keys(nodes).length,
          wayCount: ways.length,
          poiCount: pois.length,
          bounds: KARWAR_BOUNDS,
        }),
        'utf8',
      ),
    ]);
  }

  private async downloadMapLibrePack(): Promise<void> {
    const existingPacks = await OfflineManager.getPacks();
    const existing = existingPacks.find(
      p => p.metadata?.name === KARWAR_PACK_NAME,
    );
    if (existing) {
      const st = await existing.status();
      if (st.state === 'complete') {
        return;
      }
      await OfflineManager.deletePack(existing.id);
    }

    await new Promise<void>((resolve, reject) => {
      let settled = false;

      OfflineManager.createPack(
        {
          mapStyle: OSM_STYLE_URL,
          bounds: KARWAR_BOUNDS,
          minZoom: 10,
          maxZoom: 16,
          metadata: { name: KARWAR_PACK_NAME },
        },
        (_pack: OfflinePack, packStatus) => {
          if (settled) {
            return;
          }
          const pct = 40 + Math.round((packStatus.percentage / 100) * 55);
          this.emit({ downloadProgressPercent: Math.min(95, pct) });
          if (packStatus.state === 'complete') {
            settled = true;
            resolve();
          }
        },
        (_pack, error) => {
          if (settled) {
            return;
          }
          settled = true;
          reject(new Error(error.message || 'MapLibre tile download failed'));
        },
      ).catch(err => {
        if (!settled) {
          settled = true;
          reject(err);
        }
      });
    });
  }

  private async cleanupPartialFiles(): Promise<void> {
    try {
      if (await RNFS.exists(KARWAR_MANIFEST_PATH)) {
        await RNFS.unlink(KARWAR_MANIFEST_PATH);
      }
    } catch {
      // Ignore cleanup errors
    }
  }
}

export const OfflineMapManager = new OfflineMapManagerImpl();
