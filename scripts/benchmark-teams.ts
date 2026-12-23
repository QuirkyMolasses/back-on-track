// Compares the single agents (0 workers) with the teams. Run:
//   npx esbuild scripts/benchmark-teams.ts --bundle --platform=node \
//     --define:import.meta.env={} --format=esm --outfile=<temporary file>.mjs && node <temporary file>.mjs
// Without options the models are simulated with fixed delays, which measures
// only the teams' own scheduling. With --live it asks the free local models in
// .dev.vars; external models are switched off either way. The web is always a
// set of canned pages. --task=<name> runs one task, --workers=0,3 the sizes,
// --model=<name> another local model.
import { readFileSync } from 'node:fs';
import { agentMessages, agentReply } from '../apps/worker/src/assistant';
import type { Env } from '../apps/worker/src/env';
import { runTeamStep } from '../apps/worker/src/teams/external';
import { internalAccess } from '../apps/worker/src/teams/local';
import {
  LocalModel,
  type SendStep,
} from '../apps/web/src/teams/external-client';
import { ExternalTeam } from '../apps/web/src/teams/external-team';
import { InternalTeam } from '../apps/web/src/teams/internal-team';
import { createWebTool } from '../apps/web/src/teams/web-tool';
import {
  AGENT_PROMPT,
  agentResultSchema,
  type AgentRequest,
} from '../packages/domain/src/agent';
import {
  EXTERNAL_PREPROMPT,
  readStreamLine,
  type ExternalChat,
} from '../packages/domain/src/external-agent';

const option = (name: string) =>
  process.argv
    .find((value) => value.startsWith(`--${name}=`))
    ?.slice(name.length + 3);
