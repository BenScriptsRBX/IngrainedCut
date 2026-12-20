// The usage log on this computer (usageStats.mjs does the counting). Token counts only, never messages.
import fs from 'node:fs';
import path from 'node:path';
import { userDataDir } from './paths.mjs';
import { addUsage, summarizeUsage } from './usageStats.mjs';

const file = () => path.join(userDataDir(), 'usage.json');

function read() {
  try {
    return JSON.parse(fs.readFileSync(file(), 'utf8'));
  } catch {
    return { days: {} };
  }
}

/** Counting must never break a chat turn, so a failed write is only logged. */
export function recordUsage(provider, usage) {
  if (!usage) return;
  try {
    fs.mkdirSync(userDataDir(), { recursive: true });
    const tmp = `${file()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(addUsage(read(), provider, usage)));
    fs.renameSync(tmp, file());
  } catch (e) {
    console.error('usage log', e.message);
  }
}

export const usageSummary = () => summarizeUsage(read());
