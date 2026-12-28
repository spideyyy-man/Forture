import { describe, expect, it } from 'vitest';
import type { StoredProjectLike } from '../../../types';
import { DEFAULT_KEYBOARD_SETTINGS } from '../../../store/defaults';
import { DEFAULT_FRAME, getFrameGeometry, normalizeSavedProject } from './analyze';

describe('DEFAULT_FRAME', () => {
  it('shows a new recording exactly as captured, edge to edge', () => {
    expect(DEFAULT_FRAME.background).toMatchObject({
      type: 'solid',
      padding: 0,
      cornerRadius: 0,
      shadowOpacity: 0,
    });
    const geometry = getFrameGeometry(DEFAULT_FRAME, 1280, 800);
    expect(geometry).toMatchObject({ canvasWidth: 1280, canvasHeight: 800 });
    expect(geometry.mediaRect).toEqual({ x: 0, y: 0, width: 1280, height: 800 });
  });
});

describe('normalizeSavedProject', () => {
  it('adds default keyboard settings for older projects', () => {
    const project = normalizeSavedProject({
      id: 'project-1',
      name: 'Old project',
      result: {
        filePath: 'fixture.mp4',
        mouseData: [],
        duration: 3,
        startTime: 1_000,
        recordingArea: { x: 0, y: 0, width: 1280, height: 720 },
      },
      zoomClips: [],
      savedAt: '2026-01-01T00:00:00.000Z',
      thumbnail: '',
    } as StoredProjectLike);

    expect(project.keyboard).toEqual(DEFAULT_KEYBOARD_SETTINGS);
    // Saved before recordings started plain: keeps the look it had.
    expect(project.frame?.background).toMatchObject({ type: 'wallpaper', padding: 0.2 });
  });
});
