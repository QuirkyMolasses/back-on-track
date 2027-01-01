// What an answer took: every request to a model, also those of subagents.
import {
  sumUp,
  type RequestMeasure,
  type Taken,
} from '../../../packages/domain/src/measure';

export type { Taken };
export type Meter = {
  note: (entry: RequestMeasure) => void;
  done: () => Taken;
};
export function meter(now = () => performance.now()): Meter {
  const begun = now();
  const requests: RequestMeasure[] = [];
  return {
    note: (entry) => void requests.push(entry),
    done: () => ({ ms: Math.round(now() - begun), ...sumUp(requests) }),
  };
}
