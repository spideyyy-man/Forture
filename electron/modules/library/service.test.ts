// @vitest-environment node

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SavedProject } from '../../../src/types/index';

const electronMock = vi.hoisted(() => ({ app: { getPath: vi.fn() } }));

vi.mock('electron', () => electronMock);

import { getProjects, saveProject } from './service';

describe('library service', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'screenforge-library-'));
    electronMock.app.getPath.mockReturnValue(tempDir);
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  async function makeProject(): Promise<SavedProject> {
    const filePath = path.join(tempDir, 'screen.webm');
    const cameraPath = path.join(tempDir, 'camera.webm');
    await fs.writeFile(filePath, 'screen');
    await fs.writeFile(cameraPath, 'camera');
    return {
      id: 'project-1',
      title: 'Demo',
      savedAt: '2026-01-01T00:00:00.000Z',
      result: {
        filePath,
        cameraPath,
        duration: 1,
        recordingArea: { x: 0, y: 0, width: 640, height: 360 },
      },
    } as SavedProject;
  }

  it('keeps the other projects when one file is corrupt', async () => {
    await saveProject(await makeProject());
    await fs.writeFile(path.join(tempDir, 'projects', 'broken.json'), '{"id":');
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    expect((await getProjects()).map((project) => project.id)).toEqual(['project-1']);
  });

  it('keeps the saved camera file when a save drops it, so undo can restore it', async () => {
    const saved = await saveProject(await makeProject());
    const cameraPath = saved.result.cameraPath as string;

    await saveProject({ ...saved, result: { ...saved.result, cameraPath: undefined } });
    const restored = await saveProject(saved);

    expect(await fs.readFile(restored.result.cameraPath as string, 'utf8')).toBe('camera');
    expect(restored.result.cameraPath).toBe(cameraPath);
  });
});
