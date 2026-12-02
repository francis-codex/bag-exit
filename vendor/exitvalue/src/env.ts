import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';

// Server-side only. Keys live in ~/.config/longtail/.env (or the process env), never in a repo.
let cache: Record<string, string> | null = null;
export function env(k: string): string {
  if (!cache) {
    cache = {};
    try {
      for (const l of readFileSync(`${homedir()}/.config/longtail/.env`, 'utf8').split('\n')) {
        const i = l.indexOf('=');
        if (i > 0) cache[l.slice(0, i).trim()] = l.slice(i + 1).trim();
      }
    } catch {}
  }
  const v = process.env[k] ?? cache[k];
  if (!v) throw new Error(`missing ${k}`);
  return v;
}
