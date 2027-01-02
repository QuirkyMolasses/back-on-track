// KIT's limits for the free models it hosts, and how close the account is.
// Source: https://www.scc.kit.edu/en/services/ki-toolbox.php ("Rate Limits",
// "Budget"), read on 27 December 2026. KIT adjusts them from time to time.
import { z } from 'zod';

export const KIT_LIMITS = {
  minute: { tokens: 600_000, requests: 60 },
  hour: { tokens: 6_000_000 },
  day: { tokens: 50_000_000, requests: 2_000 },
  month: { tokens: 400_000_000 },
  /** Dollars a month for models of other companies. */
  credit: 5,
} as const;
/** From here on the app warns, and from here on it uses no more. */
export const FAIR_USE = { warn: 0.75, hold: 0.9 } as const;

const amountSchema = z.object({ tokens: z.number(), requests: z.number() });
/** In days and months of UTC; see model-usage.ts. */
export const usageSchema = z.object({ day: amountSchema, month: amountSchema });
export type FairUsage = z.infer<typeof usageSchema>;

/** Every limit that is counted per day or month, with the share used. */
export const fairUseShares = ({ day, month }: FairUsage) =>
  [
    { id: 'dayTokens', used: day.tokens, limit: KIT_LIMITS.day.tokens },
    { id: 'dayRequests', used: day.requests, limit: KIT_LIMITS.day.requests },
    { id: 'monthTokens', used: month.tokens, limit: KIT_LIMITS.month.tokens },
  ].map((one) => ({ ...one, share: one.used / one.limit })) as {
    id: 'dayTokens' | 'dayRequests' | 'monthTokens';
    used: number;
    limit: number;
    share: number;
  }[];

/** The limit that is used up most. */
export const fullest = (usage: FairUsage) =>
  fairUseShares(usage).reduce((a, b) => (b.share > a.share ? b : a));

export type Sent = { at: number; tokens: number };
/**
 * Milliseconds until a request of this size fits KIT's limits per minute and
 * hour (0: now), from what was sent during the last hour.
 */
export function paceWait(sent: Sent[], tokens: number, now: number) {
  const until = (
    span: number,
    limit: { tokens: number; requests?: number },
  ) => {
    const recent = sent
      .filter(({ at }) => at > now - span && at <= now)
      .sort((a, b) => a.at - b.at);
    let sum = recent.reduce((all, one) => all + one.tokens, 0);
    let count = recent.length;
    let wait = 0;
    // The oldest ones leave the window first.
    for (const one of recent) {
      if (
        sum + tokens <= limit.tokens * FAIR_USE.hold &&
        count < (limit.requests ?? Infinity) * FAIR_USE.hold
      )
        break;
      sum -= one.tokens;
      count--;
      wait = one.at + span - now;
    }
    return wait;
  };
  return Math.max(
    until(60_000, KIT_LIMITS.minute),
    until(3_600_000, KIT_LIMITS.hour),
  );
}

/** Where a model runs; KIT's names begin with it, its aliases end with it. */
export const modelHost = (id: string) =>
  /^azure\.|-gpt$/.test(id)
    ? 'Microsoft Azure (EU)'
    : /^google\.|-claude$/.test(id)
      ? 'Google Cloud (EU)'
      : /^kit\.|-local$/.test(id)
        ? 'KIT'
        : null;
/**
 * Whether KIT passes what this model gets on to another company; of a host
 * nobody here knows the worst is assumed.
 */
export const passedOn = (id: string) => {
  const host = modelHost(id.toLowerCase());
  return host !== 'KIT' && (!!host || id.includes('.'));
};
