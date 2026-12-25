import fs from 'node:fs/promises';
import path from 'node:path';
import { app } from 'electron';
import type { SavedProject, StoredProjectLike } from '../../../src/types/index';
import { normalizeSavedProject } from '../../../src/lib/effects/frame';

const projectsDir = () => path.join(app.getPath('userData'), 'projects');
const projectAssetsDir = () => path.join(projectsDir(), 'assets');

type ManagedAssetKind = 'recording' | 'audio' | 'systemAudio' | 'microphone' | 'camera';

function getManagedAssetStem(projectId: string, kind: ManagedAssetKind): string {
  switch (kind) {
    case 'recording':
      return projectId;
    case 'audio':
      return `${projectId}-audio`;
    case 'systemAudio':
      return `${projectId}-system-audio`;
    case 'microphone':
      return `${projectId}-microphone`;
    case 'camera':
      return `${projectId}-camera`;
  }
}

function getFallbackExtension(kind: ManagedAssetKind): string {
  switch (kind) {
    case 'recording':
    case 'audio':
    case 'microphone':
    case 'camera':
      return '.webm';
    case 'systemAudio':
      return '.flac';
  }
}

async function removeManagedAssetVariants(
  projectId: string,
  kind: ManagedAssetKind,
): Promise<void> {
  const dir = projectAssetsDir();
  const stem = getManagedAssetStem(projectId, kind);
  const files = await fs.readdir(dir).catch(() => []);

  await Promise.all(
    files
      .filter((name) => name.startsWith(`${stem}.`))
      .map((name) => fs.unlink(path.join(dir, name)).catch(() => undefined)),
  );
}

async function persistProjectAsset(
  projectId: string,
  kind: ManagedAssetKind,
  sourcePath: string | undefined,
): Promise<string | undefined> {
  // Keep the managed file: removing a track is undoable. deleteProject reclaims it.
  if (!sourcePath) {
    return undefined;
  }

  await fs.mkdir(projectAssetsDir(), { recursive: true });

  const extension = path.extname(sourcePath) || getFallbackExtension(kind);
  const destinationPath = path.join(
    projectAssetsDir(),
    `${getManagedAssetStem(projectId, kind)}${extension}`,
  );

  if (path.resolve(sourcePath) === path.resolve(destinationPath)) {
    return destinationPath;
  }

  // Autosave runs this often: skip an unchanged file, and never write over the good copy in
  // place, so a full disk or a quit mid-copy leaves the previous one intact.
  const [source, saved] = await Promise.all([
    fs.stat(sourcePath).catch((): null => null),
    fs.stat(destinationPath).catch((): null => null),
  ]);
  if (!source || !saved || source.size !== saved.size || source.mtimeMs > saved.mtimeMs) {
    const partial = `${destinationPath}.tmp`;
    try {
      await fs.copyFile(sourcePath, partial);
      await fs.rename(partial, destinationPath);
    } finally {
      await fs.rm(partial, { force: true }).catch((): void => undefined);
    }
  }
  // Older copies with another extension stay: undo can bring them back. deleteProject reclaims them.
  return destinationPath;
}

export async function initializeLibrary(): Promise<void> {
  await fs.mkdir(projectAssetsDir(), { recursive: true });
}

export async function getProjects(): Promise<SavedProject[]> {
  const dir = projectsDir();

  try {
    const files = await fs.readdir(dir);
    const jsonFiles = files.filter((f) => f.endsWith('.json'));
    const loaded = await Promise.all(
      jsonFiles.map(async (f) => {
        // One unreadable project must not hide the rest of the library.
        try {
          const raw = await fs.readFile(path.join(dir, f), 'utf8');
          return normalizeSavedProject(JSON.parse(raw) as StoredProjectLike);
        } catch (error) {
          console.error(`[library] skipped unreadable project ${f}:`, error);
          return null;
        }
      }),
    );
    const projects = loaded.filter((project) => project !== null);
    return projects.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  } catch {
    return [];
  }
}

export async function saveProject(project: SavedProject): Promise<SavedProject> {
  const dir = projectsDir();
  const filePath = path.join(dir, `${project.id}.json`);
  const normalized = normalizeSavedProject(project);

  await initializeLibrary();

  // The untouched files behind a cleaned voice or a blurred camera, first and under the names
  // they had before: the processed copies have another extension.
  const { originalMicrophonePath, originalAudioPath, originalCameraPath } = normalized.result;
  const originals = {
    originalMicrophonePath: await persistProjectAsset(
      normalized.id,
      'microphone',
      originalMicrophonePath,
    ),
    originalAudioPath:
      originalAudioPath && (await persistProjectAsset(normalized.id, 'audio', originalAudioPath)),
    originalCameraPath: await persistProjectAsset(normalized.id, 'camera', originalCameraPath),
  };

  const [
    filePathPersisted,
    audioPathPersisted,
    systemAudioPathPersisted,
    microphonePathPersisted,
    cameraPathPersisted,
  ] = await Promise.all([
    persistProjectAsset(normalized.id, 'recording', normalized.result.filePath),
    persistProjectAsset(normalized.id, 'audio', normalized.result.audioPath),
    persistProjectAsset(normalized.id, 'systemAudio', normalized.result.systemAudioPath),
    persistProjectAsset(normalized.id, 'microphone', normalized.result.microphonePath),
    persistProjectAsset(normalized.id, 'camera', normalized.result.cameraPath),
  ]);

  const persisted = normalizeSavedProject({
    ...normalized,
    result: {
      ...normalized.result,
      filePath: filePathPersisted ?? normalized.result.filePath,
      audioPath: audioPathPersisted,
      systemAudioPath: systemAudioPathPersisted,
      microphonePath: microphonePathPersisted,
      cameraPath: cameraPathPersisted,
      ...originals,
    },
  });

  // Write then rename, so a crash mid-save leaves the previous project intact.
  const tempPath = `${filePath}.tmp`;
  await fs.writeFile(tempPath, JSON.stringify(persisted), 'utf8');
  await fs.rename(tempPath, filePath);

  return persisted;
}

export async function deleteProject(id: string): Promise<void> {
  const filePath = path.join(projectsDir(), `${id}.json`);

  await Promise.all([
    fs.unlink(filePath).catch(() => {
      /* ignore missing file */
    }),
    removeManagedAssetVariants(id, 'recording'),
    removeManagedAssetVariants(id, 'audio'),
    removeManagedAssetVariants(id, 'systemAudio'),
    removeManagedAssetVariants(id, 'microphone'),
    removeManagedAssetVariants(id, 'camera'),
  ]);
}
