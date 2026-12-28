import { AnimatePresence, motion } from 'motion/react';
import { Fragment, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import { toast } from 'sonner';
import { OPENABLE_IMAGE_TYPES, captureFromImageFile } from 'src/lib/screenshot/open-image';
import { trackEvent } from 'src/lib/analytics';
import {
  onOpenSettings,
  takePendingSettings,
  type SettingsSection,
} from 'src/lib/settingsNavigation';
import {
  IconBlur,
  IconCaptions,
  IconChatFeedback,
  IconCommand,
  IconFolder,
  IconKeyboard,
  IconMoreHorizontal,
  IconFilm,
  IconMotion,
  IconMusic3,
  IconCamera,
  IconPhoto,
  IconPlus,
  IconPointer,
  IconPlayerRecord,
  IconText,
  IconUpload,
  IconVideo,
  IconZoom,
  IconSettings,
} from 'src/lib/icons';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '../../lib/ui';
import { useImportVideo } from '../../hooks/useImportVideo';
import type { WidgetTab } from '../../store';
import { useStore } from '../../store';
import ConfirmModal from '../ConfirmModal';
import { WIDGET_LIBRARY_WIDTH_CLASS } from '../layout';
import { CursorWidget } from './_components/CursorWidget';
import { CameraWidget } from './_components/CameraWidget';
import { MaskWidget } from './_components/MaskWidget';
import { NavRail, RailButton } from './_components/NavRail';
import { FrameWidget } from './_components/FrameWidget';
import { KeyboardWidget } from './_components/KeyboardWidget';
import { RecordingWidget } from './_components/RecordingWidget';
import { ZoomWidget } from './_components/ZoomWidget';
import { VideoWidget } from './_components/VideoWidget';
import { CaptionWidget } from './_components/CaptionWidget';
import { TextWidget } from './_components/TextWidget';
import { MusicWidget } from './_components/MusicWidget';
import { MotionWidget } from './_components/MotionWidget';
import { useNewRecordingFlow } from './_hooks/useNewRecordingFlow';
import { FeedbackModal } from './_components/FeedbackModal';
import { ShortcutsModal } from './_components/ShortcutsModal';
import { CreateScenesModal } from './_components/CreateScenesModal';
import { OVERLAY_SCENES_KEY } from './_components/SceneOverlay';
import { SettingsModal } from './_components/SettingsModal';
import { WhatsNewButton } from '../WhatsNew/WhatsNewButton';

type NavItem = { id: WidgetTab; icon: React.ReactNode };

const NAV_ITEMS: NavItem[] = [
  { id: 'recordings', icon: <IconFolder className="size-5" /> },
  { id: 'video', icon: <IconFilm className="size-5" /> },
  { id: 'zoom', icon: <IconZoom className="size-5" /> },
];

const MORE_ITEMS: NavItem[] = [
  { id: 'frame', icon: <IconPhoto className="size-4" /> },
  { id: 'motion', icon: <IconMotion className="size-4" /> },
  { id: 'cursor', icon: <IconPointer className="size-4" /> },
  { id: 'keyboard', icon: <IconKeyboard className="size-4" /> },
  { id: 'camera', icon: <IconVideo className="size-4" /> },
  { id: 'mask', icon: <IconBlur className="size-4" /> },
  { id: 'captions', icon: <IconCaptions className="size-4" /> },
  { id: 'music', icon: <IconMusic3 className="size-4" /> },
  { id: 'text', icon: <IconText className="size-4" /> },
];

const MENU_ITEM_CLASS = 'cursor-pointer gap-2 py-1.5 px-2 text-sm';

const WIDGET_MAP: Record<WidgetTab, React.ReactNode> = {
  recordings: <RecordingWidget />,
  video: <VideoWidget />,
  zoom: <ZoomWidget />,
  motion: <MotionWidget />,
  cursor: <CursorWidget />,
  frame: <FrameWidget />,
  camera: <CameraWidget />,
  mask: <MaskWidget />,
  keyboard: <KeyboardWidget />,
  captions: <CaptionWidget />,
  text: <TextWidget />,
  music: <MusicWidget />,
};

export const WidgetLibrary = () => {
  const { t } = useTranslation('widgets');
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsSection | undefined>();
  const [createScenesOpen, setCreateScenesOpen] = useState(false);
  const active = useStore((s) => s.activeWidget);
  const isExporting = useStore((s) => s.isExporting);
  const openScreenshotEditor = useStore((s) => s.openScreenshotEditor);
  // "Open image…": a screenshot from disk goes straight to the Screenshot editor.
  const imageInputRef = useRef<HTMLInputElement>(null);
  const openImageFile = async (file: File) => {
    const capture = await captureFromImageFile(file);
    if (!capture) {
      toast.error(t('openImageFailed'));
      return;
    }
    trackEvent('screenshot_opened', { source: 'file' });
    openScreenshotEditor(capture);
  };

  const setActive = useStore((s) => s.setActiveWidget);
  const selectedClip = useStore((s) => s.selectedClip);
  const { scenes, updateScene } = useStore(
    useShallow((s) => ({ scenes: s.scenes, updateScene: s.updateScene })),
  );
  const {
    showUnsavedWarning,
    setShowUnsavedWarning,
    openNewRecording,
    discardAndOpenNewRecording,
  } = useNewRecordingFlow();
  const { isImporting, importAsNewProject } = useImportVideo();

  // Other parts of the app can open Settings on a section (e.g. Share link → Director).
  useEffect(() => {
    const open = (section: SettingsSection) => {
      setSettingsSection(section);
      setSettingsOpen(true);
    };
    const pending = takePendingSettings();
    if (pending) {
      open(pending);
    }
    return onOpenSettings(open);
  }, []);

  // Forward scene mutations coming from the overlay window into the store
  useEffect(() => {
    const unsub = window.forture.onSceneUpdatedFromOverlay(({ id, patch }) => {
      updateScene(id, patch);
    });
    return unsub;
  }, [updateScene]);

  useEffect(() => {
    const handler = (e: StorageEvent) => {
      if (e.key === 'sf:open-scene-modal' && e.newValue) {
        setCreateScenesOpen(true);
      }
    };
    window.addEventListener('storage', handler);
    return () => window.removeEventListener('storage', handler);
  }, []);

  const openWidget = (id: WidgetTab) => {
    setActive(id);
    trackEvent('widget_opened', { widget: id });
  };

  const newLabel = isExporting
    ? 'Exporting in progress'
    : isImporting
      ? 'Importing…'
      : t('newRecording');

  useEffect(() => {
    if (selectedClip?.effectId === 'zoom') {
      setActive('zoom');
      return;
    }
    if (selectedClip?.effectId === 'camera') {
      setActive('camera');
      return;
    }
    if (selectedClip?.effectId === 'mask') {
      setActive('mask');
      return;
    }
    if (selectedClip?.effectId === 'text') {
      setActive('text');
      return;
    }
    if (selectedClip?.effectId === 'music') {
      setActive('music');
      return;
    }
    if (selectedClip?.effectId === 'video') {
      setActive('video');
    }
  }, [selectedClip, setActive]);

  return (
    <>
      <NavRail>
        <DropdownMenu>
          <div className="mb-2 flex shrink-0 justify-center [@media(max-height:760px)]:mb-1">
            <Tooltip>
              <TooltipTrigger asChild>
                <DropdownMenuTrigger asChild>
                  <Button
                    size="icon-sm"
                    aria-label={newLabel}
                    className="rounded-full"
                    disabled={isExporting || isImporting}
                  >
                    <IconPlus className="size-5" />
                  </Button>
                </DropdownMenuTrigger>
              </TooltipTrigger>
              <TooltipContent>{newLabel}</TooltipContent>
            </Tooltip>
          </div>
          <DropdownMenuContent side="right" align="start" className="w-40 p-1">
            <DropdownMenuItem
              className="cursor-pointer gap-2 py-1.5 px-2 text-sm"
              onClick={() => void openNewRecording()}
            >
              <IconPlayerRecord
                size={11}
                color="var(--primary)"
                style={{ position: 'relative', top: '-0.5px' }}
              />
              <span className="text-primary">Record</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              className="cursor-pointer gap-2 py-1.5 px-2 text-sm"
              onClick={() => void importAsNewProject()}
            >
              <IconUpload size={11} style={{ position: 'relative', top: '-0.5px' }} />
              <span>{t('importVideo')}</span>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className="cursor-pointer gap-2 py-1.5 px-2 text-sm"
              onClick={() => void window.forture.takeScreenshot().catch(() => undefined)}
            >
              <IconCamera size={11} style={{ position: 'relative', top: '-0.5px' }} />
              <span>{t('takeScreenshot')}</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              className="cursor-pointer gap-2 py-1.5 px-2 text-sm"
              onClick={() => imageInputRef.current?.click()}
            >
              <IconUpload size={11} style={{ position: 'relative', top: '-0.5px' }} />
              <span>{t('importImage')}</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <input
          ref={imageInputRef}
          type="file"
          accept={OPENABLE_IMAGE_TYPES.join(',')}
          className="sr-only"
          tabIndex={-1}
          aria-hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) {
              void openImageFile(file);
            }
          }}
        />

        <nav
          aria-label={t('tools')}
          className="flex min-h-0 flex-1 flex-col gap-1 overflow-x-hidden overflow-y-auto [scrollbar-width:none] [@media(max-height:760px)]:gap-0"
        >
          {NAV_ITEMS.map(({ id, icon }) => (
            <Fragment key={id}>
              <RailButton
                icon={icon}
                label={t(id)}
                active={active === id}
                onClick={() => openWidget(id)}
              />
              {id === 'recordings' && (
                <div
                  aria-hidden="true"
                  className="mx-auto my-1 h-px w-5 shrink-0 rounded-full bg-sf-border"
                />
              )}
            </Fragment>
          ))}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <RailButton
                icon={<IconMoreHorizontal className="size-5" />}
                label={t('moreTools')}
                active={MORE_ITEMS.some((item) => item.id === active)}
              />
            </DropdownMenuTrigger>
            <DropdownMenuContent side="right" align="start" className="w-52 p-1">
              {MORE_ITEMS.map(({ id, icon }) => (
                <DropdownMenuItem
                  key={id}
                  aria-current={active === id || undefined}
                  className={`${MENU_ITEM_CLASS} ${active === id ? 'text-primary' : ''}`}
                  onClick={() => openWidget(id)}
                >
                  {icon}
                  <span>{t(id)}</span>
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuItem className={MENU_ITEM_CLASS} onClick={() => setShortcutsOpen(true)}>
                <IconCommand className="size-4" />
                <span>{t('keyboardShortcuts')}</span>
              </DropdownMenuItem>
              <DropdownMenuItem className={MENU_ITEM_CLASS} onClick={() => setFeedbackOpen(true)}>
                <IconChatFeedback className="size-4" />
                <span>{t('feedbackSupport')}</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </nav>

        <div className="flex shrink-0 flex-col gap-1 pt-1 [@media(max-height:760px)]:gap-0">
          <WhatsNewButton />
          <RailButton
            icon={<IconSettings className="size-4.5" />}
            label={t('settings')}
            onClick={() => {
              setSettingsSection(undefined);
              setSettingsOpen(true);
            }}
          />
        </div>
      </NavRail>

      <div
        className={`${WIDGET_LIBRARY_WIDTH_CLASS} h-full shrink-0 border-r border-sf-border relative overflow-hidden`}
      >
        <AnimatePresence initial={false} mode="sync">
          <motion.div
            key={active}
            className="absolute inset-0"
            initial={{ opacity: 0, x: -12 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
          >
            {WIDGET_MAP[active]}
          </motion.div>
        </AnimatePresence>
      </div>

      <ConfirmModal
        open={showUnsavedWarning}
        title={t('unsavedRecording_title')}
        description={t('unsavedRecording_desc')}
        confirmText={t('discard')}
        variant="destructive"
        onConfirm={discardAndOpenNewRecording}
        onCancel={() => setShowUnsavedWarning(false)}
      >
        <span />
      </ConfirmModal>
      <FeedbackModal
        open={feedbackOpen}
        activeWidget={active}
        onClose={() => setFeedbackOpen(false)}
      />
      <ShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
      <SettingsModal
        open={settingsOpen}
        section={settingsSection}
        onClose={() => setSettingsOpen(false)}
      />
      <CreateScenesModal
        open={createScenesOpen}
        onClose={() => setCreateScenesOpen(false)}
        onStartRecording={() => {
          setCreateScenesOpen(false);
          localStorage.setItem(OVERLAY_SCENES_KEY, JSON.stringify(scenes));
          window.forture.openSceneOverlay();
          void openNewRecording();
        }}
      />
    </>
  );
};
