import Fuse from 'fuse.js';

export type IntentName =
  | 'read_text'
  | 'check_currency'
  | 'detect_objects'
  | 'describe_scene'
  | 'navigate'
  | 'stop'
  | 'repeat'
  | 'help'
  | 'where_am_i'
  | 'time_left'
  | 'sos'
  | 'settings'
  | 'query_time'
  | 'query_date'
  | 'query_weather'
  | 'ask_ai';

export interface IntentCandidate {
  intent: IntentName;
  confidence: number;
}

export interface IntentMatchResult {
  intent: IntentName | null;
  confidence: number;
  params: Record<string, string>;
  candidates?: IntentCandidate[];
}

export const INTENT_LABELS: Record<IntentName, string> = {
  read_text: 'read text',
  check_currency: 'check currency',
  detect_objects: 'detect objects',
  describe_scene: 'describe the scene',
  navigate: 'navigate',
  stop: 'stop',
  repeat: 'repeat',
  help: 'help',
  where_am_i: 'know where you are',
  time_left: 'check time left',
  sos: 'emergency alert',
  settings: 'settings',
  query_time: 'know the time',
  query_date: 'know the date',
  query_weather: 'check the weather',
  ask_ai: 'ask a question',
};

interface PhraseEntry {
  intent: IntentName;
  phrase: string;
}

const FILLER_PATTERNS: RegExp[] = [
  /\b(hey netra|ok netra|hello netra|hi netra|netra)\b/gi,
  /\b(please|kindly|plz|can you|could you|would you|will you|tell me|just|uh+|um+|erm+|ah+|bro|bhai|bhaiya|yaar|dost|sir|madam|anna|maga|machan|boss)\b/gi,
  /\b(zara|jara|bataiye|kaho|boliye|sunao|karo|kijiye)\b/gi,
  /\b(dayavittu|daya madi|swalpa|heli|helu|maadi|madi)\b/gi,
  /(कृपया|ज़रा|जरा|बताओ|बताइए|सुनो|सुनिए|करो|कीजिए)/g,
  /(ದಯವಿಟ್ಟು|ಸ್ವಲ್ಪ|ಹೇಳಿ|ಹೇಳು|ಮಾಡಿ)/g,
];

/**
 * Normalize transcript: lowercase, strip punctuation/symbols (preserving Unicode letters/marks),
 * strip conversational filler words, and collapse whitespace.
 */
export function normalizeTranscript(raw: string): string {
  let text = raw.toLowerCase().trim();
  // Remove punctuation & symbols while keeping letters, combining marks (Devanagari/Kannada matras), numbers, whitespace
  text = text.replace(/[\p{P}\p{S}]+/gu, ' ');
  for (const pat of FILLER_PATTERNS) {
    text = text.replace(pat, ' ');
  }
  return text.replace(/\s+/g, ' ').trim();
}

