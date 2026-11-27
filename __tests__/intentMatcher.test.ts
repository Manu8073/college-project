import { IntentName, matchIntent, normalizeTranscript } from '../src/core/intentMatcher';

describe('normalizeTranscript', () => {
  test('lowercases and strips punctuation and filler words', () => {
    expect(normalizeTranscript('Hey Netra, please read this!!')).toBe('read this');
    expect(normalizeTranscript('  Uh... can you, like, check currency? ')).toBe('like check currency');
    expect(normalizeTranscript('कृपया ज़रा क्या लिखा है बताओ?')).toBe('क्या लिखा है');
    expect(normalizeTranscript('ದಯವಿಟ್ಟು ಸ್ವಲ್ಪ ಇದನ್ನು ಓದಿ!')).toBe('ಇದನ್ನು ಓದಿ');
  });
});

describe('intentMatcher — 10 intents across English, Hindi (Roman + Devanagari), Kannada (Roman + Kannada)', () => {
  const cases: Array<[string, IntentName]> = [
    // 1. read_text (10)
    ['read this text', 'read_text'],
    ['read it to me', 'read_text'],
    ['what does the sign say', 'read_text'],
    ['scan text', 'read_text'],
    ['padh ke batao', 'read_text'],
    ['kya likha hai', 'read_text'],
    ['क्या लिखा है', 'read_text'],
    ['पढ़ो', 'read_text'],
    ['idanna odi', 'read_text'],
    ['ಇದನ್ನು ಓದಿ', 'read_text'],

    // 2. check_currency (10)
    ['check currency', 'check_currency'],
    ['how much money is this', 'check_currency'],
    ['which note is this', 'check_currency'],
    ['count cash', 'check_currency'],
    ['kitne ka note hai', 'check_currency'],
    ['kaun sa note', 'check_currency'],
    ['कितने का नोट है', 'check_currency'],
    ['पैसे गिनो', 'check_currency'],
    ['eshtu rupayi note', 'check_currency'],
    ['ಎಷ್ಟು ರೂಪಾಯಿ ನೋಟು', 'check_currency'],

    // 3. detect_objects (10)
    ['detect objects', 'detect_objects'],
    ['any obstacle ahead', 'detect_objects'],
    ['is the path clear', 'detect_objects'],
    ['watch out anything in front', 'detect_objects'],
    ['aage kya hai', 'detect_objects'],
    ['rasta saaf hai kya', 'detect_objects'],
    ['आगे क्या है', 'detect_objects'],
    ['रास्ता साफ है क्या', 'detect_objects'],
    ['munde en ide', 'detect_objects'],
    ['ಮುಂದೆ ಏನಿದೆ', 'detect_objects'],

    // 4. describe_scene (10)
    ['describe the scene', 'describe_scene'],
    ['what do you see', 'describe_scene'],
    ['what is around me', 'describe_scene'],
    ['explain scene', 'describe_scene'],
    ['aas paas kya dikh raha hai', 'describe_scene'],
    ['charo taraf kya hai', 'describe_scene'],
    ['आस पास क्या दिख रहा है', 'describe_scene'],
    ['दृश्य बताओ', 'describe_scene'],
    ['sutta mutta en kanistide', 'describe_scene'],
    ['ಸುತ್ತಮುತ್ತ ಏನು ಕಾಣುತ್ತಿದೆ', 'describe_scene'],

    // 5. navigate (10)
    ['navigate to central station', 'navigate'],
    ['give me directions to hospital', 'navigate'],
    ['take me to the park', 'navigate'],
    ['way to metro station', 'navigate'],
    ['station ka rasta batao', 'navigate'],
    ['mujhe ghar le chalo', 'navigate'],
    ['रास्ता दिखाओ', 'navigate'],
    ['मुझे ले चलो', 'navigate'],
    ['dari torisi', 'navigate'],
    ['ದಾರಿ ತೋರಿಸಿ', 'navigate'],

    // 6. stop (English, Hindi, Kannada — Roman + native)
    ['stop', 'stop'],
    ['ok stop', 'stop'],
    ['done', 'stop'],
    ['enough', 'stop'],
    ["that's enough", 'stop'],
    ['quit', 'stop'],
    ['cancel', 'stop'],
    ['be quiet', 'stop'],
    ['shut up', 'stop'],
    ['bas', 'stop'],
    ['ruko', 'stop'],
    ['band karo', 'stop'],
    ['बस', 'stop'],
    ['रुको', 'stop'],
    ['बंद करो', 'stop'],
    ['saku', 'stop'],
    ['nillisu', 'stop'],
    ['nillisi', 'stop'],
    ['ಸಾಕು', 'stop'],
    ['ನಿಲ್ಲಿಸು', 'stop'],
    ['ನಿಲ್ಲಿಸಿ', 'stop'],

    // 7. repeat (10)
    ['repeat', 'repeat'],
    ['say that again', 'repeat'],
    ['once more', 'repeat'],
    ['pardon', 'repeat'],
    ['phir se bolo', 'repeat'],
    ['dobara kaho', 'repeat'],
    ['फिर से बोलो', 'repeat'],
    ['दोबारा कहो', 'repeat'],
    ['matte heli', 'repeat'],
    ['ಮತ್ತೆ ಹೇಳಿ', 'repeat'],

    // 8. help (10)
    ['help', 'help'],
    ['what can you do', 'help'],
    ['list commands', 'help'],
    ['instructions', 'help'],
    ['madad karo', 'help'],
    ['sahayata chahiye', 'help'],
    ['मदद करो', 'help'],
    ['सहायता', 'help'],
    ['sahaya madi', 'help'],
    ['ಸಹಾಯ ಮಾಡಿ', 'help'],

    // 9. where_am_i (10)
    ['where am i', 'where_am_i'],
    ['my current location', 'where_am_i'],
    ['which street is this', 'where_am_i'],
    ['what is my address', 'where_am_i'],
    ['main kahan hun', 'where_am_i'],
    ['meri location kya hai', 'where_am_i'],
    ['मैं कहाँ हूँ', 'where_am_i'],
    ['मेरी लोकेशन', 'where_am_i'],
    ['nanu elli iddini', 'where_am_i'],
    ['ನಾನು ಎಲ್ಲಿದ್ದೀನಿ', 'where_am_i'],

    // 10. time_left (10)
    ['time left', 'time_left'],
    ['how much time left', 'time_left'],
    ['how long until we arrive', 'time_left'],
    ['eta', 'time_left'],
    ['kitna time bacha hai', 'time_left'],
    ['kitna samay lagega', 'time_left'],
    ['कितना समय बचा है', 'time_left'],
    ['कितनी देर लगेगी', 'time_left'],
    ['eshtu samaya ulidide', 'time_left'],
    ['ಎಷ್ಟು ಸಮಯ ಉಳಿದಿದೆ', 'time_left'],
  ];

  test.each(cases)('matches "%s" -> %s (confidence >= 0.7)', (phrase, expectedIntent) => {
    const res = matchIntent(phrase);
    expect(res.intent).toBe(expectedIntent);
    expect(res.confidence).toBeGreaterThanOrEqual(0.7);
  });
});

