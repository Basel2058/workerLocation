import { ArrowLeft, UserRoundCog } from 'lucide-react';
import { leaveAccountHref } from '../lib/acting';
import { useAuth } from '../lib/auth';
import { t, tRich } from '../lib/i18n';
import { cx } from './ui';

/** Always in view while the app owner is inside someone's account: whose it is, and the way back. */
export function OpenedAccountBar({ className }: { className?: string }) {
  const { user, owner } = useAuth();
  if (!user || !owner) return null;
  return (
    <div className={cx('bg-violet-700 text-white', className)}>
      <div className="flex items-center justify-between gap-3 px-4 py-2 text-[13px] leading-snug sm:px-6 lg:px-8">
        <p className="flex min-w-0 items-center gap-2">
          <UserRoundCog className="size-4 shrink-0" aria-hidden />
          <span className="min-w-0">
            <span className="font-medium">{tRich('ui.opened.banner', { name: <b>{user.fullName}</b> })}</span>{' '}
            <span className="hidden text-white/80 sm:inline">{t('ui.opened.logged')}</span>
          </span>
        </p>
        <a
          href={leaveAccountHref}
          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-white/15 px-3 font-medium whitespace-nowrap hover:bg-white/25 focus-visible:outline-white"
        >
          <ArrowLeft className="size-4" aria-hidden />
          {t('ui.opened.leave')}
        </a>
      </div>
    </div>
  );
}
