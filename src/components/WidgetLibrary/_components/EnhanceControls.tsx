import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { useEnhanceJob, type EnhanceKind } from 'src/lib/enhance';
import { Button, Progress, Switch, SwitchThumb } from 'src/lib/ui';

/** How far a job is, with a way to stop it. Empty while it isn't running. */
export const EnhanceProgress = ({ kind }: { kind: EnhanceKind }) => {
  const { t } = useTranslation('common');
  const running = useEnhanceJob((job) => job.kind === kind);
  const percent = useEnhanceJob((job) => Math.floor(job.progress * 100));
  if (!running) {
    return null;
  }
  return (
    <div className="flex items-center gap-2">
      <Progress value={percent} aria-label={t('processing')} className="flex-1" />
      <span className="w-9 text-right text-xs tabular-nums text-sf-secondary">{percent}%</span>
      <Button size="xs" variant="ghost" onClick={() => window.forture.cancelEnhance()}>
        {t('cancel')}
      </Button>
    </div>
  );
};

interface EnhanceToggleProps {
  kind: EnhanceKind;
  label: string;
  description: string;
  checked: boolean;
  onChange: (on: boolean) => void;
}

/** A switch for something that takes a while to turn on. */
export const EnhanceToggle = ({
  kind,
  label,
  description,
  checked,
  onChange,
}: EnhanceToggleProps) => {
  const id = useId();
  const job = useEnhanceJob((state) => state.kind);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div id={id} className="text-sm font-medium text-sf-primary">
            {label}
          </div>
          <p id={`${id}-description`} className="mt-0.5 text-xs text-sf-secondary">
            {description}
          </p>
        </div>
        <Switch
          size="xs"
          checked={checked || job === kind}
          disabled={job !== null}
          onCheckedChange={onChange}
          aria-labelledby={id}
          aria-describedby={`${id}-description`}
        >
          <SwitchThumb />
        </Switch>
      </div>
      <EnhanceProgress kind={kind} />
    </div>
  );
};