const REGEX_RULES: Array<{
  intent: IntentName;
  patterns: RegExp[];
  extractParams?: (normalized: string, raw: string) => Record<string, string>;
}> = [
  {
    intent: 'stop',
    patterns: [
      /\b(stop|ok stop|done|enough|that'?s enough|that s enough|quit|cancel|abort|quiet|hush|shut up|be quiet|silence)\b/i,
      /\b(ruko|ruk jao|band karo|bas|chup|thambo|bandh karo)\b/i,
      /\b(nillu|nillisu|nillisi|saaku|saku|summane iru|bandh maadi)\b/i,
      /(रुको|रुक जाओ|बंद करो|चुप|बस|बस करो|थम जाओ)/,
      /(ನಿಲ್ಲು|ನಿಲ್ಲಿಸು|ನಿಲ್ಲಿಸಿ|ಸಾಕು|ಬಂದ್ ಮಾಡಿ|ಸುಮ್ಮನಿರು)/,
    ],
  },
  {
    intent: 'repeat',
    patterns: [
      /\b(repeat|say again|say that again|come again|pardon|once more|what did you say)\b/i,
      /\b(phir se|fir se|dobara|phir bolo|dobara bolo|ek baar aur|kya kaha)\b/i,
      /\b(matte heli|matte helu|innomme|innond sala|en helidri|punaha)\b/i,
      /(फिर से|दोबारा|फिर बोलो|एक बार और|क्या कहा|वापस बोलो)/,
      /(ಮತ್ತೆ ಹೇಳಿ|ಮತ್ತೆ ಹೇಳು|ಇನ್ನೊಮ್ಮೆ|ಇನ್ನೊಂದು ಸಲ|ಏನು ಹೇಳಿದಿರಿ)/,
    ],
  },
  {
    intent: 'help',
    patterns: [
      /\b(help|commands|what can you do|how to use|instructions|guide|menu)\b/i,
      /\b(madad|sahayata|kya kar sakte ho|commands dikhao)\b/i,
      /\b(sahaya|sahayavagi|en madbahudu|neenu en madtiya)\b/i,
      /(मदद|सहायता|क्या कर सकते हो|कमांड बताओ)/,
      /(ಸಹಾಯ|ಏನು ಮಾಡಬಹುದು|ಕಮಾಂಡ್)/,
    ],
  },
  {
    intent: 'sos',
    patterns: [
      /\b(emergency|help me|set emergency contact)\b/i,
    ],
  },
  {
    intent: 'settings',
    patterns: [
      /\b(open settings|close settings|what are my settings|speak slower|speak faster|speak louder|speak softer|stop vibration|start vibration|turn off hey netra|turn on hey netra|hey netra off|hey netra on|settings)\b/i,
    ],
  },
  {
    intent: 'query_time',
    patterns: [
      /\b(what(?:'s|\s+is)\s+the\s+time|what\s+time\s+is\s+it|tell\s+me\s+the\s+time|current\s+time|time\s+now)\b/i,
      /\b(samay\s+kya\s+hai|time\s+bata(?:o)?|abhi\s+kitne\s+baje\s+hain|kitne\s+baje\s+hain)\b/i,
      /\b(yenu\s+samaya|samaya\s+heli|samaya\s+enu)\b/i,
      /(समय\s*क्या\s*है|अभी\s*कितने\s*बजे\s*हैं)/,
      /(ಸಮಯ\s*ಏನು|ಸಮಯ\s*ಹೇಳಿ)/,
    ],
  },
  {
    intent: 'query_date',
    patterns: [
      /\b(what(?:'s|\s+is)?\s+(?:the\s+)?(?:date|day)\s*(?:today|now)?|what\s+day\s+is\s+it|today(?:'s|\s+is)?\s+date|today(?:'s|\s+is)?\s+day)\b/i,
      /\b(aaj\s+ki\s+tarikh|aaj\s+kya\s+(?:date|din)\s+hai|aaj\s+konsa\s+din|kaun\s+sa\s+din\s+hai)\b/i,
      /\b(en(?:a)?\s+date|indu\s+(?:enu|en)\s+date|innu\s+enu\s+date)\b/i,
      /(आज\s*की\s*तारीख|आज\s*क्या\s*दिन\s*है|कौन\s*सा\s*दिन\s*है)/,
      /(ಇಂದಿನ\s*ದಿನಾಂಕ|ಇಂದು\s*ಏನು\s*ದಿನ|ಇಂದು\s*ಯಾವ\s*ದಿನ)/,
    ],
  },
  {
    intent: 'query_weather',
    patterns: [
      /\b(weather|will\s+it\s+rain|how\s+hot|how\s+cold|temperature|is\s+it\s+going\s+to\s+rain|chance\s+of\s+rain|forecast)\b/i,
      /\b(mausam|barish|baarish|kitni\s+garmi|kitni\s+thand|tapman|aaj\s+ka\s+mausam)\b/i,
      /\b(haavamaan|malegaali|maleya\s+sambhava|haava\s+hege\s+ide|chali\s+hege)\b/i,
      /(मौसम|बारिश|तापमान|आज\s*का\s*मौसम)/,
      /(ಹವಾಮಾನ|ಮಳೆ\s*ಬರುತ್ತಾ|ತಾಪಮಾನ|ಮಳೆಯ\s*ಸಂಭವ)/,
    ],
  },
  {
    intent: 'read_text',
    patterns: [
      /\b(read|read text|read this|read it|read again|read slower|read faster|stop reading|what does (it|this|the sign) say|scan text|ocr)\b/i,
      /\b(padho|padh ke|likha hai|kya likha|padh do|text padho)\b/i,
      /\b(odu|odi|odri|en baredide|barediddu|idanna odi|patra odi)\b/i,
      /(पढ़ो|पढ़कर|क्या लिखा है|टेक्स्ट पढ़ो|लिखा हुआ पढ़ो|पढ़ दो)/,
      /(ಓದು|ಓದಿ|ಏನು ಬರೆದಿದೆ|ಬರೆದಿರುವುದು|ಇದನ್ನು ಓದಿ)/,
    ],
  },
  {
    intent: 'check_currency',
    patterns: [
      /\b(currency|money|cash|rupees|rupee|note|how much money|count money|which note|denomination)\b/i,
      /\b(paisa|paise|rupaye|rupaya|kitne ka note|kaun sa note|note check|kitne paise)\b/i,
      /\b(hana|dundu|duddu|note eshtu|eshtu rupayi|yaava note|rokkha|hana check)\b/i,
      /(पैसा|पैसे|रुपए|रुपये|कितने का नोट|कौन सा नोट|नोट चेक|रकम)/,
      /(ಹಣ|ದುಡ್ಡು|ರೂಪಾಯಿ|ಎಷ್ಟು ನೋಟು|ಯಾವ ನೋಟು|ನೋಟು ಎಷ್ಟು)/,
    ],
  },
  {
    intent: 'detect_objects',
    patterns: [
      /\b(detect objects?|obstacle|obstacles|what is ahead|path clear|anything in front|watch out|find object|which way is clear|walking guidance)\b/i,
      /\b(detect|find|look for|search for|where is|is there)\s+(my\s+|a\s+|an\s+|the\s+)?[a-z]+/i,
      /\bwhat(?:'s|\s+is)\s+on\s+(?:the\s+|my\s+)?(?:table|desk|bed|couch)\b/i,
      /\b(aage kya hai|rasta saaf|koi rukawat|samne kya hai|object|cheez|vastu)\b/i,
      /\b(munde en ide|dari sari idya|tade|vastu|munde yenu ide|eduru en ide)\b/i,
      /(आगे क्या है|रास्ता साफ|कोई रुकावट|सामने क्या है|चीजें|वस्तु)/,
      /(ಮುಂದೆ ಏನಿದೆ|ದಾರಿ ಸರಿಯಾಗಿದೆಯಾ|ಅಡೆತಡೆ|ವಸ್ತು|ಮುಂದೆ ಏನು)/,
    ],
  },
  {
    intent: 'where_am_i',
    patterns: [
      /\b(where am i|my location|current location|which street|which area|address)\b/i,
      /\b(main kahan hun|main kahan hoon|kahan hun|meri location|yeh kaun si jagah|pata kya hai)\b/i,
      /\b(nanu elli iddini|nanu elliddini|nanna location|ee jaaga yaavudu|elli iddini)\b/i,
      /(मैं कहाँ हूँ|मैं कहां हूं|मेरी लोकेशन|यह कौन सी जगह|पता क्या है)/,
      /(ನಾನು ಎಲ್ಲಿದ್ದೀನಿ|ನಾನು ಎಲ್ಲಿ ಇದ್ದೀನಿ|ನನ್ನ ಲೊಕೇಶನ್|ಈ ಜಾಗ ಯಾವುದು)/,
    ],
  },
  {
    intent: 'time_left',
    patterns: [
      /\b(time left|how much time|how long|eta|remaining time|how many minutes|distance left)\b/i,
      /\b(kitna time|kitna samay|kitni der|kab pahunchenge|kitna door|kitna bacha)\b/i,
      /\b(eshtu samaya|eshtu hottu|innu eshtu doora|yavaga taluptivi|samaya ulidide)\b/i,
      /(कितना समय|कितनी देर|कितना टाइम|कब पहुंचेंगे|कितना बचा)/,
      /(ಎಷ್ಟು ಸಮಯ|ಎಷ್ಟು ಹೊತ್ತು|ಇನ್ನು ಎಷ್ಟು ದೂರ|ಯಾವಾಗ ತಲುಪುತ್ತೇವೆ)/,
    ],
  },
  {
    intent: 'navigate',
    patterns: [
      /\b(navigate|directions?|take me to|route to|how to reach|go to|way to|hubli|hubballi)\b/i,
      /\b(rasta dikhao|raasta dikhao|ka rasta|ka raasta|le chalo|jaana hai|jana hai|pahuncha do|marg)\b/i,
      /\b(dari|daari|karedoyyi|hogbeku|hogona|marga|dari torisi)\b/i,
      /(रास्ता दिखाओ|रास्ता बताओ|नेविगेट|ले चलो|जाना है|मार्ग|पहुंचा दो)/,
      /(ದಾರಿ|ದಾರಿ ತೋರಿಸಿ|ಕರೆದೊಯ್ಯಿ|ಹೋಗಬೇಕು|ಮಾರ್ಗ)/,
    ],
    extractParams: (normalized: string): Record<string, string> => {
      const match =
        normalized.match(/\b(?:to|towards|for|tak|ko|ge)\s+(.+)$/i) ??
        normalized.match(/(?:के लिए|तक)\s+(.+)$/);
      if (match && match[1]) {
        return { destination: match[1].trim() };
      }
      return {};
    },
  },
  {
    intent: 'describe_scene',
    patterns: [
      /\b(describe|describe scene|what is this|what is in front of me|what do you see|what is around|around me|explain scene|look around|whats around)\b/i,
      /\b(aas paas|aaspas|samne ka drishya|batao kya dikh raha|kya dikh raha|scene|charo taraf)\b/i,
      /\b(sutta mutta|suttamutta|en kanistide|drishya|vivarisi|en ide sutta)\b/i,
      /(आस पास|चारों तरफ|क्या दिख रहा है|दृश्य|वर्णन करो)/,
      /(ಸುತ್ತಮುತ್ತ|ಏನು ಕಾಣುತ್ತಿದೆ|ದೃಶ್ಯ|ವಿವರಿಸಿ)/,
    ],
  },
];

const INTENT_PHRASES: PhraseEntry[] = [
  // read_text
  { intent: 'read_text', phrase: 'read text' },
  { intent: 'read_text', phrase: 'read this' },
  { intent: 'read_text', phrase: 'what does it say' },
  { intent: 'read_text', phrase: 'scan text' },
  { intent: 'read_text', phrase: 'kya likha hai' },
  { intent: 'read_text', phrase: 'padh ke sunao' },
  { intent: 'read_text', phrase: 'क्या लिखा है' },
  { intent: 'read_text', phrase: 'पढ़ो' },
  { intent: 'read_text', phrase: 'idanna odi' },
  { intent: 'read_text', phrase: 'en baredide' },
  { intent: 'read_text', phrase: 'ಇದನ್ನು ಓದಿ' },
  { intent: 'read_text', phrase: 'ಏನು ಬರೆದಿದೆ' },

  // check_currency
  { intent: 'check_currency', phrase: 'check currency' },
  { intent: 'check_currency', phrase: 'which note is this' },
  { intent: 'check_currency', phrase: 'how much money' },
  { intent: 'check_currency', phrase: 'count cash' },
  { intent: 'check_currency', phrase: 'kitne ka note hai' },
  { intent: 'check_currency', phrase: 'kaun sa note' },
  { intent: 'check_currency', phrase: 'कितने का नोट' },
  { intent: 'check_currency', phrase: 'पैसे गिनो' },
  { intent: 'check_currency', phrase: 'eshtu rupayi note' },
  { intent: 'check_currency', phrase: 'yaava note idu' },
  { intent: 'check_currency', phrase: 'ಎಷ್ಟು ರೂಪಾಯಿ ನೋಟು' },
  { intent: 'check_currency', phrase: 'ಹಣ ನೋಡು' },

  // detect_objects
  { intent: 'detect_objects', phrase: 'detect objects' },
  { intent: 'detect_objects', phrase: 'any obstacle ahead' },
  { intent: 'detect_objects', phrase: 'is the path clear' },
  { intent: 'detect_objects', phrase: 'aage kya hai' },
  { intent: 'detect_objects', phrase: 'rasta saaf hai kya' },
  { intent: 'detect_objects', phrase: 'आगे क्या है' },
  { intent: 'detect_objects', phrase: 'रास्ता साफ है' },
  { intent: 'detect_objects', phrase: 'munde en ide' },
  { intent: 'detect_objects', phrase: 'dari sari idya' },
  { intent: 'detect_objects', phrase: 'ಮುಂದೆ ಏನಿದೆ' },
  { intent: 'detect_objects', phrase: 'ದಾರಿ ಸರಿಯಾಗಿದೆಯಾ' },

  // describe_scene
  { intent: 'describe_scene', phrase: 'describe scene' },
  { intent: 'describe_scene', phrase: 'what is around me' },
  { intent: 'describe_scene', phrase: 'what do you see' },
  { intent: 'describe_scene', phrase: 'aas paas kya dikh raha' },
  { intent: 'describe_scene', phrase: 'आस पास क्या दिख रहा है' },
  { intent: 'describe_scene', phrase: 'दृश्य बताओ' },
  { intent: 'describe_scene', phrase: 'sutta mutta en kanistide' },
  { intent: 'describe_scene', phrase: 'ಸುತ್ತಮುತ್ತ ಏನು ಕಾಣುತ್ತಿದೆ' },
  { intent: 'describe_scene', phrase: 'ದೃಶ್ಯ ವಿವರಿಸಿ' },

  // navigate
  { intent: 'navigate', phrase: 'navigate to' },
  { intent: 'navigate', phrase: 'give me directions' },
  { intent: 'navigate', phrase: 'take me to' },
  { intent: 'navigate', phrase: 'rasta dikhao' },
  { intent: 'navigate', phrase: 'le chalo' },
  { intent: 'navigate', phrase: 'रास्ता दिखाओ' },
  { intent: 'navigate', phrase: 'ले चलो' },
  { intent: 'navigate', phrase: 'dari torisi' },
  { intent: 'navigate', phrase: 'ಹೋಗಬೇಕು ದಾರಿ ತೋರಿಸಿ' },

  // stop
  { intent: 'stop', phrase: 'stop' },
  { intent: 'stop', phrase: 'ok stop' },
  { intent: 'stop', phrase: 'done' },
  { intent: 'stop', phrase: 'enough' },
  { intent: 'stop', phrase: 'that s enough' },
  { intent: 'stop', phrase: 'quit' },
  { intent: 'stop', phrase: 'cancel' },
  { intent: 'stop', phrase: 'be quiet' },
  { intent: 'stop', phrase: 'bas' },
  { intent: 'stop', phrase: 'ruko' },
  { intent: 'stop', phrase: 'band karo' },
  { intent: 'stop', phrase: 'बस' },
  { intent: 'stop', phrase: 'रुको' },
  { intent: 'stop', phrase: 'बंद करो' },
  { intent: 'stop', phrase: 'saku' },
  { intent: 'stop', phrase: 'nillisu' },
  { intent: 'stop', phrase: 'nillisi' },
  { intent: 'stop', phrase: 'ಸಾಕು' },
  { intent: 'stop', phrase: 'ನಿಲ್ಲಿಸು' },
  { intent: 'stop', phrase: 'ನಿಲ್ಲಿಸಿ' },

  // repeat
  { intent: 'repeat', phrase: 'repeat' },
  { intent: 'repeat', phrase: 'say that again' },
  { intent: 'repeat', phrase: 'phir se bolo' },
  { intent: 'repeat', phrase: 'dobara kaho' },
  { intent: 'repeat', phrase: 'फिर से बोलो' },
  { intent: 'repeat', phrase: 'दोबारा कहो' },
  { intent: 'repeat', phrase: 'matte heli' },
  { intent: 'repeat', phrase: 'innomme heli' },
  { intent: 'repeat', phrase: 'ಮತ್ತೆ ಹೇಳಿ' },
  { intent: 'repeat', phrase: 'ಇನ್ನೊಮ್ಮೆ ಹೇಳಿ' },

  // help
  { intent: 'help', phrase: 'help' },
  { intent: 'help', phrase: 'what can you do' },
  { intent: 'help', phrase: 'list commands' },
  { intent: 'help', phrase: 'madad karo' },
  { intent: 'help', phrase: 'मदद करो' },
  { intent: 'help', phrase: 'sahaya madi' },
  { intent: 'help', phrase: 'ಸಹಾಯ ಮಾಡಿ' },

  // where_am_i
  { intent: 'where_am_i', phrase: 'where am i' },
  { intent: 'where_am_i', phrase: 'current location' },
  { intent: 'where_am_i', phrase: 'main kahan hun' },
  { intent: 'where_am_i', phrase: 'मैं कहाँ हूँ' },
  { intent: 'where_am_i', phrase: 'nanu elli iddini' },
  { intent: 'where_am_i', phrase: 'ನಾನು ಎಲ್ಲಿದ್ದೀನಿ' },

  // time_left
  { intent: 'time_left', phrase: 'time left' },
  { intent: 'time_left', phrase: 'how much time left' },
  { intent: 'time_left', phrase: 'kitna samay bacha' },
  { intent: 'time_left', phrase: 'कितना समय बचा' },
  { intent: 'time_left', phrase: 'eshtu samaya ulidide' },
  { intent: 'time_left', phrase: 'ಎಷ್ಟು ಸಮಯ ಉಳಿದಿದೆ' },

  // query_time
  { intent: 'query_time', phrase: 'what time is it' },
  { intent: 'query_time', phrase: 'what is the time' },
  { intent: 'query_time', phrase: "what's the time" },
  { intent: 'query_time', phrase: 'tell me the time' },
  { intent: 'query_time', phrase: 'samay kya hai' },
  { intent: 'query_time', phrase: 'yenu samaya' },
  // query_date
  { intent: 'query_date', phrase: 'what is the date' },
  { intent: 'query_date', phrase: "what's the date" },
  { intent: 'query_date', phrase: 'what day is it' },
  { intent: 'query_date', phrase: "today's date" },
  { intent: 'query_date', phrase: 'aaj ki tarikh' },
  { intent: 'query_date', phrase: 'indu en date' },
  // query_weather
  { intent: 'query_weather', phrase: 'what is the weather' },
  { intent: 'query_weather', phrase: "what's the weather" },
  { intent: 'query_weather', phrase: 'weather today' },
  { intent: 'query_weather', phrase: 'will it rain today' },
  { intent: 'query_weather', phrase: 'how hot is it' },
  { intent: 'query_weather', phrase: 'aaj ka mausam' },
  { intent: 'query_weather', phrase: 'haavamaan hege ide' },
  // ask_ai (fuzzy only - no regex, it is a fallback)
  { intent: 'ask_ai', phrase: 'ask netra' },
  { intent: 'ask_ai', phrase: 'question for you' },
];

const fuse = new Fuse(INTENT_PHRASES, {
  keys: ['phrase'],
  includeScore: true,
  threshold: 0.42,
  ignoreLocation: true,
  minMatchCharLength: 2,
});

const AMBIGUOUS_SINGLE_WORDS: Record<string, [IntentName, IntentName]> = {
  check: ['check_currency', 'detect_objects'],
  read: ['read_text', 'check_currency'],
  scan: ['read_text', 'detect_objects'],
  what: ['describe_scene', 'where_am_i'],
  look: ['describe_scene', 'detect_objects'],
  show: ['navigate', 'describe_scene'],
  dekho: ['describe_scene', 'detect_objects'],
  batao: ['describe_scene', 'where_am_i'],
  nodu: ['describe_scene', 'detect_objects'],
  torisi: ['navigate', 'describe_scene'],
};

/**
 * Pure local intent matcher (English, Hindi, Kannada — Roman & native scripts).
 * - >= 0.7: confident match -> route to module
 * - 0.4 .. 0.7: ambiguous -> ask "Did you want X or Y?"
 * - < 0.4: no match -> route to scene module
 */
export function matchIntent(rawTranscript: string): IntentMatchResult {
  const normalized = normalizeTranscript(rawTranscript);
  if (!normalized) {
    return { intent: null, confidence: 0, params: {} };
  }

  // Ambiguous short phrases (e.g. single generic verb) -> 0.55 confidence with 2 candidates
  const words = normalized.split(' ');
  if (words.length === 1 && AMBIGUOUS_SINGLE_WORDS[words[0]]) {
    const [a, b] = AMBIGUOUS_SINGLE_WORDS[words[0]];
    return {
      intent: a,
      confidence: 0.55,
      params: {},
      candidates: [
        { intent: a, confidence: 0.55 },
        { intent: b, confidence: 0.52 },
      ],
    };
  }

  // Stage A: Regex rules (collect all matching intents to detect multi-intent ambiguity)
  const regexHits: Array<{ intent: IntentName; params: Record<string, string> }> = [];
  for (const rule of REGEX_RULES) {
    for (const pat of rule.patterns) {
      if (pat.test(normalized) || pat.test(rawTranscript)) {
        const params = rule.extractParams ? rule.extractParams(normalized, rawTranscript) : {};
        regexHits.push({ intent: rule.intent, params });
        break;
      }
    }
  }

  const navHit = regexHits.find((h) => h.intent === 'navigate');
  if (navHit) {
    return {
      intent: 'navigate',
      confidence: 0.92,
      params: navHit.params,
    };
  }

  if (regexHits.length === 1) {
    return {
      intent: regexHits[0].intent,
      confidence: 0.92,
      params: regexHits[0].params,
    };
  }

  if (regexHits.length >= 2) {
    // e.g. "read currency" or "stop and repeat" -> ask clarification in [0.4, 0.7)
    return {
      intent: regexHits[0].intent,
      confidence: 0.58,
      params: regexHits[0].params,
      candidates: [
        { intent: regexHits[0].intent, confidence: 0.58 },
        { intent: regexHits[1].intent, confidence: 0.54 },
      ],
    };
  }

  // Stage B: Fuzzy matching with Fuse.js
  const fuzzyResults = fuse.search(normalized);
  if (fuzzyResults.length === 0) {
    return { intent: null, confidence: 0.1, params: {} };
  }

  // Deduplicate by intent, keeping best confidence per intent
  const bestByIntent = new Map<IntentName, number>();
  for (const r of fuzzyResults) {
    const conf = Math.max(0, Math.min(1, 1 - (r.score ?? 1)));
    const prev = bestByIntent.get(r.item.intent) ?? 0;
    if (conf > prev) {
      bestByIntent.set(r.item.intent, conf);
    }
  }

  const sorted = Array.from(bestByIntent.entries())
    .map(([intent, confidence]) => ({ intent, confidence }))
    .sort((a, b) => b.confidence - a.confidence);

  const top1 = sorted[0];
  const top2 = sorted[1];

  if (top1.confidence < 0.4) {
    return { intent: null, confidence: top1.confidence, params: {} };
  }

  if (top1.confidence >= 0.7) {
    // If a second distinct intent is nearly tied, treat as ambiguous
    if (top2 && top1.confidence - top2.confidence < 0.08 && top1.confidence < 0.85) {
      return {
        intent: top1.intent,
        confidence: 0.62,
        params: {},
        candidates: [
          { intent: top1.intent, confidence: 0.62 },
          { intent: top2.intent, confidence: 0.58 },
        ],
      };
    }
    return {
      intent: top1.intent,
      confidence: Number(top1.confidence.toFixed(2)),
      params: {},
    };
  }

  // Between 0.4 and 0.7 -> ambiguous
  const fallbackSecond: IntentCandidate = top2 ?? {
    intent: top1.intent === 'describe_scene' ? 'detect_objects' : 'describe_scene',
    confidence: 0.42,
  };

  return {
    intent: top1.intent,
    confidence: Number(top1.confidence.toFixed(2)),
    params: {},
    candidates: [top1, fallbackSecond],
  };
}

const QUESTION_WORD_RE =
  /\b(who|what|whats|what's|where|when|why|how|which|whose|whom|is|are|was|were|does|do|did|can|could|will|would)\b/i;

const COMMAND_OR_NEAR_COMMAND_RE =
  /\b(detect|object|objects|around me|on the table|on the desk|find|navigate|navigation|directions?|read|scan|currency|notes?|money|rupees?|check|sos|emergency|stop|cancel|repeat|help|settings?|vibration|wake|hey netra|where am i|time left|what time|what date|weather|rain)\b/i;

/**
 * Guarded fallback check for general AI questions.
 * Requires >= 4 words, a question word, and NO command or near-command match.
 */
export function shouldRouteToAskAi(rawTranscript: string, matched: IntentMatchResult): boolean {
  if (matched.intent !== null && matched.intent !== 'ask_ai') {
    return false;
  }
  const norm = rawTranscript.toLowerCase().trim();
  const words = norm.split(/\s+/).filter(Boolean);
  if (words.length < 4) return false;
  if (!QUESTION_WORD_RE.test(norm)) return false;
  if (COMMAND_OR_NEAR_COMMAND_RE.test(norm)) return false;
  return true;
}