const live = process.argv.includes('--live');
const LIMIT = Number(option('limit') ?? 480) * 1000;
const today = new Date().toISOString().slice(0, 10);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function environment(): Env {
  if (!live) return {} as Env;
  // Values may run over several lines; nothing of them is ever printed.
  const vars: Record<string, string> = {};
  let last = '';
  for (const line of readFileSync('.dev.vars', 'utf8').split('\n')) {
    const match = /^([A-Z_]+)=(.*)$/.exec(line);
    if (match) vars[(last = match[1]!)] = match[2]!.trim();
    else if (last && line.trim() && !line.startsWith('#'))
      vars[last] += line.trim();
  }
  for (const key of Object.keys(vars))
    vars[key] = vars[key]!.replace(/^["']|["']$/g, '');
  return {
    ...vars,
    ...(option('model') && { ASSISTANT_CHAT_MODEL: option('model') }),
    ASSISTANT_EXTERNAL: 'off',
  } as unknown as Env;
}
const env = environment();
let calls = 0;
let active = 0;
let most = 0;
const times: string[] = [];
let began = 0;
const since = (at: number) => ((at - began) / 1000).toFixed(0);
const counted = async <R>(who: string, run: () => Promise<[R, string]>) => {
  calls++;
  most = Math.max(most, ++active);
  const start = performance.now();
  let model = 'failed';
  try {
    const [value, used] = await run();
    model = used;
    return value;
  } finally {
    active--;
    times.push(
      `${model.replace(/^(alias|kit)\./, '')} ${since(start)}-${since(performance.now())}s ${who}`,
    );
  }
};
/** The service answers a repeated question from its cache; avoid that. */
const unique = (text: string) =>
  live ? `(Run ${crypto.randomUUID().slice(0, 8)}) ${text}` : text;

const TOPICS = ['cost', 'safety', 'lifetime', 'supply of raw materials'];
const PLANTS = ['Lithium iron phosphate', 'Vanadium redox flow', 'Sodium-ion'];
const pages = (query: string) =>
  PLANTS.map((name, index) => ({
    title: `${name}: ${query.slice(0, 60)}`,
    url: `https://example.org/${name.toLowerCase().replace(/\W+/g, '-')}`,
    text: `${name} storage, reviewed 2025 (fictional benchmark data). Cost: ${[110, 260, 90][index]} EUR per kWh installed. Safety: ${['low fire risk, needs monitoring', 'not flammable, acid must be contained', 'low fire risk'][index]}. Lifetime: ${[6000, 15000, 4500][index]} cycles. Round-trip efficiency: ${[92, 72, 88][index]} percent. Raw materials: ${['lithium and phosphate, prices vary', 'vanadium, few producers', 'sodium is abundant'][index]}. The authors call long-term field data ${['good', 'good', 'sparse'][index]}. ${'More background on method and test conditions follows here. '.repeat(12)}`,
  }));

/** Simulated model: a step takes six seconds, scaled down fifty times. */
const SPEED = 50;
const fakeStep = async (text: string) => {
  await sleep(6000 / SPEED);
  return text;
};

const send: SendStep = (step, signal) =>
  counted(step.role, async () => {
    if (!live) {
      const at = Number(/This is step (\d+)/.exec(step.prompt)![1]);
      const topic = step.role === 'worker' ? '' : TOPICS[at - 1];
      const text =
        step.role === 'worker'
          ? at < 3
            ? `<search>${step.prompt.length} ${at}</search><note>n</note>`
            : '<section title="Part">Text</section>Report<done/>'
          : step.system.includes('<delegate')
            ? at === 1
              ? TOPICS.map(
                  (name) =>
                    `<delegate title="${name}">Study ${name}</delegate>`,
                ).join('')
              : 'Done<done/>'
            : // Alone: three steps for each topic, then the end.
              at <= TOPICS.length * 3
              ? `<search>${topic} ${at}</search><note>n</note>`
              : 'Done<done/>';
      return [
        { text: await fakeStep(text), usage: null, cut: false },
        'simulated',
      ];
    }
    const reply = await runTeamStep(env, step, signal);
    let text = '';
    let finish: string | null = null;
    for (const line of (await reply.text()).split('\n')) {
      const piece = readStreamLine(line);
      text += piece?.text ?? '';
      finish = piece?.finish ?? finish;
    }
    if (process.argv.includes('--trace'))
      console.log(
        `  ${since(performance.now())}s ${step.role}: ${[...text.matchAll(/<(\w+)[ >/]/g)].map(([, tag]) => tag).join(' ')} (${text.split(/\s+/).length} words, ${finish})`,
      );
    return [
      { text, usage: null, cut: finish !== 'stop' },
      reply.headers.get('x-agent-model')!,
    ];
  });

async function external(question: string, workers: number) {
  const { signal } = new AbortController();
  const at = new Date().toISOString();
  const chat: ExternalChat = {
    id: crypto.randomUUID(),
    title: '',
    created_at: at,
    updated_at: at,
    turns: [
      { question, answer: '', at, done: false, cost: 0, models: [], log: [] },
    ],
    notes: [],
    document: { title: '', sections: [] },
    sources: [],
  };
  const t = ((key: string) => key) as never;
  const team = new ExternalTeam({
    local: new LocalModel(send),
    external: null,
    web: createWebTool({
      ids: ['benchmark'],
      t,
      signal,
      search: async (_, query) => {
        await sleep(live ? 2000 : 2000 / SPEED);
        return pages(query);
      },
      read: async (_, urls) => {
        await sleep(live ? 1500 : 1500 / SPEED);
        return {
          pages: urls.map((url) => ({ ...pages('details')[0]!, url })),
          failed: [],
        };
      },
    }),
    workers,
    instructions: EXTERNAL_PREPROMPT,
    status: null,
    t,
  });
  const done = await team.run({
    chat,
    today,
    signal: AbortSignal.timeout(LIMIT),
    onChat: () => {},
    onLive: () => {},
  });
  const turn = done.turns.at(-1)!;
  if (process.argv.includes('--show')) console.log(turn.log, turn.answer);
  const words = [turn.answer, ...done.document.sections.map((s) => s.markdown)]
    .join(' ')
    .split(/\s+/).length;
  return `finished ${turn.done}, ${done.notes.length} notes, ${done.document.sections.length} sections, ${words} words`;
}

const REPORTS = ['Bicycle lanes', 'Tram extension', 'Electric buses'].map(
  (name, index) =>
    `Report ${index + 1}: ${name}. Investment ${[12, 140, 45][index]} million EUR, running cost ${[0.4, 6, 3.5][index]} million EUR a year, saves ${[2100, 9800, 5200][index]} t CO2 a year, built in ${[2, 7, 3][index]} years, used by ${[9000, 31000, 24000][index]} people a day. Risks: ${['conflicts with parking', 'cost overruns, long construction site', 'supply of vehicles, charging power'][index]}. ${'Residents were asked twice; answers differ by district and season. '.repeat(20)}`,
);
async function internal(task: string, workers: number) {
  const team = new InternalTeam({
    workers,
    memory: {
      read: async () => ({
        global: [{ kind: 'preference', text: 'Prefers short tables.' }],
        project: [
          { kind: 'fact', text: 'The city can invest 60 million EUR.' },
        ],
      }),
    },
    ask: (task, context, signal) =>
      counted(context.team?.role ?? 'leader', async () => {
        const body: AgentRequest = {
          kind: 'agent',
          system: AGENT_PROMPT,
          instructions: '',
          task,
          context,
          store: false,
          stream: true,
          max_tokens: 8000,
        };
        const { upstream, model } = await internalAccess(env).local.open(
          agentMessages(body),
          signal,
        );
        const lines = (await (await agentReply(upstream, body)).text()).trim();
        const reply = agentResultSchema.parse(
          JSON.parse(lines.split('\n').at(-1)!),
        );
        const answer = {
          ...reply,
          questions: reply.questions ?? [],
          applications: [],
          fields: [],
          nothingNew: false,
          subtasks: reply.subtasks ?? [],
        };
        return [answer as never, model];
      }),
  });
  const result = await team.run({
    task,
    context: { documents: { global: '', project: REPORTS.join('\n\n') } },
    signal: AbortSignal.timeout(LIMIT),
  });
  if (process.argv.includes('--show')) console.log(result.answer);
  return `${result.team.length} subtasks (${result.team.filter(({ ok }) => !ok).length} failed), ${result.answer.split(/\s+/).length} words`;
}

const TASKS: Record<string, (workers: number) => Promise<string>> = {
  research: (workers) =>
    external(
      unique(
        'Compare lithium iron phosphate, vanadium redox flow and sodium-ion storage for a 1 MWh campus battery by cost, safety, lifetime and raw materials. Write a document with one section per criterion (about 150 words each) and give one recommendation.',
      ),
      workers,
    ),
  thesis: (workers) =>
    external(
      unique(
        'Write a seminar paper on battery storage for university campuses with these eight chapters, each about 500 words: 1 Introduction, 2 Lithium iron phosphate, 3 Vanadium redox flow, 4 Sodium-ion, 5 Economic comparison, 6 Safety and permits, 7 Raw materials and recycling, 8 Conclusion with a recommendation.',
      ),
      workers,
    ),
  decision: (workers) =>
    internal(
      unique(
        'Evaluate each of the three reports in depth (benefits, risks, cost per tonne of CO2 over 20 years), then decide which project the city should do first and explain why.',
      ),
      workers,
    ),
  // Asks for the split, to see it work with real models.
  split: (workers) =>
    internal(
      unique(
        'Let one worker per report argue as an advocate for its project (three subtasks, about 200 words each), then judge the arguments and decide which one the city should do first.',
      ),
      workers,
    ),
  simple: (workers) =>
    internal(unique('Which report has the shortest building time?'), workers),
};
for (const [name, run] of Object.entries(TASKS)) {
  // How long a real answer takes is what matters there, so only live.
  if (!live && name !== 'research') continue;
  if (option('task') && !option('task')!.split(',').includes(name)) continue;
  for (const workers of (option('workers') ?? '0,3').split(',').map(Number)) {
    calls = most = times.length = 0;
    const start = (began = performance.now());
    const result = await run(workers).catch(
      (error: unknown) => `FAILED: ${String(error).slice(0, 200)}`,
    );
    const seconds = ((performance.now() - start) / 1000) * (live ? 1 : SPEED);
    if (live) console.log(`  calls: ${times.join(', ')}`);
    console.log(
      `${name} | ${workers} workers | ${seconds.toFixed(0)} s | ${calls} calls, ${most} at once | ${result}`,
    );
  }
}
