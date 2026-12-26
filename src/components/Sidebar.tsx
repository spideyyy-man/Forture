import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { cn } from 'src/lib/utils';

type SidebarProps = { closed: boolean; children: ReactNode };

/** The editor's sidebar. While closed, hovering the left edge slides it over the editor. */
export const Sidebar = ({ closed, children }: SidebarProps) => {
  const [peeking, setPeeking] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const peek = (next: boolean, delay: number) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      // Radix blocks the page while a menu or dialog is open: closing now would take it away.
      if (!next && document.body.style.pointerEvents === 'none') {
        peek(false, delay);
        return;
      }
      setPeeking(next);
    }, delay);
  };

  useEffect(() => () => clearTimeout(timer.current), []);

  return (
    <>
      {closed && (
        <div
          aria-hidden="true"
          data-testid="sidebar-edge"
          className="group absolute inset-y-0 left-0 z-30 flex w-2 items-center"
          onPointerEnter={() => peek(true, 120)}
          onPointerLeave={() => peek(false, 250)}
        >
          <span className="h-12 w-1 rounded-r-full bg-sf-border-lt transition-colors group-hover:bg-primary" />
        </div>
      )}
      <AnimatePresence initial={false}>
        {(!closed || peeking) && (
          <motion.div
            key="sidebar"
            initial={{ width: 0 }}
            animate={{ width: 346 }}
            exit={{ width: 0 }}
            transition={{ duration: 0.22, ease: [0.4, 0, 0.2, 1] }}
            className={cn(
              'flex h-full shrink-0 overflow-hidden',
              closed && 'absolute inset-y-0 left-0 z-40 bg-sf-bg shadow-2xl',
            )}
            onPointerEnter={() => closed && peek(true, 0)}
            onPointerLeave={() => peek(false, 250)}
          >
            {children}
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
};
