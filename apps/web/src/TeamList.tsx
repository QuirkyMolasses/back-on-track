import { Check, Circle, Loader2, X } from 'lucide-react';
import type { TeamProgress } from './teams/internal-team';
import type { T } from './ui';

const icons = {
  waiting: <Circle size={12} />,
  working: <Loader2 size={12} className="spin" />,
  done: <Check size={12} />,
  failed: <X size={12} />,
};

/** What each worker of a team is doing right now. */
export function TeamList({ team, t }: { team: TeamProgress; t: T }) {
  const done = team.filter(({ state }) => state === 'done').length;
  return (
    <details className="external-details team-list" open>
      <summary>
        {t('teamWorking')
          .replace('{done}', String(done))
          .replace('{all}', String(team.length))}
      </summary>
      <ul>
        {team.map(({ title, state }, index) => (
          <li key={index}>
            {icons[state]} {title}
          </li>
        ))}
      </ul>
    </details>
  );
}
