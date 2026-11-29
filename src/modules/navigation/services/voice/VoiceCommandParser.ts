export type VoiceIntent =
  | { type: 'confirm_yes' }
  | { type: 'confirm_no' }
  | { type: 'repeat_instructions' }
  | { type: 'where_am_i' }
  | { type: 'how_far' }
  | { type: 'stop_navigation' }
  | { type: 'cancel_navigation' }
  | { type: 'destination_query'; query: string }
  | { type: 'empty' };

const YES_WORDS = new Set([
  'yes',
  'yeah',
  'yep',
  'sure',
  'ok',
  'okay',
  'confirm',
  'start',
  'start navigation',
  'go ahead',
]);

const NO_WORDS = new Set([
  'no',
  'nope',
  'nah',
  'negative',
  'wrong',
  'try again',
]);

/**
 * Parses raw English speech-to-text transcripts into navigation commands
 * or cleaned destination search queries.
 */
export function parseVoiceUtterance(
  rawText: string,
  expectingConfirmation = false,
): VoiceIntent {
  const cleaned = rawText
    .toLowerCase()
    .replace(/[^\w\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) {
    return { type: 'empty' };
  }

  if (expectingConfirmation) {
    if (YES_WORDS.has(cleaned) || cleaned.startsWith('yes ')) {
      return { type: 'confirm_yes' };
    }
    if (NO_WORDS.has(cleaned) || cleaned.startsWith('no ')) {
      return { type: 'confirm_no' };
    }
  }

  if (
    cleaned.includes('stop navigation') ||
    cleaned === 'stop'
  ) {
    return { type: 'stop_navigation' };
  }

  if (
    cleaned.includes('cancel navigation') ||
    cleaned === 'cancel'
  ) {
    return { type: 'cancel_navigation' };
  }

  if (
    cleaned.includes('repeat instruction') ||
    cleaned.includes('repeat instructions') ||
    cleaned === 'repeat'
  ) {
    return { type: 'repeat_instructions' };
  }

  if (cleaned.includes('where am i') || cleaned.includes('my location')) {
    return { type: 'where_am_i' };
  }

  if (
    cleaned.includes('how far') ||
    cleaned.includes('distance') ||
    cleaned.includes('how long')
  ) {
    return { type: 'how_far' };
  }

  // Strip common conversational prefixes to extract the destination name
  const stripped = cleaned
    .replace(
      /^(please\s+)?(take me to|navigate to|go to|walk to|directions to|find|search for)\s+/i,
      '',
    )
    .trim();

  return {
    type: 'destination_query',
    query: stripped || cleaned,
  };
}

