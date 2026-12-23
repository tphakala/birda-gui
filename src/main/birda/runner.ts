import {
  spawn,
  execFile,
  type ChildProcess,
  type ExecFileException,
  type ExecFileOptionsWithStringEncoding,
} from 'child_process';
import { createInterface } from 'readline';
import path from 'path';
import fs from 'fs';
import { app } from 'electron';
import type { BirdaEventEnvelope } from './types';
import { AnalysisCancelledError } from './analysis-session';
import { classifyExit } from './process-exit';
import { stripAnsi } from '$shared/birda-error';
import { BIRDA_CLI_VERSION, BIRDA_GITHUB_URL, CUDA_LIBS_DIR_NAME, CUDA_VERSION_FILE } from '$shared/constants';

const MAX_STDERR_LINES = 500;
/** A longer stderr line is cut to this many characters before it is kept or logged. */
const MAX_STDERR_LINE_CHARS = 1000;
/** How long the PATH lookup for birda may take. */
const WHICH_TIMEOUT_MS = 5000;
/** How long a short birda command (version, config, model listing) may run before it is killed. */
export const BIRDA_COMMAND_TIMEOUT_MS = 30_000;

function shortenLine(line: string): string {
  return line.length > MAX_STDERR_LINE_CHARS ? `${line.slice(0, MAX_STDERR_LINE_CHARS)}...` : line;
}
/** How long a cancelled birda gets to exit after SIGTERM before it is sent SIGKILL. */
export const CANCEL_KILL_TIMEOUT_MS = 10_000;

/** The child processes that run now, for killAll. */
const activeProcesses = new Set<ChildProcess>();
/** The ones killAll has sent a signal. */
const stoppedAtQuit = new WeakSet<ChildProcess>();

/**
 * execFile for a command the app waits for. The child is registered, so killAll stops it at quit; the callback then
 * gets an error that says so, since Node's own looks like a timeout.
 */
export function execTracked(
  file: string,
  args: string[],
  options: ExecFileOptionsWithStringEncoding,
  callback: (err: ExecFileException | null, stdout: string, stderr: string) => void,
): void {
  const child = execFile(file, args, options, (err, stdout, stderr) => {
    activeProcesses.delete(child);
    callback(err && stoppedAtQuit.has(child) ? new Error('stopped because the app quits') : err, stdout, stderr);
  });
  activeProcesses.add(child);
}

function hasExited(proc: ChildProcess): boolean {
  return proc.exitCode !== null || proc.signalCode !== null;
}

/**
 * Stops one child process: SIGTERM, then SIGKILL if it has not exited after
 * CANCEL_KILL_TIMEOUT_MS. stop() does nothing once the process has exited or a
 * stop is pending; call clear() when the process closes.
 */
function createStopper(proc: ChildProcess, onEscalate?: () => void): { stop: () => void; clear: () => void } {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return {
    stop() {
      if (hasExited(proc) || timer) return;
      proc.kill('SIGTERM');
      timer = setTimeout(() => {
        timer = null;
        if (!hasExited(proc)) {
          onEscalate?.();
          proc.kill('SIGKILL');
        }
      }, CANCEL_KILL_TIMEOUT_MS);
      timer.unref();
    },
    clear() {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    },
  };
}

/** A birda process registered for killAll, with a stopper. */
export interface SupervisedChild {
  /** SIGTERM, then SIGKILL if the process has not exited after CANCEL_KILL_TIMEOUT_MS. */
  stop: () => void;
  /** Call when the process closes or failed to start: clears the kill timer and unregisters it. */
  release: () => void;
}

/** Registers a child whose output is read as it comes. For a command the app only waits for, use execTracked. */
export function superviseChild(proc: ChildProcess, onEscalate?: () => void): SupervisedChild {
  activeProcesses.add(proc);
  const stopper = createStopper(proc, onEscalate);
  return {
    stop: stopper.stop,
    release() {
      stopper.clear();
      activeProcesses.delete(proc);
    },
  };
}

