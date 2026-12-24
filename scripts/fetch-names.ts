/**
 * Updates data/names.json from public sources and checks the Conditional Access schema. No sign-in needed.
 * What Roy has to know goes to files in the folder REPORT_DIR, or to the screen. The rules are in names.ts.
 *
 * Usage: npm run fetch-names
 */

import * as fs from 'fs';
import * as path from 'path';
import { serialize, splitReport, updateNames, validateNames, type Source } from './names';

const NAMES_FILE = path.resolve(__dirname, '..', 'data', 'names.json');
const STATE_FILE = path.resolve(__dirname, 'names-state.json');

async function download({ url }: Source): Promise<string> {
  // Six slow sources take at most 9 minutes together, within the 15 minutes of the job.
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
      if (!response.ok) throw new Error(`the download failed with HTTP ${response.status}`);
      return await response.text();
    } catch (error) {
      if (attempt === 3) throw error;
      await new Promise((resolve) => setTimeout(resolve, attempt * 10_000));
    }
  }
}

function writeIfChanged(file: string, text: string): void {
  const changed = !fs.existsSync(file) || fs.readFileSync(file, 'utf-8') !== text;
  if (changed) fs.writeFileSync(file, text, 'utf-8');
  console.log(`${path.basename(file)}: ${changed ? 'updated' : 'unchanged'}`);
}

async function main() {
  // A missing or damaged names.json stops the run: starting again from the sources would lose the reviewed names.
  const current = JSON.parse(fs.readFileSync(NAMES_FILE, 'utf-8'));
  validateNames(current);
  const currentState = fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, 'utf-8')) : {};

  const { names, state, report, added } = await updateNames(current, currentState, download);
  for (const line of added) console.log(`Added ${line}`);

  writeIfChanged(NAMES_FILE, serialize(names));
  writeIfChanged(STATE_FILE, serialize(state));
  const folder = process.env.REPORT_DIR;
  if (folder) {
    fs.mkdirSync(folder, { recursive: true });
    splitReport(report).forEach((part, i) => fs.writeFileSync(path.join(folder, `${String(i + 1).padStart(3, '0')}.md`), part, 'utf-8'));
  } else if (report.length) console.log(`\n${report.join('\n\n')}`);
}

main().catch((error) => {
  console.error('Fatal error:', error);
  process.exit(1);
});
