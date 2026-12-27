import { useState } from 'react';
import type { WorkerHome } from '../../../../shared/types';
import { Dialog } from '../../components/Dialog';
import { useToast } from '../../components/Toast';
import { Button, Field, Notice, Select, Textarea } from '../../components/ui';
import { errorMessage, post } from '../../lib/api';
import { useUser } from '../../lib/auth';
import { t } from '../../lib/i18n';

/**
 * The app owner checks a worker in or out from the worker's account. The owner is not at the workplace, so it is
 * written down as attendance added by hand, not as if the worker's phone had confirmed it.
 */
export function ByHandDialog({
  kind,
  options,
  onClose,
}: {
  kind: 'in' | 'out';
  options: NonNullable<WorkerHome['byHand']>;
  onClose: (changed: boolean) => void;
}) {
  const user = useUser();
  const toast = useToast();
  const [siteId, setSiteId] = useState(options.siteId ?? 0);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isIn = kind === 'in';
  const noSites = isIn && options.sites.length === 0;

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await post('/api/worker/by-hand', { type: kind, siteId: isIn ? siteId : undefined, reason });
      toast.success(t(isIn ? 'worker.byHand.doneIn' : 'worker.byHand.doneOut', { name: user.fullName }));
      onClose(true);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      size="sm"
      onClose={() => onClose(false)}
      title={t(isIn ? 'worker.byHand.titleIn' : 'worker.byHand.titleOut', { name: user.fullName })}
      description={t('worker.byHand.body')}
      footer={
        <>
          <Button variant="ghost" onClick={() => onClose(false)}>
            {t('common.cancel')}
          </Button>
          <Button variant="brand" loading={busy} disabled={(isIn && !siteId) || reason.trim().length < 3} onClick={() => void save()}>
            {t(isIn ? 'worker.home.checkIn' : 'worker.home.checkOut')}
          </Button>
        </>
      }
    >
      {noSites ? (
        <Notice tone="amber">{t('dev.sites.emptyTitle')}</Notice>
      ) : (
        <div className="space-y-4 pt-2">
          {isIn && (
            <Field label={t('manager.shared.workplace')}>
              <Select value={siteId} onChange={(e) => setSiteId(Number(e.target.value))}>
                <option value={0}>{t('dev.people.choose')}</option>
                {options.sites.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <Field label={t('manager.shared.reason')} error={error}>
            <Textarea rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t('worker.byHand.reasonPlaceholder')} />
          </Field>
        </div>
      )}
    </Dialog>
  );
}
