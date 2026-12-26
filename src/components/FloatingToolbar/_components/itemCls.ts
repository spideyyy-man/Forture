import { cn } from 'src/lib/utils';

/** A labelled toolbar control; `active` is the chosen source, or a device that is on. */
export const itemCls = (active = false) =>
  cn(
    'relative flex h-[46px] min-w-[58px] flex-col items-center justify-center gap-1 rounded-[10px] px-2 py-0',
    active && 'bg-secondary text-sf-primary ring-1 ring-sf-border-lt [&_svg]:text-primary',
  );