describe('intentMatcher — typos (fuzzy), noise words, params, ambiguity, gibberish', () => {
  const typoCases: Array<[string, IntentName]> = [
    ['reed text', 'read_text'],
    ['chek curency', 'check_currency'],
    ['detct objcts', 'detect_objects'],
    ['dscribe scene', 'describe_scene'],
    ['navgate to', 'navigate'],
    ['repaet', 'repeat'],
    ['whre am i', 'where_am_i'],
    ['tme left', 'time_left'],
  ];

  test.each(typoCases)('fuzzy matches typo "%s" -> %s', (phrase, expectedIntent) => {
    const res = matchIntent(phrase);
    expect(res.intent).toBe(expectedIntent);
    expect(res.confidence).toBeGreaterThanOrEqual(0.4);
  });

  const noisyCases: Array<[string, IntentName]> = [
    ['Hey Netra please uh can you read this?', 'read_text'],
    ['Netra bhaiya zara batana kitne ka note hai!', 'check_currency'],
    ['Dayavittu anna munde en ide heli!!', 'detect_objects'],
    ['Ok Netra, kindly tell me where am i...', 'where_am_i'],
    ['Um, Netra, please repeat!!', 'repeat'],
  ];

  test.each(noisyCases)('strips noise & filler words for "%s" -> %s', (phrase, expectedIntent) => {
    const res = matchIntent(phrase);
    expect(res.intent).toBe(expectedIntent);
    expect(res.confidence).toBeGreaterThanOrEqual(0.7);
  });

  test('extracts destination param for navigate', () => {
    const res = matchIntent('Hey Netra navigate to Majestic Metro Station');
    expect(res.intent).toBe('navigate');
    expect(res.confidence).toBeGreaterThanOrEqual(0.7);
    expect(res.params.destination).toBe('majestic metro station');
  });

  const ambiguousCases = [
    'check',
    'read currency',
    'look',
    'stop and repeat',
    'batao',
    'nodu',
  ];

  test.each(ambiguousCases)('returns medium confidence (0.4..0.7) with 2 candidates for "%s"', (phrase) => {
    const res = matchIntent(phrase);
    expect(res.confidence).toBeGreaterThanOrEqual(0.4);
    expect(res.confidence).toBeLessThan(0.7);
    expect(res.candidates).toBeDefined();
    expect(res.candidates!.length).toBeGreaterThanOrEqual(2);
  });

  const gibberishCases = [
    '',
    '   ',
    '!!! ??? ...',
    'asdfghjkl qwerty zxcvbnm',
    'blorgflorp zzzxxxvvv',
    '1234567890 987654321',
    'xylophone quantum entanglement',
    'purple elephant dancing sideways',
  ];

  test.each(gibberishCases)('returns no match (confidence < 0.4) for gibberish "%s"', (phrase) => {
    const res = matchIntent(phrase);
    expect(res.intent).toBeNull();
    expect(res.confidence).toBeLessThan(0.4);
  });
});
