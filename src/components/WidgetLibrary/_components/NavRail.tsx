import type { ComponentProps, ReactNode } from 'react';
import { motion } from 'motion/react';
import { Button, Tooltip, TooltipContent, TooltipTrigger } from 'src/lib/ui';
import { cn } from 'src/lib/utils';
import { WIDGET_NAV_WIDTH_CLASS } from '../../layout';

/** The icon rail: an icon per entry, its name in a tooltip. */
export const NavRail = ({ children }: { children: ReactNode }) => (
  <aside
    className={cn(
      WIDGET_NAV_WIDTH_CLASS,
      'flex h-full shrink-0 flex-col justify-between overflow-hidden border-r border-sf-border bg-sf-bg py-2',
    )}
  >
    {children}
  </aside>
);

// Takes the rest of a Button's props (and its ref), so it can also open a menu.
type RailButtonProps = Omit<ComponentProps<typeof Button>, 'asChild' | 'children'> & {
  icon: ReactNode;
  label: string;
  active?: boolean;
};

export const RailButton = ({ icon, label, active, className, ...props }: RailButtonProps) => (
  <Tooltip>
    <TooltipTrigger asChild>
      <Button
        variant="ghost"
        aria-label={label}
        aria-current={active || undefined}
        className={cn(
          'relative mx-auto size-9 shrink-0 rounded-md p-0 has-[>svg]:px-0 [@media(max-height:760px)]:size-7.5',
          active ? 'bg-secondary text-primary' : 'text-sf-secondary',
          className,
        )}
        {...props}
      >
        {active && (
          <motion.span
            layoutId="fw-nav-active"
            aria-hidden="true"
            className="absolute -left-2 h-5 w-[3px] rounded-r-full bg-primary"
            transition={{ type: 'spring', stiffness: 500, damping: 36 }}
          />
        )}
        <span className="flex size-5 items-center justify-center">{icon}</span>
      </Button>
    </TooltipTrigger>
    <TooltipContent>{label}</TooltipContent>
  </Tooltip>
);
