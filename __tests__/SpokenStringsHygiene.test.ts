import * as fs from 'fs';
import * as path from 'path';

const ROOT_DIR = path.resolve(__dirname, '..');
const FORBIDDEN_PATTERN = /\b(tap|click|press the|button)\b/i;

function collectSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
      collectSourceFiles(full, out);
    } else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.includes('.test.')) {
      out.push(full);
    }
  }
  return out;
}

describe('N1d Spoken Strings Hygiene', () => {
  it('contains no spoken string instructing user to tap, click, press the, or use a button', () => {
    const files = [path.join(ROOT_DIR, 'App.tsx'), ...collectSourceFiles(path.join(ROOT_DIR, 'src'))];
    const violations: string[] = [];

    // Match common speech call sites with a string literal first argument
    const speechCallRegex =
      /\b(?:speakCue|speakDirect|speakAndWait|SpeechQueueManager\.speak|announce|onInitFailSpeakOnce|deps\.speak|_speak)\s*\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g;

    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      let match: RegExpExecArray | null;
      while ((match = speechCallRegex.exec(content)) !== null) {
        const spokenText = match[2];
        if (FORBIDDEN_PATTERN.test(spokenText)) {
          const rel = path.relative(ROOT_DIR, file);
          violations.push(`${rel}: "${spokenText}"`);
        }
      }
    }

    expect(violations).toEqual([]);
  });
});
