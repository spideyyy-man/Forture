import { useState, type ReactNode } from 'react';
import { motion } from 'motion/react';
import { Button } from 'src/lib/ui';
import { cn } from 'src/lib/utils';
import { WIDGET_NAV_WIDTH_CLASS } from '../../layout';

/** Text beside a rail icon: always there for screen readers, seen once the rail is open. */
export const RAIL_TEXT_CLASS =
  'min-w-0 flex-1 overflow-hidden text-left opacity-0 transition-opacity group-data-open/rail:opacity-100 group-data-open/rail:delay-150 group-has-[:focus-visible]/rail:opacity-100';

/** The icon rail. Hovering it, or tabbing into it, opens it over the panel to show what each icon does. */
export const NavRail = ({ children }: { children: ReactNode }) => {
  const [open, setOpen] = useState(false);

  return (
    <aside className={cn(WIDGET_NAV_WIDTH_CLASS, 'relative z-20 h-full shrink-0')}>
      <div
        data-testid="nav-rail"
        data-open={open || undefined}
        className="group/rail absolute inset-y-0 left-0 flex w-full flex-col justify-between overflow-hidden border-r border-sf-border bg-sf-bg py-2 transition-[width] duration-200 has-[:focus-visible]:w-72 data-open:w-72 data-open:shadow-2xl data-open:delay-150 motion-reduce:transition-none"
        onPointerEnter={(e) => setOpen(e.pointerType !== 'touch')}
        onPointerLeave={() => setOpen(false)}
        // A pick closes it, so the panel it opened is not covered.
        onClick={() => setOpen(false)}
      >
        {children}
      </div>
    </aside>
  );
};

type RailButtonProps = {
  icon: ReactNode;
  label: string;
  description?: string;
  active?: boolean;
  onClick: () => void;
};

export const RailButton = ({ icon, label, description, active, onClick }: RailButtonProps) => (
  <Button
    variant="ghost"
    aria-current={active || undefined}
    onClick={(e) => {
      // After a mouse click, focus left here would reopen the rail on the next key press.
      if (e.detail > 0) {
        e.currentTarget.blur();
      }
      onClick();
    }}
    className={cn(
      'relative mx-2 h-9 justify-start gap-3 rounded-md px-2 has-[>svg]:px-2 [@media(max-height:760px)]:h-7.5',
      active ? 'bg-secondary text-primary' : 'text-sf-secondary',
    )}
  >
    {active && (
      <motion.span
        layoutId="fw-nav-active"
        aria-hidden="true"
        className="absolute -left-2 h-5 w-[3px] rounded-r-full bg-primary"
        transition={{ type: 'spring', stiffness: 500, damping: 36 }}
      />
    )}
    <span className="flex size-5 shrink-0 items-center justify-center">{icon}</span>
    <span className={RAIL_TEXT_CLASS}>
      <span className="block truncate text-sm leading-4">{label}</span>
      {description && (
        <span className="block truncate text-[11px] leading-3.5 font-normal text-sf-muted [@media(max-height:760px)]:leading-3">
          {description}
        </span>
      )}
    </span>
  </Button>
);
