import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export type WriteFileAtomicOptions = {
  /** Maximum permission mask to enforce on POSIX (e.g. 0o600 for files with secrets). */
  readonly maxMode?: number;
  /** Default mode when creating a new file (otherwise preserves existing mode). */
  readonly defaultMode?: number;
};

export type SafeTargetCheck =
  | { readonly safe: true }
  | { readonly safe: false; readonly reason: string };

const errorCode = (error: unknown): unknown => {
  return error instanceof Error && 'code' in error ? error.code : undefined;
};

const realpathOrNearest = async (targetPath: string): Promise<string> => {
  const resolved = path.resolve(targetPath);
  try {
    return await fs.realpath(resolved);
  } catch {
    const parent = path.dirname(resolved);
    if (parent === resolved) {
      return resolved;
    }
    return path.join(await realpathOrNearest(parent), path.basename(resolved));
  }
};

const isInsideOrEqual = (root: string, candidate: string): boolean => {
  const rel = path.relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/** Rejects symlinks at the target file and any symlink/non-directory ancestor escaping `allowedRoot`. */
export const checkSafeTargetPath = async (
  targetPath: string,
  allowedRoot?: string,
): Promise<SafeTargetCheck> => {
  const resolved = path.resolve(targetPath);
  try {
    const stat = await fs.lstat(resolved);
    if (stat.isSymbolicLink()) {
      return { safe: false, reason: 'Target is a symbolic link (left untouched for safety)' };
    }
    if (!stat.isFile()) {
      return { safe: false, reason: 'Target is not a regular file (left untouched for safety)' };
    }
  } catch (error) {
    const code = errorCode(error);
    if (code === 'ENOTDIR' || code === 'ELOOP') {
      return { safe: false, reason: 'Target path traverses an invalid or cyclic link (left untouched for safety)' };
    }
    if (code !== 'ENOENT') {
      throw error;
    }
  }

  if (allowedRoot !== undefined) {
    const resolvedRoot = path.resolve(allowedRoot);
    const parentDir = path.dirname(resolved);
    if (!isInsideOrEqual(resolvedRoot, parentDir)) {
      return { safe: false, reason: 'Target parent resolves outside expected root (left untouched for safety)' };
    }

    const relParent = path.relative(resolvedRoot, parentDir);
    if (relParent !== '') {
      let current = resolvedRoot;
      for (const segment of relParent.split(path.sep)) {
        current = path.join(current, segment);
        try {
          const stat = await fs.lstat(current);
          if (stat.isSymbolicLink() || !stat.isDirectory()) {
            return { safe: false, reason: 'Target parent traverses a symlink or non-directory (left untouched for safety)' };
          }
        } catch (error) {
          const code = errorCode(error);
          if (code === 'ENOENT') {
            break;
          }
          if (code === 'ENOTDIR' || code === 'ELOOP') {
            return { safe: false, reason: 'Target parent traverses an invalid or cyclic link (left untouched for safety)' };
          }
          throw error;
        }
      }
    }

    const [realRoot, realParent] = await Promise.all([
      realpathOrNearest(resolvedRoot),
      realpathOrNearest(parentDir),
    ]);
    if (!isInsideOrEqual(realRoot, realParent)) {
      return { safe: false, reason: 'Target parent resolves outside expected root (left untouched for safety)' };
    }
  }

  return { safe: true };
};

/** Reads a UTF-8 file if present, returning undefined on ENOENT. */
export const readOptionalFile = async (filePath: string): Promise<string | undefined> => {
  try {
    return await fs.readFile(filePath, 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
};

const resolveWriteMode = async (filePath: string, options: WriteFileAtomicOptions): Promise<number | undefined> => {
  if (process.platform === 'win32') {
    return undefined;
  }
  let existingMode: number | undefined;
  try {
    const stat = await fs.lstat(filePath);
    if (!stat.isSymbolicLink()) {
      existingMode = stat.mode & 0o777;
    }
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') {
      throw error;
    }
  }

  const baseMode = existingMode ?? options.defaultMode;
  if (options.maxMode !== undefined) {
    return baseMode === undefined ? options.maxMode : baseMode & options.maxMode;
  }
  return baseMode;
};

/** Writes a file atomically via an exclusive same-directory temp file, preserving or tightening permissions. */
export const writeFileAtomic = async (
  filePath: string,
  content: string,
  options: WriteFileAtomicOptions = {},
): Promise<void> => {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const mode = await resolveWriteMode(filePath, options);
  const tempPath = `${filePath}.worklog-tmp-${process.pid}-${randomBytes(8).toString('hex')}`;
  try {
    await fs.writeFile(tempPath, content, {
      encoding: 'utf8',
      flag: 'wx',
      ...(mode === undefined ? {} : { mode }),
    });
    if (mode !== undefined) {
      await fs.chmod(tempPath, mode);
    }
    await fs.rename(tempPath, filePath);
  } catch (error) {
    await fs.unlink(tempPath).catch(() => undefined);
    throw error;
  }
};