/**
 * Stops the child processes that still run, when the app ends. One that was
 * already sent a signal gets SIGKILL, since shutdown cannot wait for it. A quit
 * calls this twice (before-quit and will-quit in index.ts), so a child that
 * ignores SIGTERM is killed the second time.
 */
export function killAll(): void {
  for (const proc of activeProcesses) {
    if (!hasExited(proc)) {
      stoppedAtQuit.add(proc);
      proc.kill(proc.killed ? 'SIGKILL' : 'SIGTERM');
    }
  }
}

interface AnalysisOptions {
  model: string;
  minConfidence: number;
  executionProvider?: string | undefined;
  latitude?: number | undefined;
  longitude?: number | undefined;
  month?: number | undefined;
  day?: number | undefined;
  dayOfYear?: number | undefined;
  quiet?: boolean | undefined;
  outputDir?: string | undefined;
}

export type LogLevel = 'info' | 'warn' | 'error' | 'debug';

export interface AnalysisHandle {
  on(event: 'data', callback: (envelope: BirdaEventEnvelope) => void): void;
  on(event: 'log', callback: (level: LogLevel, message: string) => void): void;
  /** Each non-empty stderr line, colour codes removed. */
  on(event: 'stderr', callback: (line: string) => void): void;
  cancel: () => void;
  promise: Promise<void>;
}

let configuredBirdaPath: string | null = null;

/** Sets the user-configured birda path; null goes back to the bundled or PATH birda. */
export function setBirdaPath(p: string | null): void {
  configuredBirdaPath = p;
}

function getExecutionProviderFlag(ep: string | undefined): string | null {
  if (!ep) return null;

  const flagMap: Record<string, string> = {
    auto: '--gpu',
    cpu: '--cpu',
    cuda: '--cuda',
    tensorrt: '--tensorrt',
    coreml: '--coreml',
    directml: '--directml',
    rocm: '--rocm',
    openvino: '--openvino',
    onednn: '--onednn',
    qnn: '--qnn',
    acl: '--acl',
    armnn: '--armnn',
    xnnpack: '--xnnpack',
  };

  return flagMap[ep.toLowerCase()] ?? null;
}

/**
 * Environment for birda children. NO_COLOR keeps birda's log output free of
 * ANSI escapes, which would show as junk in the log panel and in error text.
 *
 * On macOS and Linux it also sets ORT_DYLIB_PATH to the ONNX Runtime library
 * next to the real birda binary, when that file exists (see birda#442). A
 * non-empty ORT_DYLIB_PATH in the environment is left alone, and other
 * platforms are unchanged.
 */
export function birdaChildEnv(birdaPath: string, extra?: Record<string, string>): NodeJS.ProcessEnv {
  return { ...process.env, ...ortLibraryEnv(birdaPath), ...extra, NO_COLOR: '1' };
}

/**
 * ORT_DYLIB_PATH for the library next to the binary; only ever an existing file.
 * birda v1.8.1 rejects any other value (src/inference/runtime.rs:30-42 in that repository).
 */
function ortLibraryEnv(birdaPath: string): Record<string, string> | undefined {
  if (process.env.ORT_DYLIB_PATH) return undefined;
  let fileName: string;
  if (process.platform === 'darwin') fileName = 'libonnxruntime.dylib';
  else if (process.platform === 'linux') fileName = 'libonnxruntime.so';
  else return undefined;
  let binary = path.resolve(birdaPath);
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    binary = fs.realpathSync(binary);
  } catch {
    // Keep the path as given.
  }
  const library = path.join(path.dirname(binary), fileName);
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    return fs.statSync(library).isFile() ? { ORT_DYLIB_PATH: library } : undefined;
  } catch {
    return undefined;
  }
}

