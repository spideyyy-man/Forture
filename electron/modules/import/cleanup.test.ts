// @vitest-environment node
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

const dirs = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({ app: { getPath: () => dirs.userData }, dialog: {} }));
vi.mock('../export/service', () => ({ isTruncatedMedia: vi.fn(), probeExportSource: vi.fn() }));

import { removeUnusedImports } from './service';

describe('removeUnusedImports', () => {
  afterAll(async () => {
    await fs.rm(dirs.userData, { recursive: true, force: true });
  });

  it('removes only old copies that no project mentions', async () => {
    dirs.userData = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-imports-'));
    const imports = path.join(dirs.userData, 'imports');
    await fs.mkdir(imports);
    await fs.mkdir(path.join(dirs.userData, 'projects'));
    await fs.writeFile(path.join(imports, 'import-used.mp4'), 'a');
    await fs.writeFile(path.join(imports, 'import-orphan.mp4'), 'b');
    await fs.writeFile(
      path.join(dirs.userData, 'projects', 'p.json'),
      JSON.stringify({ result: { filePath: path.join(imports, 'import-used.mp4') } }),
    );

    await removeUnusedImports();
    expect(await fs.readdir(imports)).toHaveLength(2);

    await removeUnusedImports(Date.now() + 48 * 3_600_000);
    expect(await fs.readdir(imports)).toEqual(['import-used.mp4']);
  });
});
