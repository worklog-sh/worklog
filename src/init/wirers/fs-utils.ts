import fs from 'node:fs/promises';
import path from 'node:path';

/** Reads a UTF-8 file if present, returning undefined on ENOENT. */
export const readOptionalFile = async (filePath: string): Promise<string | undefined> => {
  try {
    return await fs.readFile(filePath, 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
};

/** Writes a file atomically via a same-directory temporary file and rename. */
export const writeFileAtomic = async (filePath: string, content: string): Promise<void> => {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.worklog-tmp-${process.pid}-${Date.now()}`;
  try {
    await fs.writeFile(tempPath, content, 'utf8');
    await fs.rename(tempPath, filePath);
  } catch (error) {
    await fs.unlink(tempPath).catch(() => undefined);
    throw error;
  }
};
