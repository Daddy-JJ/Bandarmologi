import { spawnSync } from 'node:child_process';

const CANDIDATES = process.platform === 'win32'
  ? ['py', 'python3', 'python']
  : ['python3', 'python', 'py'];

export function findPython() {
  for (const cmd of CANDIDATES) {
    const probe = spawnSync(cmd, ['--version'], { stdio: 'ignore' });
    if (probe.status === 0) return cmd;
  }
  return null;
}

function runPython(pyCmd, args) {
  const res = spawnSync(pyCmd, args, { stdio: 'inherit' });
  if (res.error) throw res.error;
  return res.status ?? 1;
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop());

if (isMain) {
  const args = process.argv.slice(2);
  if (!args.length) {
    console.error('Usage: node scripts/py_run.mjs [--chain s1.py s2.py ...] | <python args...>');
    process.exit(2);
  }
  const pyCmd = findPython();
  if (!pyCmd) {
    console.error('No working Python interpreter found (tried python3, python, py).');
    process.exit(1);
  }
  if (args[0] === '--chain') {
    for (const scriptPath of args.slice(1)) {
      const code = runPython(pyCmd, [scriptPath]);
      if (code !== 0) process.exit(code);
    }
    process.exit(0);
  }
  process.exit(runPython(pyCmd, args));
}
