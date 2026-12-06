// @ts-check
import { spawn, spawnSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { mkdir, rename, writeFile, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

function isFileSync(filePath) {
  try { return statSync(filePath).isFile(); }
  catch { return false; }
}

/**
 * Split a command-line string into argv tokens while preserving quoted paths.
 * @param {string} s
 * @returns {string[]}
 */
export function parseCmdline(s) {
  return String(s).match(/"[^"]+"|'[^']+'|\S+/g)?.map((x) => x.replace(/^["']|["']$/g, '')) ?? [];
}

/** @returns {string[]} */
export function ffmpegArgv() {
  return parseCmdline(process.env.VIDEO_QA_FFMPEG || process.env.ANIM_FFMPEG || 'ffmpeg');
}

/** @returns {string[]} */
export function ffprobeArgv() {
  return parseCmdline(process.env.VIDEO_QA_FFPROBE || process.env.ANIM_FFPROBE || 'ffprobe');
}

/**
 * Resolve a CLI executable path on Windows using PATHEXT/PATH without shell expansion.
 * @param {string} cmd
 * @param {Record<string, string | undefined>} [env]
 */
export function resolveCommand(cmd, env = process.env) {
  if (typeof cmd !== 'string' || !cmd.length) throw Error('Command must be a non-empty string');
  if (/[\r\n\0]/.test(cmd)) throw Error('Invalid control character in command');
  if (process.platform !== 'win32') return cmd;

  const pathext = env.PATHEXT || process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD';
  const exts = pathext.split(';').map((e) => e.trim().toLowerCase()).filter(Boolean);
  const hasSep = /[\\/:]/.test(cmd);
  const hasExt = Boolean(path.extname(cmd));

  if (hasSep) {
    if (isFileSync(cmd)) return cmd;
    if (!hasExt) {
      for (const ext of exts) {
        if (isFileSync(cmd + ext)) return cmd + ext;
      }
    }
    return cmd;
  }

  const rawPath = env.PATH || env.Path || process.env.PATH || process.env.Path || '';
  for (const rawDir of rawPath.split(';')) {
    const dir = rawDir.trim().replace(/^"(.*)"$/, '$1');
    if (!dir) continue;
    if (hasExt) {
      const candidate = path.join(dir, cmd);
      if (isFileSync(candidate)) return candidate;
    } else {
      for (const ext of exts) {
        const candidate = path.join(dir, cmd + ext);
        if (isFileSync(candidate)) return candidate;
      }
      const exact = path.join(dir, cmd);
      if (isFileSync(exact)) return exact;
    }
  }
  return cmd;
}

/**
 * Spawn an executable safely across platforms, handling Windows .cmd/.bat shims without shell: true.
 * @param {string} cmd
 * @param {string[]} [args]
 * @param {import('node:child_process').SpawnOptions} [options]
 */
export function spawnCommand(cmd, args = [], options = {}) {
  if (!Array.isArray(args) || args.some((a) => typeof a !== 'string' || /[\r\n\0]/.test(a))) {
    throw Error('Invalid control character in command argument');
  }
  if (process.platform !== 'win32') return spawn(cmd, args, options);

  const resolved = resolveCommand(cmd, options.env);
  if (/\.(cmd|bat)$/i.test(resolved)) {
    const tokens = [resolved, ...args];
    for (const token of tokens) {
      if (token.includes('"')) throw Error('Unsupported double-quote in Windows .cmd/.bat argument');
    }
    const line = '"' + tokens.map((token) => `"${token}"`).join(' ') + '"';
    const comspec = options.env?.ComSpec || process.env.ComSpec || 'cmd.exe';
    return spawn(comspec, ['/d', '/s', '/c', line], {
      ...options,
      shell: false,
      windowsVerbatimArguments: true,
    });
  }
  return spawn(resolved, args, { ...options, shell: false });
}

/**
 * Terminate a child process tree across platforms.
 * @param {import('node:child_process').ChildProcess} child
 */
export function terminate(child) {
  if (!child?.pid) return;
  if (process.platform === 'win32') {
    const killer = spawn('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], {
      windowsHide: true, stdio: 'ignore',
    });
    killer.on('error', () => { try { child.kill(); } catch {} });
    killer.on('exit', (code) => { if (code !== 0) { try { child.kill(); } catch {} } });
  } else {
    try { process.kill(-child.pid, 'SIGKILL'); }
    catch (error) { if (error?.code !== 'ESRCH') { try { child.kill('SIGKILL'); } catch {} } }
  }
}

/**
 * Run a synchronous command without throwing on ENOENT.
 * @param {string[]} argv
 * @param {{ cwd?: string, input?: Buffer|string, maxBuffer?: number, timeout?: number }} [opts]
 */