function getCudaEnv(): Record<string, string> | undefined {
  const cudaLibsDir = path.join(app.getPath('userData'), CUDA_LIBS_DIR_NAME);
  const versionFile = path.join(cudaLibsDir, CUDA_VERSION_FILE);
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    const version = fs.readFileSync(versionFile, 'utf-8').trim();
    if (version !== BIRDA_CLI_VERSION) return undefined;
    // Prepend CUDA libs to the platform-appropriate library search path
    if (process.platform === 'win32') {
      const existingPath = process.env.PATH ?? '';
      return { PATH: `${cudaLibsDir};${existingPath}` };
    }
    const existingLdPath = process.env.LD_LIBRARY_PATH ?? '';
    return { LD_LIBRARY_PATH: existingLdPath ? `${cudaLibsDir}:${existingLdPath}` : cudaLibsDir };
  } catch {
    return undefined;
  }
}

/**
 * Parses a semantic version string into major, minor, patch components.
 * Returns null if the version string is invalid.
 */
function parseVersion(versionString: string): { major: number; minor: number; patch: number } | null {
  const versionRegex = /^(\d+)\.(\d+)\.(\d+)/;
  const match = versionRegex.exec(versionString);
  if (!match) return null;
  return {
    major: parseInt(match[1], 10),
    minor: parseInt(match[2], 10),
    patch: parseInt(match[3], 10),
  };
}

/**
 * Compares two semantic versions.
 * Returns:
 *   negative if v1 < v2
 *   0 if v1 === v2
 *   positive if v1 > v2
 */
function compareVersions(
  v1: { major: number; minor: number; patch: number },
  v2: { major: number; minor: number; patch: number },
): number {
  if (v1.major !== v2.major) return v1.major - v2.major;
  if (v1.minor !== v2.minor) return v1.minor - v2.minor;
  return v1.patch - v2.patch;
}

/**
 * Returns the path to the bundled birda CLI binary.
 * In packaged mode, this is inside the app's resources directory.
 * In dev mode, this is in the project's resources/ directory (if fetch-cli was run).
 */
function getBundledBirdaPath(): string {
  const binaryName = process.platform === 'win32' ? 'birda.exe' : 'birda';
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'birda-cli', binaryName);
  }
  return path.join(app.getAppPath(), 'resources', 'birda-cli', binaryName);
}

export async function findBirda(): Promise<string> {
  // 1. User-configured path (highest priority)
  if (configuredBirdaPath) {
    const basename = path.basename(configuredBirdaPath).toLowerCase();
    if (basename !== 'birda' && basename !== 'birda.exe') {
      throw new Error(`Configured path does not point to a birda binary: ${configuredBirdaPath}`);
    }
    try {
      await fs.promises.access(configuredBirdaPath, fs.constants.X_OK);
      return configuredBirdaPath;
    } catch {
      throw new Error(`Configured birda path not found or not executable: ${configuredBirdaPath}`);
    }
  }

  // 2. Bundled binary (ships with packaged app)
  const bundledPath = getBundledBirdaPath();
  try {
    await fs.promises.access(bundledPath, fs.constants.X_OK);
    return bundledPath;
  } catch {
    // Not found, fall through to PATH lookup
  }

  // 3. System PATH fallback
  const binaryName = process.platform === 'win32' ? 'birda.exe' : 'birda';
  const whichCmd = process.platform === 'win32' ? 'where' : 'which';

  return new Promise((resolve, reject) => {
    execTracked(whichCmd, [binaryName], { timeout: WHICH_TIMEOUT_MS }, (err, stdout) => {
      if (err || !stdout.trim()) {
        reject(
          new Error(
            `birda CLI not found in PATH. Install birda or set the path in Settings.\n` +
              `Download: ${BIRDA_GITHUB_URL}`,
          ),
        );
        return;
      }
      resolve(stdout.trim().split('\n')[0]);
    });
  });
}

/**
 * Gets the birda CLI version by executing `birda -V`.
 * @param birdaPath - Path to the birda executable
 * @returns The version string (e.g., "1.6.0")
 * @throws Error if the version cannot be retrieved or parsed
 */
