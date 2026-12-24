import { app, dialog } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { RecordingResult } from '../../../src/types/index';
import { isTruncatedMedia, probeExportSource } from '../export/service';

const IMPORTS_DIR = () => path.join(app.getPath('userData'), 'imports');

async function ensureImportsDir(): Promise<string> {
  const dir = IMPORTS_DIR();
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

/**
 * Deletes our copies of imported videos that no saved project mentions (a saved project keeps
 * its own copy). Anything recent is left alone, and nothing is deleted if a project can't be read.
 */
export async function removeUnusedImports(now = Date.now()): Promise<void> {
  const projectsDir = path.join(app.getPath('userData'), 'projects');
  let projects: string;
  try {
    const names = await fs.readdir(projectsDir).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        return [] as string[];
      }
      throw error;
    });
    const texts = await Promise.all(
      names
        .filter((name) => name.endsWith('.json'))
        .map((name) => fs.readFile(path.join(projectsDir, name), 'utf8')),
    );
    projects = texts.join('\n');
  } catch {
    return;
  }

  const imports = await fs.readdir(IMPORTS_DIR()).catch((): string[] => []);
  for (const name of imports) {
    if (!name.startsWith('import-') || projects.includes(name)) {
      continue;
    }
    const file = path.join(IMPORTS_DIR(), name);
    const stat = await fs.stat(file).catch((): null => null);
    // A copy can keep its source's modified time, so take the newest of the three.
    if (stat && now - Math.max(stat.mtimeMs, stat.ctimeMs, stat.birthtimeMs) > 24 * 3_600_000) {
      await fs.rm(file, { force: true }).catch((): void => undefined);
    }
  }
}

// Electron 43+ opens dialogs in Downloads unless given a defaultPath, and the
// OS no longer remembers the last folder, so remember it for this session.
let lastImportDir: string | undefined;

export async function pickAndImportVideo(): Promise<RecordingResult | null> {
  const result = await dialog.showOpenDialog({
    title: 'Import Video',
    defaultPath: lastImportDir,
    properties: ['openFile'],
    filters: [{ name: 'Video', extensions: ['mp4', 'mov', 'webm', 'avi', 'mkv', 'm4v'] }],
  });

  if (result.canceled || result.filePaths.length === 0) {
    return null;
  }

  const sourcePath = result.filePaths[0]!;
  lastImportDir = path.dirname(sourcePath);
  return importVideoFromPath(sourcePath);
}

export async function importVideoFromPath(sourcePath: string): Promise<RecordingResult | null> {
  const info = await probeExportSource(sourcePath);

  if (!info.duration || info.duration <= 0) {
    throw new Error('Could not determine video duration from file');
  }

  if (!info.width || !info.height) {
    throw new Error('This file has no video in it');
  }
  if (await isTruncatedMedia(sourcePath)) {
    throw new Error('This video is damaged or was not fully downloaded');
  }
  const { width, height } = info;

  const importsDir = await ensureImportsDir();
  const ext = path.extname(sourcePath).toLowerCase() || '.mp4';
  const destPath = path.join(importsDir, `import-${randomUUID()}${ext}`);

  await fs.copyFile(sourcePath, destPath);

  return {
    filePath: destPath,
    mouseData: [],
    duration: info.duration,
    startTime: Date.now(),
    recordingArea: { x: 0, y: 0, width, height },
    hasEmbeddedAudio: info.hasAudio !== false,
    isImported: true,
  };
}
