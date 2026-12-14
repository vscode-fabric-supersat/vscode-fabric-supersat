// TEMPORARY (#20): how Node's fs.watch behaves on this OS, for the watcher backstop. Run by
// test.yml's probe step on macOS; prints ::notice:: lines. Remove once #20 Phase 2 is done.
//
// For each base folder (os.tmpdir(), which on macOS is under the /var -> /private/var link, and
// one in the checkout) and each mode, several trials:
// - per folder: watch a folder, write files into it at 0, 10, 25, 50, 100, 250, 500 ms after
//   fs.watch returned: which are reported?
// - recursive: the same with { recursive: true }, plus a new subfolder made and written to at once.
// - adding watches: as the backstop does, a folder watched, then 20 subfolders each made, watched
//   and written to at once, with a write to the first folder each time. On macOS libuv shares one
//   FSEvents stream between all watches and restarts it when one is added: are events lost then?
// - one recursive watch: the same 20 subfolders made and written to, with no watch added.
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const DELAYS = [0, 10, 25, 50, 100, 250, 500];
const TRIALS = 10;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function trial(base, recursive, n) {
  const dir = fs.mkdtempSync(path.join(base, `probe-${recursive ? 'r' : 'f'}${n}-`));
  const seen = new Set();
  const names = [];
  const watcher = fs.watch(dir, { recursive }, (_event, name) => name && seen.add(String(name).split(path.sep).join('/')));
  const start = Date.now();
  for (const ms of DELAYS) {
    await sleep(Math.max(0, start + ms - Date.now()));
    fs.writeFileSync(path.join(dir, `f${ms}.txt`), 'x');
    names.push(`f${ms}.txt`);
  }
  if (recursive) {
    fs.mkdirSync(path.join(dir, 'sub', 'deep'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'sub', 'deep', 'new.txt'), 'x');
    names.push('sub/deep/new.txt');
  }
  await sleep(1500);
  watcher.close();
  const sample = [...seen].slice(0, 6).join(' ');
  fs.rmSync(dir, { recursive: true, force: true });
  return { missed: names.filter((name) => !seen.has(name)), sample };
}

async function adding(base, recursive, n) {
  const dir = fs.mkdtempSync(path.join(base, `probe-${recursive ? 'one' : 'add'}${n}-`));
  const seen = new Set();
  const names = [];
  const note = (prefix) => (_event, name) => name && seen.add(prefix + String(name).split(path.sep).join('/'));
  const watchers = [fs.watch(dir, { recursive }, note(''))];
  await sleep(200);
  for (let i = 0; i < 20; i++) {
    fs.mkdirSync(path.join(dir, `s${i}`));
    if (!recursive) {
      watchers.push(fs.watch(path.join(dir, `s${i}`), note(`s${i}/`)));
    }
    fs.writeFileSync(path.join(dir, `s${i}`, 'a.txt'), 'x');
    fs.writeFileSync(path.join(dir, `top${i}.txt`), 'x');
    names.push(`s${i}/a.txt`, `top${i}.txt`);
  }
  await sleep(1500);
  watchers.forEach((w) => w.close());
  fs.rmSync(dir, { recursive: true, force: true });
  return names.filter((name) => !seen.has(name)).length;
}

const bases = { tmpdir: os.tmpdir(), checkout: path.resolve('.vscode-test', 'probe') };
fs.mkdirSync(bases.checkout, { recursive: true });
console.log(`tmpdir ${os.tmpdir()} -> ${fs.realpathSync(os.tmpdir())}; node ${process.version}`);
for (const [label, base] of Object.entries(bases)) {
  for (const recursive of [false, true]) {
    const missed = new Map();
    let sample = '';
    for (let n = 0; n < TRIALS; n++) {
      const result = await trial(base, recursive, n);
      sample ||= result.sample;
      for (const name of result.missed) {
        missed.set(name, (missed.get(name) ?? 0) + 1);
      }
    }
    const summary = [...missed].map(([name, count]) => `${name} ${count}/${TRIALS}`).join(', ') || 'none';
    console.log(`::notice title=fs.watch probe (#20)::${label}, ${recursive ? 'recursive' : 'per folder'}: missed ${summary}; names seen e.g. ${sample}`);
  }
}
for (const [label, base] of Object.entries(bases)) {
  for (const recursive of [false, true]) {
    const missed = [];
    for (let n = 0; n < 5; n++) {
      missed.push(await adding(base, recursive, n));
    }
    console.log(`::notice title=fs.watch probe (#20)::${label}, ${recursive ? 'one recursive watch' : 'adding watches'}: missed ${missed.join(', ')} of 40 per trial`);
  }
}
fs.rmSync(bases.checkout, { recursive: true, force: true });