async function getBirdaVersion(birdaPath: string): Promise<string> {
  try {
    const output = await new Promise<string>((resolve, reject) => {
      // Not less than the others: this can be the first start of a new birda, which the system may check first.
      execTracked(birdaPath, ['-V'], { timeout: BIRDA_COMMAND_TIMEOUT_MS }, (err, stdout, stderr) => {
        if (err) reject(new Error(err.message, { cause: err }));
        else resolve((stdout || stderr).trim());
      });
    });

    // birda -V outputs: "birda 1.6.0", "Birda CLI v1.6.0" or similar
    // Case insensitive, allows optional 'v' prefix, flexible spacing
    const versionRegex = /birda.*?\s+v?(\d+\.\d+\.\d+)/i;
    const match = versionRegex.exec(output);

    if (!match) {
      throw new Error(`Could not parse birda version from output: ${output}`);
    }

    return match[1];
  } catch (err) {
    throw new Error(`Failed to get birda version: ${(err as Error).message}`, { cause: err });
  }
}

/**
 * Validates that the birda CLI version meets the minimum required version.
 * @param birdaPath - Path to the birda executable
 * @param minVersion - Minimum required version (e.g., "1.6.0")
 * @returns Object with version info and validation status
 */
export async function validateBirdaVersion(
  birdaPath: string,
  minVersion: string,
): Promise<{ version: string; meetsMinimum: boolean; minVersion: string }> {
  const version = await getBirdaVersion(birdaPath);
  const parsedVersion = parseVersion(version);
  const parsedMinVersion = parseVersion(minVersion);

  if (!parsedVersion || !parsedMinVersion) {
    throw new Error(`Invalid version format: ${version} or ${minVersion}`);
  }

  const meetsMinimum = compareVersions(parsedVersion, parsedMinVersion) >= 0;

  return {
    version,
    meetsMinimum,
    minVersion,
  };
}

