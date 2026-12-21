import type { ReactNode } from 'react';
import { ArrowUpRight, Dumbbell } from 'lucide-react';
import { fitnessProgress } from '../../../packages/domain/src/index';
import { PaceValue } from './PaceValue';
import type { useFitness } from './useFitness';
import type { T } from './ui';

/** One summary tile on the overview: a title, one pace and a short detail. */
export function OverviewTile({
  icon,
  title,
  href,
  label,
  value,
  detail,
  action,
  className = '',
  children,
}: {
  icon: ReactNode;
  /** Plain text, or a control such as a menu button. */
  title: ReactNode;
  href?: string;
  /** Accessible name of the tile (required when the title is not text). */
  label?: string;
  value: ReactNode;
  detail?: ReactNode;
  action?: ReactNode;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <section
      className={`overview-tile ${className}`}
      aria-label={label ?? (typeof title === 'string' ? title : undefined)}
    >
      <div className="overview-tile-head">
        <h2>
          {href ? (
            <a href={href}>
              {icon}
              {title}
              <ArrowUpRight size={15} />
            </a>
          ) : (
            <>
              {icon}
              {title}
            </>
          )}
        </h2>
        {action}
      </div>
      {value}
      {detail && <p className="subtle">{detail}</p>}
      {children}
    </section>
  );
}

export function OverviewFitness({
  fitness,
  locale,
  t,
}: {
  fitness: Pick<ReturnType<typeof useFitness>, 'state' | 'error'>;
  locale: string;
  t: T;
}) {
  return (
    <OverviewTile
      className="overview-fitness"
      icon={<Dumbbell size={18} />}
      title={t('fitnessTitle')}
      href="#fitness"
      value={
        fitness.state ? (
          <PaceValue
            days={fitnessProgress(fitness.state).overallDays}
            locale={locale}
            t={t}
            large
          />
        ) : (
          <span className="subtle" role={fitness.error ? 'alert' : 'status'}>
            {t(fitness.error ? 'fitnessStatusError' : 'fitnessLoading')}
          </span>
        )
      }
    />
  );
}
