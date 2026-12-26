import { useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useStore } from '../../../store';
import { useProjectPersistence } from '../../ProjectPersistenceProvider';

/** A "record more" the user backed out of must not join the next recording to the open project. */
const clearAppendMode = async () => {
  useStore.setState({ isAppendMode: false, appendStartTime: null });
  await window.forture.clearAppendMode().catch(() => undefined);
};

export const useNewRecordingFlow = () => {
  const [showUnsavedWarning, setShowUnsavedWarning] = useState(false);
  const { discardPendingSave, hasUnsavedChanges, isSaving, isTitleRequired } =
    useProjectPersistence();

  const { recordingResult } = useStore(
    useShallow((s) => ({
      recordingResult: s.recordingResult,
    })),
  );

  const { resetEditorSession } = useStore(
    useShallow((s) => ({
      resetEditorSession: s.resetEditorSession,
    })),
  );

  const isUnsaved = recordingResult !== null && (hasUnsavedChanges || isSaving || isTitleRequired);

  const openNewRecording = async () => {
    if (isUnsaved) {
      setShowUnsavedWarning(true);
      return;
    }

    await clearAppendMode();
    window.forture.showToolbar();
  };

  const discardAndOpenNewRecording = async () => {
    discardPendingSave();
    resetEditorSession();
    setShowUnsavedWarning(false);
    await clearAppendMode();
    window.forture.showToolbar();
  };

  return {
    showUnsavedWarning,
    setShowUnsavedWarning,
    openNewRecording,
    discardAndOpenNewRecording,
  };
};
