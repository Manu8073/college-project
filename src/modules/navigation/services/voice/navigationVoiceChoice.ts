import type { DestinationPlace } from '../../types/navigation.types';

export type YesNoResult = 'yes' | 'no' | 'unclear' | 'empty';

const YES_PHRASES = new Set([
  'yes',
  'yeah',
  'yep',
  'ok',
  'okay',
  'sure',
  'start',
  'go',
  'go ahead',
  'correct',
  'right',
  'haan',
  'haa',
  'houdu',
  'avunu',
]);

const NO_PHRASES = new Set([
  'no',
  'nope',
  'cancel',
  'stop',
  "don't",
  'dont',
  'wrong',
  'nahi',
  'illa',
  'beda',
]);

function normalizeYesNoText(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^\w\s']/g, ' ')
    .replace(/\b(please|navigation)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseYesNoAnswer(raw: string): YesNoResult {
  const rawTrimmed = raw.trim();
  if (!rawTrimmed) {
    return 'empty';
  }
  const norm = normalizeYesNoText(rawTrimmed);
  if (!norm) {
    return 'unclear';
  }
  if (YES_PHRASES.has(norm)) {
    return 'yes';
  }
  if (NO_PHRASES.has(norm)) {
    return 'no';
  }

  // Whole-word token check for multi-word yes/no utterances (e.g. "yes ok", "no cancel")
  const tokens = norm.split(' ');
  const allYes = tokens.every((t) => YES_PHRASES.has(t));
  if (allYes) {
    return 'yes';
  }
  const allNo = tokens.every((t) => NO_PHRASES.has(t));
  if (allNo) {
    return 'no';
  }

  return 'unclear';
}

export function formatDistanceForChoice(distanceMeters?: number): string {
  if (distanceMeters == null || !Number.isFinite(distanceMeters) || distanceMeters < 0) {
    return '';
  }
  if (distanceMeters < 1000) {
    return `${Math.round(distanceMeters)} meters`;
  }
  return `${(distanceMeters / 1000).toFixed(1)} kilometers`;
}

const ORDINAL_WORDS = ['One', 'Two', 'Three'];

export function buildChoiceListPrompt(
  matches: DestinationPlace[],
  pageOffset: number
): string {
  const pageItems = matches.slice(pageOffset, pageOffset + 3);
  const header =
    pageOffset === 0
      ? `I found ${matches.length} places.`
      : `Next ${pageItems.length} places.`;
  const itemsText = pageItems
    .map((place, idx) => {
      const dist = formatDistanceForChoice(place.distanceMeters);
      return dist
        ? `${ORDINAL_WORDS[idx]}, ${place.name}, ${dist}.`
        : `${ORDINAL_WORDS[idx]}, ${place.name}.`;
    })
    .join(' ');
  return `${header} ${itemsText} Say a number or a name.`;
}

export type ChoiceResult =
  | { type: 'index'; index: number; place: DestinationPlace }
  | { type: 'name'; index: number; place: DestinationPlace; isWeak: boolean }
  | { type: 'repeat' }
  | { type: 'next' }
  | { type: 'none' }
  | { type: 'ambiguous' }
  | { type: 'unclear' }
  | { type: 'empty' };

function normalizePlaceName(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\w\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp: number[] = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const temp = dp[j];
      if (a[i - 1] === b[j - 1]) {
        dp[j] = prev;
      } else {
        dp[j] = 1 + Math.min(prev, dp[j], dp[j - 1]);
      }
      prev = temp;
    }
  }
  return dp[n];
}