export function runAnalysis(sourcePath: string, options: AnalysisOptions): AnalysisHandle {
  let child: ChildProcess | null = null;
  let dataCallback: ((envelope: BirdaEventEnvelope) => void) | null = null;
  let logCallback: ((level: LogLevel, message: string) => void) | null = null;
  let stderrCallback: ((line: string) => void) | null = null;
  const stderrLines: string[] = [];
  const cancelState = { requested: false };
  let supervised: SupervisedChild | null = null;

  // Only the last MAX_STDERR_LINES lines are kept: a failure is explained by
  // what birda printed last, and an unbounded list would grow with a noisy run.
  let droppedStderrLines = 0;
  function pushStderr(text: string) {
    stderrLines.push(shortenLine(text));
    if (stderrLines.length > MAX_STDERR_LINES) {
      stderrLines.shift();
      droppedStderrLines++;
    }
  }

  function emitLog(level: LogLevel, message: string) {
    logCallback?.(level, message);
  }

  const promise = new Promise<void>((resolve, reject) => {
    void (async () => {
      let birdaPath: string;
      try {
        birdaPath = await findBirda();
      } catch (e) {
        emitLog('error', `Failed to find birda: ${(e as Error).message}`);
        // A Stop while birda was being located still counts as a cancel.
        reject(cancelState.requested ? new AnalysisCancelledError() : e instanceof Error ? e : new Error(String(e)));
        return;
      }

      // Cancelled while birda was being located: never start it.
      if (cancelState.requested) {
        emitLog('info', 'Analysis cancelled before birda started');
        reject(new AnalysisCancelledError());
        return;
      }

      const args: string[] = [];

      // Conditional output mode
      if (options.outputDir) {
        args.push('--output-dir', options.outputDir);
        args.push('--output-mode', 'ndjson');
        args.push('--format', 'json'); // Write JSON files to disk (not CSV)
      } else {
        args.push('--stdout');
        // birda writes no files in stdout mode, so --force changes nothing here.
        // It is deliberately left out of directory mode: outputs are named by
        // file stem alone, so with --force a same-named file from another
        // folder would overwrite the earlier one; without it birda reports the
        // later file as skipped and the caller can tell.
        args.push('--force');
      }

      // Existing args
      args.push('--model', options.model, '-c', String(options.minConfidence));

      // Execution provider
      const epFlag = getExecutionProviderFlag(options.executionProvider);
      if (epFlag) {
        args.push(epFlag);
      }

      if (options.latitude !== undefined && options.longitude !== undefined) {
        args.push('--lat', String(options.latitude), '--lon', String(options.longitude));
      }
      if (options.month !== undefined) {
        args.push('--month', String(options.month));
      }
      if (options.day !== undefined) {
        args.push('--day', String(options.day));
      }
      if (options.dayOfYear !== undefined) {
        args.push('--day-of-year', String(options.dayOfYear));
      }
      if (options.quiet !== false) {
        args.push('-q');
      }
      args.push(sourcePath);

      emitLog('info', `Spawning: ${birdaPath} ${args.join(' ')}`);

      try {
        child = spawn(birdaPath, args, {
          stdio: ['ignore', 'pipe', 'pipe'],
          env: birdaChildEnv(birdaPath, getCudaEnv()),
        });
      } catch (err) {
        // spawn can throw synchronously as well as emit 'error'.
        emitLog('error', `Failed to start birda: ${(err as Error).message}`);
        reject(new Error(`Failed to start birda: ${(err as Error).message}`));
        return;
      }
      const proc = child;
      const tracked = superviseChild(proc, () => {
        emitLog('warn', `birda did not exit ${CANCEL_KILL_TIMEOUT_MS / 1000}s after SIGTERM, sending SIGKILL`);
      });
      supervised = tracked;

      child.on('error', (err) => {
        // A process that did start (it has a pid) still emits close, which
        // settles the promise; an error here is then a failed kill.
        if (proc.pid !== undefined) {
          emitLog('error', `birda process error: ${err.message}`);
          return;
        }
        tracked.release();
        emitLog('error', `Failed to start birda: ${err.message}`);
        reject(new Error(`Failed to start birda: ${err.message}`));
      });

      if (!child.stdout || !child.stderr) {
        reject(new Error('Failed to initialize child process stdio pipes'));
        child.kill('SIGTERM');
        tracked.release();
        return;
      }

      const rl = createInterface({ input: child.stdout });
      rl.on('line', (line) => {
        if (!line.trim()) return;
        try {
          const envelope = JSON.parse(line) as BirdaEventEnvelope;
          // Progress fires once per segment, so it is not logged; other events log only their name.
          if (envelope.event !== 'progress') emitLog('debug', `[event] ${envelope.event}`);
          dataCallback?.(envelope);
        } catch {
          const msg = `[non-json stdout]: ${line}`;
          pushStderr(msg);
          emitLog('warn', shortenLine(msg));
        }
      });

      const stderrReader = createInterface({ input: child.stderr });
      stderrReader.on('line', (line) => {
        const text = stripAnsi(line).trimEnd();
        if (!text) return;
        pushStderr(text);
        emitLog('warn', shortenLine(`[stderr] ${text}`));
        stderrCallback?.(text);
      });

      child.on('close', (code, signal) => {
        tracked.release();
        const how = code === null ? `was terminated by ${signal ?? 'a signal'}` : `exited with code ${code}`;
        emitLog('info', `Process ${how}`);
        const outcome = classifyExit(code, cancelState.requested);
        if (outcome === 'success') {
          resolve();
        } else if (outcome === 'cancelled') {
          reject(new AnalysisCancelledError());
        } else {
          const omitted = droppedStderrLines > 0 ? `(${droppedStderrLines} earlier lines omitted)\n` : '';
          reject(new Error(`birda ${how}\n${omitted}${stderrLines.join('\n')}`));
        }
      });
    })();
  });

  return {
    on(event: 'data' | 'log' | 'stderr', callback: (...args: never[]) => void) {
      if (event === 'data') {
        dataCallback = callback as (envelope: BirdaEventEnvelope) => void;
      } else if (event === 'stderr') {
        stderrCallback = callback as (line: string) => void;
      } else {
        logCallback = callback as (level: LogLevel, message: string) => void;
      }
    },
    // The child stays registered until it closes, so killAll at quit still reaches it.
    cancel: () => {
      cancelState.requested = true;
      supervised?.stop();
    },
    promise,
  };
}
