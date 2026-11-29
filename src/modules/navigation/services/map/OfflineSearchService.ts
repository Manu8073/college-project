import * as RNFS from '@dr.pogodin/react-native-fs';
import type { DestinationPlace, GpsCoordinate } from '../../types/navigation.types';
import { calculateDistanceMeters } from '../../utils/geoUtils';
import { KARWAR_POIS_PATH, type KarwarPoi } from './OfflineMapManager';

let cachedPois: KarwarPoi[] | null = null;

/** Words too generic to count as a standalone destination match in Karwar. */
const GENERIC_TOKENS = new Set([
  'karwar',
  'karnataka',
  'india',
  'road',
  'street',
  'lane',
  'cross',
  'main',
  'near',
  'the',
  'at',
  'in',
  'to',
  'of',
]);

async function loadKarwarPois(): Promise<KarwarPoi[]> {
  if (cachedPois) {
    return cachedPois;
  }
  const exists = await RNFS.exists(KARWAR_POIS_PATH);
  if (!exists) {
    return [];
  }
  const raw = await RNFS.readFile(KARWAR_POIS_PATH, 'utf8');
  cachedPois = JSON.parse(raw) as KarwarPoi[];
  return cachedPois;
}

export function clearOfflineSearchCache(): void {
  cachedPois = null;
}

/**
 * Searches locally stored Karwar POIs and named streets without internet.
 * Requires meaningful token matches so generic words like "Karwar" never
 * trigger random/unrelated destination matches.
 */
export async function searchOfflineKarwarDestinations(
  query: string,
  userLocation: GpsCoordinate | null,
  limit = 5,
): Promise<DestinationPlace[]> {
  const trimmed = query
    .toLowerCase()
    .replace(/[^\w\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!trimmed) {
    return [];
  }

  const allTokens = trimmed.split(' ').filter(t => t.length >= 2);
  const specificTokens = allTokens.filter(t => !GENERIC_TOKENS.has(t));
  const tokensToMatch = specificTokens.length > 0 ? specificTokens : allTokens;

  if (tokensToMatch.length === 0) {
    return [];
  }

  const pois = await loadKarwarPois();
  const scored: Array<{ place: DestinationPlace; score: number }> = [];

  for (const poi of pois) {
    const nameLower = poi.name
      .toLowerCase()
      .replace(/[^\w\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    let score = 0;

    if (nameLower === trimmed) {
      score = 100;
    } else if (nameLower.startsWith(trimmed)) {
      score = 85;
    } else if (nameLower.includes(trimmed)) {
      score = 75;
    } else {
      const matchedSpecific = tokensToMatch.filter(t =>
        nameLower.includes(t),
      ).length;

      if (matchedSpecific === tokensToMatch.length) {
        score = 65;
      } else if (
        tokensToMatch.length >= 2 &&
        matchedSpecific >= Math.ceil(tokensToMatch.length * 0.6)
      ) {
        // Require at least 60% of specific words to match (never a single generic word)
        score = 35 + matchedSpecific * 10;
      }
    }

    if (score === 0) {
      continue;
    }

    const distanceMeters = userLocation
      ? calculateDistanceMeters(
          userLocation.latitude,
          userLocation.longitude,
          poi.latitude,
          poi.longitude,
        )
      : undefined;

    scored.push({
      score,
      place: {
        id: poi.id,
        name: poi.name,
        category: poi.category,
        latitude: poi.latitude,
        longitude: poi.longitude,
        distanceMeters,
      },
    });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    return (a.place.distanceMeters ?? 0) - (b.place.distanceMeters ?? 0);
  });

  return scored.slice(0, limit).map(s => s.place);
}