function scorePlaceMatch(queryNorm: string, placeNorm: string): number {
  if (!queryNorm || !placeNorm) return 0;
  if (queryNorm === placeNorm) return 1.0;

  const qTokens = queryNorm.split(' ').filter(Boolean);
  const pTokens = placeNorm.split(' ').filter(Boolean);
  if (qTokens.length === 0 || pTokens.length === 0) return 0;

  let matchedWeight = 0;
  for (const qt of qTokens) {
    let bestTokenScore = 0;
    for (const pt of pTokens) {
      if (qt === pt) {
        bestTokenScore = 1.0;
        break;
      }
      if (qt.length >= 3 && (pt.startsWith(qt) || qt.startsWith(pt))) {
        bestTokenScore = Math.max(bestTokenScore, 0.85);
      } else if (qt.length >= 4 && pt.length >= 4) {
        const dist = levenshtein(qt, pt);
        const maxLen = Math.max(qt.length, pt.length);
        if (dist <= 2) {
          bestTokenScore = Math.max(bestTokenScore, 1 - dist / maxLen);
        }
      }
    }
    matchedWeight += bestTokenScore;
  }

  const queryCoverage = matchedWeight / qTokens.length;
  const placeCoverage = matchedWeight / pTokens.length;
  let score = queryCoverage * 0.7 + placeCoverage * 0.3;

  if (placeNorm.includes(queryNorm) && queryNorm.length >= 3) {
    score = Math.max(score, 0.78);
  }
  return Math.min(1, score);
}

export function parseChoiceAnswer(
  raw: string,
  pageItems: DestinationPlace[]
): ChoiceResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { type: 'empty' };
  }

  const norm = normalizePlaceName(trimmed);
  if (!norm) {
    return { type: 'unclear' };
  }

  if (/^(repeat|again|say again)$/.test(norm)) {
    return { type: 'repeat' };
  }
  if (/^(next|more|next three|next places)$/.test(norm)) {
    return { type: 'next' };
  }
  if (/^(none|cancel|stop|neither|nothing)$/.test(norm)) {
    return { type: 'none' };
  }

  let chosenIdx = -1;
  if (/^(one|first|1|option one|option 1|number one|number 1)$/.test(norm)) {
    chosenIdx = 0;
  } else if (/^(two|second|2|option two|option 2|number two|number 2)$/.test(norm)) {
    chosenIdx = 1;
  } else if (/^(three|third|3|option three|option 3|number three|number 3)$/.test(norm)) {
    chosenIdx = 2;
  } else if (/^(last|the last|last one)$/.test(norm)) {
    chosenIdx = pageItems.length - 1;
  }

  if (chosenIdx >= 0 && chosenIdx < pageItems.length) {
    return { type: 'index', index: chosenIdx, place: pageItems[chosenIdx] };
  }
  if (chosenIdx >= pageItems.length) {
    return { type: 'unclear' };
  }

  // Fuzzy name match against visible pageItems
  const scored = pageItems.map((place, index) => ({
    place,
    index,
    score: scorePlaceMatch(norm, normalizePlaceName(place.name)),
  }));
  scored.sort((a, b) => b.score - a.score);

  const best = scored[0];
  const second = scored[1];
  if (!best || best.score < 0.35) {
    return { type: 'unclear' };
  }
  if (second && best.score - second.score < 0.15) {
    return { type: 'ambiguous' };
  }
  if (best.score < 0.45) {
    return { type: 'unclear' };
  }

  return {
    type: 'name',
    index: best.index,
    place: best.place,
    isWeak: best.score < 0.65,
  };
}

export interface YesNoFlowDeps {
  placeName: string;
  speak: (text: string) => Promise<void>;
  listen: () => Promise<string>;
  getButtonChoice: () => 'yes' | 'no' | null;
  isMounted: () => boolean;
}

export type YesNoFlowOutcome =
  | { outcome: 'yes' }
  | { outcome: 'no' }
  | { outcome: 'button'; choice: 'yes' | 'no' }
  | { outcome: 'unclear' | 'empty' }
  | { outcome: 'unmounted' };

export async function resolveYesNoWithRetry(
  deps: YesNoFlowDeps
): Promise<YesNoFlowOutcome> {
  await deps.speak(`Should I start navigation to ${deps.placeName}?`);
  if (!deps.isMounted()) return { outcome: 'unmounted' };
  const btn1 = deps.getButtonChoice();
  if (btn1) return { outcome: 'button', choice: btn1 };

  const retryPrompts = [
    "Sorry, I didn't hear that. Say yes to start, or no to cancel.",
    'Please say yes or no.',
  ];

  let parsed: YesNoResult = 'empty';
  for (let attempt = 0; attempt < 3; attempt++) {
    const spoken = await deps.listen();
    if (!deps.isMounted()) return { outcome: 'unmounted' };
    const btn = deps.getButtonChoice();
    if (btn) return { outcome: 'button', choice: btn };

    parsed = parseYesNoAnswer(spoken);
    if (parsed === 'yes') return { outcome: 'yes' };
    if (parsed === 'no') return { outcome: 'no' };

    if (attempt < retryPrompts.length) {
      await deps.speak(retryPrompts[attempt]);
      if (!deps.isMounted()) return { outcome: 'unmounted' };
      const btnAfterPrompt = deps.getButtonChoice();
      if (btnAfterPrompt) return { outcome: 'button', choice: btnAfterPrompt };
    }
  }

  await deps.speak('Navigation cancelled. Say navigate to try again.');
  return { outcome: parsed };
}

