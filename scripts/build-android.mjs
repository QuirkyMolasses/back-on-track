// Builds the Android app with the plain Android SDK tools (no Gradle) into
// apps/web/public, from where the web app offers it for download.
//   npm run build:android                 the released app
//   npm run build:android -- --new-key    once, to create the signing key
//   npm run build:android -- --test=DIR   a debuggable app for localhost
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import {
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

if (existsSync('.env')) process.loadEnvFile('.env');
const testDir = process.argv
  .find((argument) => argument.startsWith('--test='))
  ?.slice(7);
const live = JSON.parse(
  (await readFile('wrangler.jsonc', 'utf8')).match(
    /"vars":\s*(\{[^}]*\})/,
  )?.[1] ?? '{}',
).APP_ORIGIN;
const origin = testDir ? 'http://localhost:5173' : live;
if (!origin || new URL(origin).origin !== origin)
  throw new Error('wrangler.jsonc needs an exact APP_ORIGIN.');
const auth = process.env.VITE_SUPABASE_URL;
if (!auth && !testDir) throw new Error('.env needs VITE_SUPABASE_URL.');

/** The newest installed version of an SDK folder, without previews. */
const sdk = process.env.ANDROID_HOME || join(homedir(), 'Android/Sdk');
async function newest(folder) {
  const names = (await readdir(join(sdk, folder)))
    .filter((name) => /^(android-)?[\d.]+$/.test(name))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  if (!names.length) throw new Error(`No ${folder} in ${sdk}.`);
  return join(sdk, folder, names.at(-1));
}
const tools = await newest('build-tools');
const platform = join(await newest('platforms'), 'android.jar');
const run = (command, args, options = {}) =>
  execFileSync(command, args, {
    stdio: ['ignore', 'pipe', 'inherit'],
    encoding: 'utf8',
    ...options,
  });
const tool = (name) => join(tools, name);
/** JAVA_HOME, else a JDK that IntelliJ downloaded, else the one on the path. */
async function compiler() {
  const jdks = join(homedir(), '.jdks');
  const homes = [
    process.env.JAVA_HOME,
    ...(existsSync(jdks)
      ? (await readdir(jdks)).map((name) => join(jdks, name))
      : []),
  ];
  return (
    homes
      .filter(Boolean)
      .map((home) => join(home, 'bin/javac'))
      .find(existsSync) ?? 'javac'
  );
}

// The signing key stays outside the project. Android only installs an update
// that is signed with the same key, so it must never be replaced.
const keys =
  process.env.BOT_ANDROID_KEYS || join(homedir(), '.config/back-on-track');
const keystore = join(keys, 'android.keystore');
const passwordFile = join(keys, 'android.password');
const links = 'apps/web/public/.well-known/assetlinks.json';
if (!existsSync(keystore)) {
  if (!process.argv.includes('--new-key') || existsSync(links))
    throw new Error(
      `No signing key at ${keystore}. Restore it from your backup; only the very first build creates one with --new-key.`,
    );
  await mkdir(keys, { recursive: true, mode: 0o700 });
  await writeFile(passwordFile, randomBytes(24).toString('hex'), {
    mode: 0o600,
    flag: 'wx',
  });
  run('keytool', [
    ...['-genkeypair', '-keystore', keystore, '-storetype', 'PKCS12'],
    ...['-storepass:file', passwordFile, '-alias', 'app'],
    ...['-keyalg', 'RSA', '-keysize', '4096', '-validity', '18250'],
    ...['-dname', 'CN=Back on Track'],
  ]);
  execFileSync('chmod', ['600', keystore]);
}

