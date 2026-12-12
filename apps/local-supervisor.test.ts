import { expect, test } from 'bun:test';
import { startProcess } from './dev-local';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('supervisor restarts crashed children and stops after five failures', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'paper-supervisor-'));
  const file = join(directory, 'starts');
  const script = `import {appendFileSync} from 'node:fs'; appendFileSync(${JSON.stringify(file)},'x'); process.exit(1);`;
  const supervisor = startProcess('crash-test', process.execPath, ['-e', script], directory, 'http://127.0.0.1:1', { checkMs: 10, stalledMs: 100, backoffMs: 5 });
  try {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) { if ((await readFile(file, 'utf8').catch(() => '')).length === 5) break; await Bun.sleep(20); }
    await Bun.sleep(150);
    expect((await readFile(file, 'utf8')).length).toBe(5);
  } finally { supervisor.dispose(); await rm(directory, { recursive: true }); }
});
test('supervisor replaces a running child that never becomes ready', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'paper-supervisor-'));
  const file = join(directory, 'starts');
  const script = `import {appendFileSync} from 'node:fs'; appendFileSync(${JSON.stringify(file)},'x'); setInterval(()=>{},1000);`;
  const supervisor = startProcess('stall-test', process.execPath, ['-e', script], directory, 'http://127.0.0.1:1', { checkMs: 20, stalledMs: 100, backoffMs: 5 });
  try {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) { if ((await readFile(file, 'utf8').catch(() => '')).length >= 2) break; await Bun.sleep(20); }
    expect((await readFile(file, 'utf8')).length).toBeGreaterThanOrEqual(2);
  } finally { supervisor.dispose(); await rm(directory, { recursive: true }); }
});
