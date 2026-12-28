import { useEffect, useRef } from 'react';
import type { Workspace } from '../../../packages/domain/src/index';
import { resumeAnswers } from './ask';
import { followServices } from './ai-services';
import { followUsage } from './model-usage';
import { usePrivateVault } from './PrivateVault';
import type { T } from './ui';

/**
 * Goes on with answers that a closed tab or a lock interrupted, on every page
 * and in every kind of chat; renders nothing.
 */
export function AnswerRunner({
  workspace,
  today,
  t,
}: {
  workspace: Pick<Workspace, 'projects' | 'courses'>;
  today: string;
  t: T;
}) {
  const { controller, assistantKey } = usePrivateVault();
  const now = useRef({ workspace, today, t });
  now.current = { workspace, today, t };
  useEffect(() => {
    if (!controller || !assistantKey) return;
    const { workspace, today, t } = now.current;
    const projects = workspace.projects ?? [];
    void resumeAnswers({
      ...{ account: controller.account, encryptionKey: assistantKey },
      ...{ vault: controller, today, t, projects },
      workspaces: [
        ...projects.map(({ id, name }) => ({ scope: `project:${id}`, name })),
        ...workspace.courses.map(({ id, name }) => ({
          scope: `course:${id}`,
          name,
        })),
      ],
    });
  }, [controller, assistantKey]);
  // The keys are at hand on every page, before anything is asked.
  useEffect(
    () => (controller ? followServices(controller) : undefined),
    [controller],
  );
  // What the models are used for is counted on every page, too.
  useEffect(
    () => (controller && assistantKey ? followUsage(controller) : undefined),
    [controller, assistantKey],
  );
  return null;
}
