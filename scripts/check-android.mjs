// Tries the phone features on a running virtual phone, with stand-ins for
// Signal and the website. Run it before releasing a new Android app:
//   npm run check:android
// It only touches an emulator, never a real phone, and takes about 4 minutes.
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { createCipheriv, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import http from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';

const APP = 'app.backontrack';
const SIGNAL = 'org.thoughtcrime.securesms';
const run = (command, args, options) =>
  execFileSync(command, args, {
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    ...options,
  });
const phone = run('adb', ['devices']).match(/^(emulator-\d+)\tdevice$/m)?.[1];
if (!phone) throw new Error('Start a virtual phone (Android emulator) first.');
const adb = (...args) => run('adb', ['-s', phone, ...args]);
const shell = (command, input) =>
  run('adb', ['-s', phone, 'shell', command], { input });
const sleep = (seconds) => setTimeout(seconds * 1000);
const key = (name) => shell(`input keyevent ${name}`);

// ---- The stand-in for the website ------------------------------------------
const secret = Buffer.alloc(32, 7);
const orders = [];
let studyEnd = 0;
let confirmed = 0;
let loads = 0;
function seal(until) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', secret, iv);
  return Buffer.concat([
    iv,
    cipher.update(String(until).padStart(15, '0')),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString('base64url');
}
const site = http.createServer((request, response) => {
  // An order stays until it is carried out: the page that took it may be
  // closed before that.
  if (request.url === '/orders') response.end(orders[0] ?? '');
  else if (request.url === '/done') response.end(orders.shift() && '');
  else if (request.url === '/api/study-time')
    response.end(
      JSON.stringify({
        content: seal(studyEnd),
        age: Date.now() - confirmed,
      }),
    );
  else {
    if (request.url === '/') loads++;
    response.setHeader('Content-Type', 'text/html');
    response.end(
      '<script>(async()=>{for(;;){try{const o=await(await fetch("/orders")).text();if(o){eval(o);await fetch("/done")}}catch{}await new Promise(r=>setTimeout(r,200))}})()</script>',
    );
  }
});
/** Another device studies until then; it confirmed it so long ago. */
function elsewhere(until, age = 0) {
  studyEnd = until;
  confirmed = Date.now() - age;
}
async function page(order) {
  shell(`am start -n ${APP}/.MainActivity`);
  orders.push(order);
  try {
    await within(30, 'the page did it', () => !orders.length);
  } finally {
    orders.length = 0;
  }
  await sleep(0.7);
}

// ---- The phone -------------------------------------------------------------
const now = () => Number(shell('date +%s%3N'));
const store = (name, content) =>
  shell(
    `run-as ${APP} sh -c 'mkdir -p shared_prefs; cat > shared_prefs/${name}.xml'`,
    `<?xml version='1.0' encoding='utf-8' standalone='yes' ?><map>${content}</map>`,
  );
/** Starts afresh with Anna as the only picked person. */
async function begin(anna = {}, attempt = 1) {
  key('WAKEUP');
  shell(`am force-stop ${APP}`);
  // The last check's message would be read again.
  post();
  const person = {
    ...{ name: 'Anna', minutes: 60, seconds: 6, quietFrom: 0, quietTo: 0 },
    ...anna,
  };
  store(
    'contacts',
    `<string name="people">${JSON.stringify([person]).replaceAll('"', '&quot;')}</string>`,
  );
  store('study', '');
  // Android starts it again by itself, and then it keeps what it read before.
  shell(`am force-stop ${APP}`);
  elsewhere(0);
  await page(
    `BackOnTrackAndroid.studySource('x','${secret.toString('base64url')}')`,
  );
  // Android may start the app while its storage is written; then the app
  // writes back what it had read before, without Anna. Or a page that was just
  // closed took the order, and the phone does not know where to ask.
  if (
    !saved().includes('"name":"Anna"') ||
    !saved('study').includes('name="reader"')
  ) {
    if (attempt === 6) throw new Error('The phone does not keep its setup.');
    return begin(anna, attempt + 1);
  }
  key('HOME');
  return now();
}
const post = (time) =>
  shell(
    `am broadcast -n ${SIGNAL}/.Post --es who Anna${time ? ` --es time ${time}` : ''}`,
  );
const announced = (time) =>
  shell('dumpsys notification --noredact').includes(`tag=anna@${time} `);
const sounds = () =>
  /usage=USAGE_ALARM/.test(
    shell('dumpsys audio | grep AudioPlaybackConfiguration || true'),
  );
const asking = () =>
  shell('dumpsys window | grep mCurrentFocus').includes('.Question');
const saved = (name = 'contacts') =>
  shell(`run-as ${APP} cat shared_prefs/${name}.xml`).replaceAll('&quot;', '"');
/** Seconds until it is true; an error if it takes longer than allowed. */
async function within(seconds, what, check) {
  const start = Date.now();
  while (Date.now() - start < seconds * 1000) {
    if (check()) return;
    await sleep(0.3);
  }
  throw new Error(`${what}: not within ${seconds} s`);
}
const not = (what, wrong) => {
  if (wrong) throw new Error(what);
};
/** A message during study time is held back. */
async function held(time) {
  post(time);
  key('SLEEP');
  await sleep(3);
  not('announced during study time', announced(time));
}

const HOUR = 3_600_000;
const checks = {
  'an address opens in the running app without loading it again': async () => {
    await begin();
    await page('window.kept = true');
    const before = loads;
    // The second time it is there already.
    for (const hash of ['pomodoro', 'assistant', 'assistant']) {
      key('HOME');
      shell(
        `am start -n ${APP}/.MainActivity -a android.intent.action.VIEW -d 'http://localhost:5173/#${hash}'`,
      );
      await sleep(1.5);
      await page(
        `if (!window.kept || location.hash !== '#${hash}') throw new Error()`,
      );
    }
    not('the page was loaded again', loads !== before);
  },
  'a message is announced at once, with a sound': async () => {
    const time = await begin();
    post(time);
    await within(5, 'announced', () => announced(time));
    await within(3, 'sound', sounds);
  },
  'own timer: announced when study time is over': async () => {
    const time = await begin();
    await page(`BackOnTrackAndroid.studying(${time + 12_000},true)`);
    key('HOME');
    await held(time);
    await within(20, 'announced', () => announced(time));
  },
  'own timer: announced when it is paused': async () => {
    const time = await begin();
    await page(`BackOnTrackAndroid.studying(${time + HOUR},true)`);
    await held(time);
    key('WAKEUP');
    await page('BackOnTrackAndroid.studying(0,true)');
    await within(3, 'announced', () => announced(time));
  },
  'timer elsewhere: announced when study time is over': async () => {
    const time = await begin();
    elsewhere(time + 12_000);
    await held(time);
    await within(20, 'announced', () => announced(time));
  },
  'timer elsewhere, stopped early: announced on a phone in deep sleep':
    async () => {
      const time = await begin();
      elsewhere(time + HOUR);
      await held(time);
      shell('dumpsys battery unplug; dumpsys deviceidle force-idle');
      try {
        elsewhere(0);
        await within(90, 'announced', () => announced(time));
      } finally {
        shell('dumpsys deviceidle unforce; dumpsys battery reset');
      }
    },
  'timer elsewhere, device closed: announced without its word': async () => {
    const time = await begin();
    elsewhere(time + HOUR, 280_000);
    await held(time);
    await within(90, 'announced', () => announced(time));
  },
  'a new AI service is only asked after the user allowed it': async () => {
    const asks = (host) =>
      page(
        `BackOnTrackAndroid.ask(crypto.randomUUID(),JSON.stringify({url:'https://${host}/v1/models',method:'GET',headers:{}}))`,
      );
    /** The middle of what has this id on the screen; null if there is none. */
    const find = (id) => {
      shell('uiautomator dump /sdcard/screen.xml');
      const bounds = new RegExp(
        `resource-id="android:id/${id}"[^>]*bounds="\\[(\\d+),(\\d+)\\]\\[(\\d+),(\\d+)\\]"`,
      ).exec(shell('cat /sdcard/screen.xml'));
      if (!bounds) return null;
      const [left, top, right, bottom] = bounds.slice(1).map(Number);
      return `${(left + right) / 2} ${(top + bottom) / 2}`;
    };
    const allowed = () =>
      shell(`run-as ${APP} cat shared_prefs/ai.xml 2>/dev/null || true`);
    await begin();
    await asks('new.example');
    // Twice at once is one question.
    await asks('new.example');
    await within(10, 'asked', () => find('button2'));
    not(
      'without a word',
      !shell('cat /sdcard/screen.xml').includes('new.example'),
    );
    shell(`input tap ${find('button2')}`);
    await within(5, 'closed', () => !find('button2'));
    not('allowed after a no', allowed().includes('new.example'));
    await asks('new.example');
    await within(10, 'asked again', () => find('button1'));
    shell(`input tap ${find('button1')}`);
    await within(5, 'allowed', () => allowed().includes('new.example'));
    await asks('new.example');
    not('asked although allowed', find('button1'));
    await asks('ki-toolbox.scc.kit.edu');
    not('asked for a known one', find('button1'));
  },
  'opening the chat counts as answered': async () => {
    const time = await begin();
    post(time);
    await within(5, 'announced', () => announced(time));
    shell(`am start -n ${SIGNAL}/.Main`);
    await sleep(2);
    post();
    await within(4, 'answered', () => saved().includes('"since":0'));
    not('the message stayed', announced(time));
  },
  'the alarm rings, and the screen asks about it': async () => {
    const time = now();
    const since = time - HOUR;
    await begin({ since, lastMessage: since, next: time + 9_000 });
    key('SLEEP');
    await within(20, 'alarm', sounds);
    key('WAKEUP');
    await within(5, 'question', asking);
    await sleep(2);
    not('the question went away by itself', !asking());
  },
  'quiet hours hold messages back': async () => {
    const time = await begin({ quietFrom: 0, quietTo: 1439 });
    post(time);
    await sleep(4);
    not('announced during quiet hours', announced(time));
  },
};

/** The stand-in for Signal, built like the app itself. */
async function buildSignal(work) {
  const sdk = process.env.ANDROID_HOME || join(homedir(), 'Android/Sdk');
  const newest = async (folder) =>
    join(
      sdk,
      folder,
      (await readdir(join(sdk, folder)))
        .filter((name) => /^(android-)?[\d.]+$/.test(name))
        .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
        .at(-1),
    );
  const tools = await newest('build-tools');
  const platform = join(await newest('platforms'), 'android.jar');
  const jdks = join(homedir(), '.jdks');
  const javac = [
    process.env.JAVA_HOME,
    ...(existsSync(jdks)
      ? (await readdir(jdks)).map((name) => join(jdks, name))
      : []),
  ]
    .filter(Boolean)
    .map((home) => join(home, 'bin/javac'))
    .find(existsSync);
  const source = 'apps/android/test/signal';
  const apk = join(work, 'signal.apk');
  const store = join(work, 'signal.keystore');
  run(join(tools, 'aapt2'), [
    ...['link', '-I', platform, '-o', apk],
    ...['--manifest', join(source, 'AndroidManifest.xml')],
    ...['--min-sdk-version', '28', '--target-sdk-version', '36'],
  ]);
  run(javac ?? 'javac', [
    ...['--release', '17', '-Xlint:-options', '-classpath', platform],
    ...['-d', join(work, 'signal')],
    ...['Main.java', 'Post.java'].map((name) => join(source, name)),
  ]);
  const classes = join(work, 'signal', ...SIGNAL.split('.'));
  run(join(tools, 'd8'), [
    ...['--min-api', '28', '--lib', platform, '--output', work],
    ...(await readdir(classes)).map((name) => join(classes, name)),
  ]);
  run('zip', ['-qj', apk, join(work, 'classes.dex')]);
  run('keytool', [
    ...['-genkeypair', '-keystore', store, '-storepass', 'test-only'],
    ...['-alias', 'a', '-keyalg', 'RSA', '-dname', 'CN=Test'],
  ]);
  run(join(tools, 'apksigner'), [
    ...['sign', '--ks', store, '--ks-pass', 'pass:test-only', apk],
  ]);
  return apk;
}

const only = process.argv[2];
const work = await mkdtemp(join(tmpdir(), 'back-on-track-phone-'));
let failed = 0;
try {
  await mkdir(join(work, 'app'));
  run('node', ['scripts/build-android.mjs', `--test=${join(work, 'app')}`]);
  const signal = await buildSignal(work);
  for (const name of [SIGNAL, APP])
    if (shell(`pm list packages ${name}`).trim()) adb('uninstall', name);
  adb('install', '-g', signal);
  adb('install', '-g', join(work, 'app/back-on-track.apk'));
  shell(`cmd notification allow_listener ${APP}/${APP}.SignalListener`);
  for (const right of ['GET_USAGE_STATS', 'SYSTEM_ALERT_WINDOW'])
    shell(`appops set ${APP} ${right} allow`);
  await new Promise((resolve, reject) =>
    site.once('error', reject).listen(5173, resolve),
  );
  adb('reverse', 'tcp:5173', 'tcp:5173');
  // Android takes a moment to connect a newly installed listener.
  await begin();
  const first = now();
  post(first);
  await within(60, 'listening', () => announced(first));
  for (const [name, check] of Object.entries(checks)) {
    if (only && !name.includes(only)) continue;
    try {
      await check();
      console.log(`✓ ${name}`);
    } catch (error) {
      failed++;
      console.log(`✘ ${name}\n    ${error.message}`);
      // What the phone believed, without the key.
      console.log(
        shell(`run-as ${APP} cat shared_prefs/study.xml; date +%s%3N`)
          .split('\n')
          .filter((line) => !/xml|map|key|reader/.test(line))
          .join('\n'),
      );
    }
  }
} finally {
  site.close();
  site.closeAllConnections();
  await rm(work, { recursive: true });
}
if (failed) throw new Error(`${failed} phone checks failed.`);
