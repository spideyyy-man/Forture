// @vitest-environment node
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { writeFileAtomic } from './write-atomic';

describe('writeFileAtomic', () => {
  it('keeps the old file when the write fails and leaves no partial behind', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-atomic-'));
    const file = path.join(dir, 'settings.json');
    await writeFileAtomic(file, 'old');
    const rename = vi.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('ENOSPC'));

    await expect(writeFileAtomic(file, 'new')).rejects.toThrow('ENOSPC');

    expect(await fs.readFile(file, 'utf8')).toBe('old');
    expect(await fs.readdir(dir)).toEqual(['settings.json']);
    rename.mockRestore();
    await fs.rm(dir, { recursive: true, force: true });
  });
});