export function tryRun(argv, opts = {}) {
  const rawCmd = argv[0];
  const args = argv.slice(1);
  let cmd = process.platform === 'win32' ? resolveCommand(rawCmd) : rawCmd;
  let spawnArgs = args;
  let verbatim = false;

  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(cmd)) {
    const tokens = [cmd, ...args];
    for (const token of tokens) {
      if (token.includes('"')) throw Error('Unsupported double-quote in Windows .cmd/.bat argument');
    }
    const line = '"' + tokens.map((token) => `"${token}"`).join(' ') + '"';
    cmd = process.env.ComSpec || 'cmd.exe';
    spawnArgs = ['/d', '/s', '/c', line];
    verbatim = true;
  }

  const r = spawnSync(cmd, spawnArgs, {
    cwd: opts.cwd,
    input: opts.input,
    encoding: 'buffer',
    windowsHide: true,
    shell: false,
    ...(verbatim ? { windowsVerbatimArguments: true } : {}),
    maxBuffer: opts.maxBuffer ?? (1 << 28),
    ...(opts.timeout ? { timeout: opts.timeout, killSignal: 'SIGKILL' } : {}),
  });
  return {
    status: r.status,
    stdout: (r.stdout ?? Buffer.alloc(0)).toString('utf8'),
    stderr: (r.stderr ?? Buffer.alloc(0)).toString('utf8'),
    stdoutBuf: r.stdout ?? Buffer.alloc(0),
    ...(r.error ? { spawnError: r.error.message } : {}),
  };
}

/**
 * Run an asynchronous command without throwing on ENOENT.
 * @param {string[]} argv
 * @param {{ cwd?: string, input?: Buffer|string, maxBuffer?: number, timeout?: number }} [opts]
 * @returns {Promise<{ status: number|null, stdout: string, stderr: string, stdoutBuf: Buffer, spawnError?: string }>}
 */
export function tryRunAsync(argv, opts = {}) {
  return new Promise((resolve) => {
    const maxBuffer = opts.maxBuffer ?? (1 << 28);
    let child;
    try {
      child = spawnCommand(argv[0], argv.slice(1), {
        cwd: opts.cwd,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      resolve({
        status: null,
        stdout: '',
        stderr: '',
        stdoutBuf: Buffer.alloc(0),
        spawnError: err.message,
      });
      return;
    }

    const outChunks = [];
    const errChunks = [];
    let outLen = 0;
    let errLen = 0;
    let settled = false;
    let abortReason = null;

    const finish = (status, spawnError) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      const stdoutBuf = Buffer.concat(outChunks);
      const stderr = Buffer.concat(errChunks).toString('utf8');
      resolve({
        status,
        stdout: stdoutBuf.toString('utf8'),
        stderr,
        stdoutBuf,
        ...(spawnError ? { spawnError } : {}),
      });
    };

    const timer = opts.timeout
      ? setTimeout(() => {
          abortReason = 'ETIMEDOUT';
          terminate(child);
        }, opts.timeout)
      : null;

    child.stdout.on('data', (chunk) => {
      outLen += chunk.length;
      if (outLen > maxBuffer) {
        if (!abortReason) {
          abortReason = 'maxBuffer exceeded';
          terminate(child);
        }
        return;
      }
      outChunks.push(chunk);
    });

    child.stderr.on('data', (chunk) => {
      errLen += chunk.length;
      if (errLen <= maxBuffer) {
        errChunks.push(chunk);
      }
    });

    child.on('error', (err) => finish(null, err.message));
    child.on('close', (code) => {
      if (abortReason) finish(null, abortReason);
      else finish(code, undefined);
    });

    if (opts.input !== undefined && opts.input !== null) {
      child.stdin.end(opts.input);
    } else {
      child.stdin.end();
    }
  });
}

/**
 * Run a synchronous command, throwing a descriptive error if spawning fails.
 * @param {string[]} argv
 * @param {{ cwd?: string, input?: Buffer|string, maxBuffer?: number, timeout?: number }} [opts]
 */
export function runSync(argv, opts = {}) {
  const r = tryRun(argv, opts);
  if (r.spawnError) {
    throw new Error(`Failed to run ${argv[0]}: ${r.spawnError}`);
  }
  return r;
}

/**
 * Run an asynchronous command, throwing a descriptive error if spawning fails.
 * @param {string[]} argv
 * @param {{ cwd?: string, input?: Buffer|string, maxBuffer?: number, timeout?: number }} [opts]
 */
export async function runAsync(argv, opts = {}) {
  const r = await tryRunAsync(argv, opts);
  if (r.spawnError) {
    throw new Error(`Failed to run ${argv[0]}: ${r.spawnError}`);
  }
  return r;
}

/**
 * Atomically write JSON via temp file + rename.
 * @param {string} filePath
 * @param {unknown} data
 */
export async function atomicWriteJson(filePath, data) {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  await writeFile(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  try {
    await rename(tmp, filePath);
  } catch (err) {
    await unlink(tmp).catch(() => {});
    throw err;
  }
}
