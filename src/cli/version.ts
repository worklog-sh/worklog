import fs from 'node:fs';

let cached: string | undefined;

/** Reads the version from package.json (same relative path from src/ and dist/). */
export const cliVersion = (): string => {
  if (cached === undefined) {
    const raw: unknown = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
    const version = typeof raw === 'object' && raw !== null && 'version' in raw ? raw.version : undefined;
    cached = typeof version === 'string' ? version : '0.0.0';
  }
  return cached;
};
