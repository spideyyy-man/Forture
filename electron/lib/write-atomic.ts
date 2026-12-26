import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

/** Writes then renames, so a crash or full disk mid-write leaves the old file intact. */
export async function writeFileAtomic(filePath: string, data: string): Promise<void> {
  const partial = `${filePath}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(partial, data, 'utf8');
    await fs.rename(partial, filePath);
  } finally {
    await fs.rm(partial, { force: true }).catch((): void => undefined);
  }
}
