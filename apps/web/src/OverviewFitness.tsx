import { ArrowUpRight, Dumbbell } from 'lucide-react';
import { fitnessProgress } from '../../../packages/domain/src/index';
import { PaceValue } from './PaceValue';
import type { useFitness } from './useFitness';
import type { T } from './ui';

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
    <section className="overview-fitness" aria-label={t('fitnessTitle')}>
      <h2>
        <a href="#fitness">
          <Dumbbell size={18} />
          {t('fitnessTitle')}
          <ArrowUpRight size={15} />
        </a>
      </h2>
      {fitness.state ? (
        <PaceValue
          days={fitnessProgress(fitness.state).overallDays}
          locale={locale}
          t={t}
        />
      ) : (
        <span className="subtle" role={fitness.error ? 'alert' : 'status'}>
          {t(fitness.error ? 'fitnessStatusError' : 'fitnessLoading')}
        </span>
      )}
    </section>
  );
}