export interface ChoiceFlowDeps {
  matches: DestinationPlace[];
  speak: (text: string) => Promise<void>;
  listen: () => Promise<string>;
  getButtonChoice: () => DestinationPlace | null;
  onPageChange: (offset: number) => void;
  isMounted: () => boolean;
}

export type ChoiceFlowOutcome =
  | { outcome: 'selected'; place: DestinationPlace; source: 'index' | 'name' | 'button'; isWeak?: boolean }
  | { outcome: 'none' }
  | { outcome: 'unclear' }
  | { outcome: 'unmounted' };

export async function resolveChoiceWithRetry(
  deps: ChoiceFlowDeps
): Promise<ChoiceFlowOutcome> {
  let pageOffset = 0;
  let retryUsed = false;

  while (deps.isMounted()) {
    const pageItems = deps.matches.slice(pageOffset, pageOffset + 3);
    await deps.speak(buildChoiceListPrompt(deps.matches, pageOffset));
    if (!deps.isMounted()) return { outcome: 'unmounted' };
    const btn1 = deps.getButtonChoice();
    if (btn1) return { outcome: 'selected', place: btn1, source: 'button' };

    const spoken1 = await deps.listen();
    if (!deps.isMounted()) return { outcome: 'unmounted' };
    const btn2 = deps.getButtonChoice();
    if (btn2) return { outcome: 'selected', place: btn2, source: 'button' };

    const choice = parseChoiceAnswer(spoken1, pageItems);
    if (choice.type === 'index') {
      return { outcome: 'selected', place: choice.place, source: 'index' };
    }
    if (choice.type === 'name') {
      return { outcome: 'selected', place: choice.place, source: 'name', isWeak: choice.isWeak };
    }
    if (choice.type === 'repeat') {
      continue;
    }
    if (choice.type === 'next') {
      if (pageOffset + 3 < deps.matches.length) {
        pageOffset += 3;
        deps.onPageChange(pageOffset);
      } else {
        await deps.speak('No more places.');
      }
      continue;
    }
    if (choice.type === 'none') {
      return { outcome: 'none' };
    }

    if (!retryUsed) {
      retryUsed = true;
      await deps.speak('Say one, two, or three.');
      if (!deps.isMounted()) return { outcome: 'unmounted' };
      const btn3 = deps.getButtonChoice();
      if (btn3) return { outcome: 'selected', place: btn3, source: 'button' };

      const spoken2 = await deps.listen();
      if (!deps.isMounted()) return { outcome: 'unmounted' };
      const btn4 = deps.getButtonChoice();
      if (btn4) return { outcome: 'selected', place: btn4, source: 'button' };

      const retryChoice = parseChoiceAnswer(spoken2, pageItems);
      if (retryChoice.type === 'index') {
        return { outcome: 'selected', place: retryChoice.place, source: 'index' };
      }
      if (retryChoice.type === 'name') {
        return {
          outcome: 'selected',
          place: retryChoice.place,
          source: 'name',
          isWeak: retryChoice.isWeak,
        };
      }
      if (retryChoice.type === 'repeat') {
        continue;
      }
      if (retryChoice.type === 'next') {
        if (pageOffset + 3 < deps.matches.length) {
          pageOffset += 3;
          deps.onPageChange(pageOffset);
        } else {
          await deps.speak('No more places.');
        }
        continue;
      }
      if (retryChoice.type === 'none') {
        return { outcome: 'none' };
      }
    }

    await deps.speak('Cancelled. Say navigate to try again.');
    return { outcome: 'unclear' };
  }

  return { outcome: 'unmounted' };
}
