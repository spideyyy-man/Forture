import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { cn } from 'src/lib/utils';

type SidebarProps = { closed: boolean; children: ReactNode };

/** The editor's sidebar. While closed, hovering the left edge slides it over the editor. */
export const Sidebar = ({ closed, children }: SidebarProps) => {
  const [peeking, setPeeking] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const openTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => () => clearTimeout(openTimer.current), []);

  // Watches moves rather than a leave event: closing a dialog under the pointer sends no leave.
  useEffect(() => {
    if (!closed || !peeking) {
      return;
    }
    let closeTimer: ReturnType<typeof setTimeout> | undefined;
    const handleMove = ({ target }: PointerEvent) => {
      const inUse =
        // Radix blocks the page while a menu or dialog is open: closing now would take it away.
        document.body.style.pointerEvents === 'none' ||
        (target instanceof Element &&
          (panelRef.current?.contains(target) ||
            target.closest('[data-radix-popper-content-wrapper]') !== null));
      if (inUse) {
        clearTimeout(closeTimer);
        closeTimer = undefined;
      } else {
        closeTimer ??= setTimeout(() => setPeeking(false), 250);
      }
    };
    document.addEventListener('pointermove', handleMove);
    return () => {
      document.removeEventListener('pointermove', handleMove);
      clearTimeout(closeTimer);
    };
  }, [closed, peeking]);

  return (
    <>
      {closed && (
        <div
          aria-hidden="true"
          data-testid="sidebar-edge"
          className="group absolute inset-y-0 left-0 z-30 flex w-2 items-center"
          onPointerEnter={() => {
            openTimer.current = setTimeout(() => setPeeking(true), 120);
          }}
          onPointerLeave={() => clearTimeout(openTimer.current)}
        >
          <span className="h-12 w-1 rounded-r-full bg-sf-border-lt transition-colors group-hover:bg-primary" />
        </div>
      )}
      <AnimatePresence initial={false}>
        {(!closed || peeking) && (
          <motion.div
            key="sidebar"
            ref={panelRef}
            initial={{ width: 0 }}
            animate={{ width: 346 }}
            exit={{ width: 0 }}
            transition={{ duration: 0.22, ease: [0.4, 0, 0.2, 1] }}
            className={cn(
              'flex h-full shrink-0 overflow-hidden',
              closed && 'absolute inset-y-0 left-0 z-40 bg-sf-bg shadow-2xl',
            )}
          >
            {children}
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
};
