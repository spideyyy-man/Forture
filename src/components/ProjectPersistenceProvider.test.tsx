import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useStore } from '../store';
import type { SavedProject } from '../types';
import { ProjectPersistenceProvider, useProjectPersistence } from './ProjectPersistenceProvider';

vi.mock('src/lib/pixi/previewThumbnail', () => ({ capturePreviewThumbnailCanvas: () => null }));
vi.mock('src/lib/utils', async (original) => ({
  ...(await original<typeof import('src/lib/utils')>()),
  captureProjectThumbnail: () => null,
}));

let flush: (forNewRecording: boolean) => void;
let hook: { current: ReturnType<typeof useProjectPersistence> };
const saveProject = vi.fn();
const reportFlushed = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  saveProject.mockImplementation((project: SavedProject) => Promise.resolve(project));
  Object.defineProperty(window, 'forture', {
    configurable: true,
    value: {
      saveProject,
      reportFlushed,
      onFlushBeforeQuit: (cb: typeof flush) => {
        flush = cb;
        return () => undefined;
      },
    },
  });
  useStore.setState({
    recordingResult: { filePath: '/tmp/a.mp4', duration: 5 } as never,
    currentProjectId: null,
    savedProjects: [],
  });
  hook = renderHook(useProjectPersistence, {
    wrapper: ({ children }) => (
      <ProjectPersistenceProvider videoRef={{ current: null }}>
        {children}
      </ProjectPersistenceProvider>
    ),
  }).result;
});
afterEach(cleanup);

it('saves a new recording at once, under a date name no other project has', async () => {
  await act(() => hook.current.beginNewRecording());
  const first = saveProject.mock.calls[0][0].name;
  expect(first).toMatch(/^Recording .*\d/);
  expect(hook.current.titlePopoverOpen).toBe(false);
  expect(hook.current.hasUnsavedChanges).toBe(false);

  useStore.setState({ currentProjectId: null });
  await act(() => hook.current.beginNewRecording());
  expect(saveProject.mock.calls[1][0].name).toBe(`${first} (2)`);
});

it('counts a new recording as unsaved while its save fails, and retries on quit', async () => {
  saveProject.mockRejectedValue(new Error('disk full'));
  useStore.setState({ isAppendMode: true, appendStartTime: 5 });

  await act(async () => expect(await hook.current.beginNewRecording()).toBe(false));
  expect(hook.current.hasUnsavedChanges).toBe(true);

  saveProject.mockImplementation((project: SavedProject) => Promise.resolve(project));
  act(() => flush(true));
  await waitFor(() => expect(reportFlushed).toHaveBeenLastCalledWith(true));
  expect(saveProject).toHaveBeenCalledTimes(2);
  expect(useStore.getState()).toMatchObject({ isAppendMode: false, appendStartTime: null });
});

it('saves again when an edit lands while a save is running', async () => {
  let finish = () => undefined as void;
  saveProject.mockImplementationOnce(
    (project: SavedProject) =>
      new Promise((resolve) => {
        finish = () => resolve(project);
      }),
  );
  act(() => void hook.current.submitTitle('Mine'));
  await waitFor(() => expect(saveProject).toHaveBeenCalledTimes(1));

  act(() => useStore.setState((s) => ({ editVersion: s.editVersion + 1 })));
  act(() => flush(false));
  await act(async () => finish());
  await waitFor(() => expect(reportFlushed).toHaveBeenLastCalledWith(true));
  expect(saveProject).toHaveBeenCalledTimes(2);
});
