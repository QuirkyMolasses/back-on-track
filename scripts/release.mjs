// Puts a branch live first and lets GitHub check it afterwards.
//   npm run release         quick checks, deploy, look at the live site
//   npm run release:settle  wait for GitHub: green is merged, red is taken back
// What was live before is written down, so a failed check brings it back. The
// branch and its pull request stay as they are, to go on with. Entries saved
// by the version that was taken back stay in the vault: see `tableOf` in
// apps/web/src/assistant-content-api.ts.
/* global Buffer, fetch, setTimeout */
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { pathToFileURL } from 'node:url';

const SITE = 'https://back-on-track-web.yavuzcagan.workers.dev';
const NOTE = '.wrangler/release.json';

const tools = {
  run: (command, ...args) =>
    execFileSync(command, args, {
      encoding: 'utf8',
      maxBuffer: 64e6,
      env: { ...process.env, BOT_APP_ORIGIN: SITE },
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim(),
  /** Independent checks at once; all of them are heard before it fails. */
  together: async (commands) => {
    const results = await Promise.all(
      commands.map(
        (command) =>
          new Promise((done) => {
            let text = '';
            const child = spawn(command, { shell: true });
            for (const stream of [child.stdout, child.stderr])
              stream.on('data', (part) => (text += part));
            child.on('close', (code) => done({ command, code, text }));
          }),
      ),
    );
    const failed = results.filter(({ code }) => code !== 0);
    if (failed.length)
      throw new Error(
        failed
          .map(({ command, text }) => `${command}\n${text.slice(-3_000)}`)
          .join('\n\n'),
      );
  },
  fetch: (path) => fetch(`${SITE}${path}`, { cache: 'no-store' }),
  file: (path) => readFileSync(path),
  wait: (seconds) => new Promise((done) => setTimeout(done, seconds * 1_000)),
  note: {
    read: () =>
      existsSync(NOTE) ? JSON.parse(readFileSync(NOTE, 'utf8')) : null,
    write: (value) => {
      mkdirSync('.wrangler', { recursive: true });
      writeFileSync(NOTE, JSON.stringify(value, null, 2));
    },
    clear: () => rmSync(NOTE, { force: true }),
  },
  say: (text) => console.log(text),
};

const liveVersion = ({ run }) => {
  const { versions } = JSON.parse(
    run('npx', 'wrangler', 'deployments', 'status', '--json'),
  );
  if (versions.length !== 1) throw new Error('Two versions are live at once.');
  return versions[0].version_id;
};

/** The live site answers and serves exactly the script that was built. */
async function healthy({ fetch, file, wait }) {
  const hash = (data) =>
    createHash('sha256').update(Buffer.from(data)).digest('hex');
  const script = (page) => /\/assets\/index-[^"]+\.js/.exec(page)?.[0];
  const wanted = script(String(file('apps/web/dist/index.html')));
  for (let attempt = 0; attempt < 8; attempt++) {
    if (attempt) await wait(5);
    try {
      const page = await fetch('/');
      const api = await fetch('/api/private-vault');
      if (!page.ok || api.status !== 401) continue;
      if (!wanted || script(await page.text()) !== wanted) continue;
      const served = await (await fetch(wanted)).arrayBuffer();
      if (hash(served) === hash(file(`apps/web/dist${wanted}`))) return true;
    } catch {
      // Not reachable right now: once more.
    }
  }
  return false;
}

function takeBack(release, why, { run, say }) {
  const live = liveVersion({ run });
  if (live !== release.version)
    throw new Error(
      `Not taken back: ${live} is live, not this release (${release.version}).`,
    );
  run(
    ...['npx', 'wrangler', 'rollback', release.previous],
    ...['--yes', '--message', why],
  );
  if (liveVersion({ run }) !== release.previous)
    throw new Error('The rollback did not arrive. Look at Cloudflare now.');
  say(`Taken back: ${release.previous} is live again (${why}).`);
}

export async function release(use = tools) {
  const { run, together, note, say } = use;
  const branch = run('git', 'branch', '--show-current');
  if (!branch || branch === 'main') throw new Error('Release from a branch.');
  if (run('git', 'status', '--porcelain')) throw new Error('Commit first.');
  const open = note.read();
  if (open && open.branch !== branch)
    throw new Error(`${open.branch} is not settled: npm run release:settle`);
  run('git', 'fetch', '-q', 'origin');
  const sha = run('git', 'rev-parse', 'HEAD');
  if (run('git', 'rev-parse', `origin/${branch}`) !== sha)
    throw new Error('Push the branch first.');
  // Otherwise it would take back what others put live.
  if (run('git', 'rev-list', '--count', 'HEAD..origin/main') !== '0')
    throw new Error('Merge the newest main into the branch first.');
  // A rollback cannot undo a changed database.
  if (run('git', 'diff', '--name-only', 'origin/main', '--', 'supabase'))
    throw new Error('A database change is released by hand, after GitHub.');
  const { number, state } = JSON.parse(
    run('gh', 'pr', 'view', branch, '--json', 'number,state'),
  );
  if (state !== 'OPEN') throw new Error('Open a pull request first.');

  say('Quick checks …');
  await together(['npm run typecheck', 'npm run lint', 'npm run format:check']);
  await together(['npm test']);
  run('npm', 'run', 'build');
  run('npm', 'run', 'build:worker:check');

  const live = liveVersion(use);
  // A second try of the same branch goes back to what was there before both.
  const previous = open && open.version === live ? open.previous : live;
  const text = run('npx', 'wrangler', 'deploy', '--message', `#${number}`);
  const version = /Current Version ID:\s*([0-9a-f-]{36})/.exec(text)?.[1];
  if (!version) throw new Error(`No version in: ${text.slice(-500)}`);
  const done = { branch, number, sha, version, previous };
  note.write(done);
  say(`Live: ${version} (before: ${previous})`);
  if (!(await healthy(use))) {
    takeBack(done, 'The live site did not answer as expected', use);
    note.clear();
    throw new Error('Taken back: the live site did not answer as expected.');
  }
  say('The live site serves this build. Next: npm run release:settle');
  return done;
}

/** GitHub's result for exactly the commit that is live. */
async function verdict({ sha }, { run, wait }) {
  for (;;) {
    const runs = JSON.parse(
      run(
        ...['gh', 'run', 'list', '--workflow', 'Verify', '--commit', sha],
        ...['--event', 'pull_request', '--json', 'status,conclusion,url'],
      ),
    );
    if (runs[0]?.status === 'completed') return runs[0];
    await wait(20);
  }
}

export async function settle(use = tools) {
  const { run, note, say } = use;
  const release = note.read();
  if (!release) throw new Error('There is no release to settle.');
  const { conclusion, url } = await verdict(release, use);
  if (conclusion === 'success') {
    run(
      ...['gh', 'pr', 'merge', String(release.number), '--merge'],
      ...['--match-head-commit', release.sha],
    );
    note.clear();
    say(`Green and merged: #${release.number}`);
    return true;
  }
  takeBack(release, `Check of #${release.number}: ${conclusion}`, use);
  note.clear();
  say(`Go on in the branch ${release.branch}: ${url}`);
  return false;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href)
  try {
    if (process.argv[2] === 'settle') {
      if (!(await settle())) process.exitCode = 1;
    } else await release();
  } catch (error) {
    console.error(error.stderr || error.message);
    process.exitCode = 1;
  }