const version = JSON.parse(await readFile('apps/android/version.json', 'utf8'));
const testCode = process.argv.find((argument) =>
  argument.startsWith('--code='),
);
if (testDir && testCode) version.code = Number(testCode.slice(7));
const work = await mkdtemp(join(tmpdir(), 'back-on-track-android-'));
try {
  await cp('apps/android/res', join(work, 'res'), { recursive: true });
  await mkdir(join(work, 'res/drawable-nodpi'));
  await copyFile(
    'apps/web/public/icons/icon-512.png',
    join(work, 'res/drawable-nodpi/icon.png'),
  );
  await writeFile(
    join(work, 'AndroidManifest.xml'),
    (await readFile('apps/android/AndroidManifest.xml', 'utf8'))
      .replaceAll('@ORIGIN_HOST@', new URL(origin).host)
      .replaceAll('@CLEARTEXT@', String(Boolean(testDir))),
  );
  await mkdir(join(work, 'java'));
  await writeFile(
    join(work, 'java/Config.java'),
    `package app.backontrack;
final class Config {
    static final String ORIGIN = ${JSON.stringify(origin)};
    static final String AUTH_HOST = ${JSON.stringify(auth ? new URL(auth).host : '')};
    static final int VERSION = ${Number(version.code)};
    static final boolean DEBUG = ${Boolean(testDir)};
    private Config() {}
}
`,
  );
  run(tool('aapt2'), [
    ...['compile', '--dir', join(work, 'res'), '-o', join(work, 'res.zip')],
  ]);
  run(tool('aapt2'), [
    ...['link', '-I', platform, '-o', join(work, 'app.apk')],
    ...['--manifest', join(work, 'AndroidManifest.xml')],
    ...['--java', join(work, 'java')],
    ...['--min-sdk-version', '26', '--target-sdk-version', '36'],
    ...['--version-code', String(version.code)],
    ...['--version-name', version.name],
    ...(testDir ? ['--debug-mode'] : []),
    join(work, 'res.zip'),
  ]);
  const sources = async (folder) =>
    (await readdir(folder, { recursive: true }))
      .filter((name) => name.endsWith('.java'))
      .map((name) => join(folder, name));
  run(await compiler(), [
    ...['--release', '17', '-Xlint:-options', '-classpath', platform],
    ...['-d', join(work, 'classes')],
    ...(await sources('apps/android/src')),
    ...(await sources(join(work, 'java'))),
  ]);
  run(tool('d8'), [
    ...['--release', '--min-api', '26', '--lib', platform, '--output', work],
    ...(await readdir(join(work, 'classes'), { recursive: true }))
      .filter((name) => name.endsWith('.class'))
      .map((name) => join(work, 'classes', name)),
  ]);
  run('zip', ['-qj', join(work, 'app.apk'), join(work, 'classes.dex')]);
  const out = join(testDir || 'apps/web/public', 'back-on-track.apk');
  run(tool('zipalign'), ['-f', '-p', '4', join(work, 'app.apk'), out]);
  run(tool('apksigner'), [
    ...['sign', '--ks', keystore, '--ks-pass', `file:${passwordFile}`],
    ...['--v4-signing-enabled', 'false', out],
  ]);
  run(tool('apksigner'), ['verify', '--min-sdk-version', '26', out]);
  // Installed apps compare it with their own version.
  await writeFile(
    join(testDir || 'apps/web/public', 'android.json'),
    `${JSON.stringify({ code: version.code })}\n`,
  );
  if (!testDir) {
    const fingerprint = run('keytool', [
      ...['-list', '-v', '-keystore', keystore],
      ...['-storepass:file', passwordFile, '-alias', 'app'],
    ]).match(/SHA256: ([0-9A-F:]+)/)[1];
    // Lets Android open the sign-in link of the e-mail in the app.
    await mkdir('apps/web/public/.well-known', { recursive: true });
    await writeFile(
      links,
      `${JSON.stringify(
        [
          {
            relation: ['delegate_permission/common.handle_all_urls'],
            target: {
              namespace: 'android_app',
              package_name: 'app.backontrack',
              sha256_cert_fingerprints: [fingerprint],
            },
          },
        ],
        null,
        2,
      )}\n`,
    );
  }
  console.log(`${out}: version ${version.name} (${version.code}), ${origin}`);
} finally {
  await rm(work, { recursive: true });
}
