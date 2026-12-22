import { spawn } from 'child_process';
import { createHash } from 'crypto';
import { describeBirdaFailure } from '$shared/birda-error';
import { agreementKeys } from '$shared/model-terms';
import { execBirda } from './exec';
import { birdaChildEnv, findBirda, superviseChild } from './runner';
import { classifyExit } from './process-exit';
import { parseProgressLine } from './progress';
import { fetchRemoteFile } from './remote-file';
import type {
  InstalledModel,
  AvailableModel,
  ModelRemovedResult,
  ModelInstalledResult,
  ModelManifest,
  ModelInstallProgress,
  ModelInstallRequest,
} from '$shared/types';

interface BirdaJsonEnvelope {
  spec_version: string;
  timestamp: string;
  event: string;
  payload: Record<string, unknown>;
}

/** Removing with --purge and fetching a manifest can touch the disk or the network, so they get longer than the default. */
const SLOW_COMMAND_TIMEOUT_MS = 120_000;

async function runBirdaJson(
  args: string[],
  options: { timeoutMs?: number; signal?: AbortSignal | undefined } = {},
): Promise<BirdaJsonEnvelope> {
  const stdout = await execBirda(args, { errorPrefix: 'birda command failed: ', ...options });
  try {
    return JSON.parse(stdout) as BirdaJsonEnvelope;
  } catch {
    throw new Error(`Failed to parse birda output as JSON: ${stdout.slice(0, 200)}`);
  }
}

export async function listModels(): Promise<InstalledModel[]> {
  const envelope = await runBirdaJson(['--output-mode', 'json', 'models', 'list']);
  const payload = envelope.payload as { models?: InstalledModel[] };
  return payload.models ?? [];
}

export async function listAvailable(): Promise<AvailableModel[]> {
  const envelope = await runBirdaJson(['--output-mode', 'json', 'models', 'list-available']);
  const payload = envelope.payload as { models?: AvailableModel[] };
  return payload.models ?? [];
}

// Set by cancelInstall for the install holding the slot, and read after each
// await in installModel and in the close handler. It is read through
// cancelRequested(): TypeScript narrows a checked property across an await
// just as it does a let.
const cancelState = { requested: false };

// The install holding the single install slot, from the start of installModel
// until it settles; the slot is taken before the first await, so a concurrent
// call during findBirda() is refused.
let currentRequest: ModelInstallRequest | null = null;
// Ends the birda it is waiting for: the one reading the manifest, then the one installing.
let stopBirda: (() => void) | null = null;

/**
 * Stops the install holding the slot, if any, also before birda has started to
 * install. The installing process gets SIGTERM, then SIGKILL if it does not
 * exit. The install keeps its slot until it settles. Returns true if an install
 * holds the slot.
 */
export function cancelInstall(): boolean {
  if (!currentRequest) return false;
  cancelState.requested = true;
  stopBirda?.();
  return true;
}

// Read through a function so TS does not narrow the post-await check to a literal.
const cancelRequested = (): boolean => cancelState.requested;

/** Rejects an install requested while another one holds the single install slot. */
export class ModelInstallBusyError extends Error {
  constructor() {
    super('Another model install is already running');
    this.name = 'ModelInstallBusyError';
  }
}

/** Rejects an install that ended because it was cancelled. */
export class ModelInstallCancelledError extends Error {
  constructor() {
    super('Model install cancelled');
    this.name = 'ModelInstallCancelledError';
  }
}

/** Rejects an install birda refused or could not finish, with birda's own message. */
export class ModelInstallFailedError extends Error {
  /** birda's error code, such as agreement_required, when it reported one. */
  readonly code: string | undefined;

  constructor(message: string, code?: string) {
    super(message);
    this.name = 'ModelInstallFailedError';
    this.code = code;
  }
}

/** Why birda ended an install: the error event it printed on stdout, or else what its last stderr lines say. */
export function installFailure(
  stdout: string,
  stderrLines: string[],
  exitCode: number | null,
): ModelInstallFailedError {
  for (const line of stdout.split('\n')) {
    try {
      const { event, payload } = JSON.parse(line) as BirdaJsonEnvelope;
      if (event === 'error' && typeof payload.message === 'string') {
        return new ModelInstallFailedError(
          payload.message,
          typeof payload.code === 'string' ? payload.code : undefined,
        );
      }
    } catch {
      // Not an event
    }
  }
  // The first line is what describeBirdaFailure falls back to.
  const output = [`birda exited with code ${exitCode ?? 'unknown'}`, ...stderrLines].join('\n');
  return new ModelInstallFailedError(describeBirdaFailure(output).headline);
}

/**
 * Whether the user agreed to every document birda requires for a model. birda's
 * --yes agrees to whatever its registry holds when it runs, so the manifest is
 * read again here instead of trusting that nothing changed since the user read
 * the documents.
 */
async function agreedToAll(id: string, agreed: string[], signal: AbortSignal): Promise<boolean> {
  const required = agreementKeys((await getManifest(id, signal)).documents);
  return required.length > 0 && required.every((key) => agreed.includes(key));
}

/** The install in flight, for a window that did not start it. */
export function getInstallStatus(): ModelInstallRequest | null {
  return currentRequest;
}

/** Installs a model. agreedDocuments holds the keys (see agreementKeys) of the documents the user agreed to. */
export async function installModel(
  opts: ModelInstallRequest,
  agreedDocuments: string[] = [],
  onProgress?: (progress: ModelInstallProgress) => void,
): Promise<ModelInstalledResult> {
  // The slot and cancel state are released in the finally when this operation
  // settles, so cancellation before close stays cancellation.
  if (currentRequest) {
    throw new ModelInstallBusyError();
  }
  currentRequest = { id: opts.id, region: opts.region, variant: opts.variant };
  cancelState.requested = false;
  try {
    let birdaPath: string;
    let assumeYes = false;
    try {
      birdaPath = await findBirda();
      if (agreedDocuments.length > 0 && !cancelRequested()) {
        const read = new AbortController();
        stopBirda = () => {
          read.abort();
        };
        assumeYes = await agreedToAll(opts.id, agreedDocuments, read.signal);
      }
    } catch (err) {
      // After a Stop this is a cancel, whatever failed.
      if (cancelRequested()) throw new ModelInstallCancelledError();
      throw err;
    }
    // A Stop that arrived before the spawn must still prevent it.
    if (cancelRequested()) throw new ModelInstallCancelledError();
    const args = ['--output-mode', 'json', ...(assumeYes ? ['--yes'] : []), 'models', 'install', opts.id];
    if (opts.region) args.push('--region', opts.region);
    if (opts.variant) args.push('--variant', opts.variant);
    return await new Promise<ModelInstalledResult>((resolve, reject) => {
      // In JSON mode birda asks nothing: it takes the license as accepted, which
      // the GUI's own dialog asked for, and refuses a model with a document that
      // requires agreement unless --yes is passed.
      const proc = spawn(birdaPath, args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: birdaChildEnv(birdaPath),
      });
      const tracked = superviseChild(proc);
      stopBirda = tracked.stop;

      let stdout = '';
      let stderrRemainder = '';
      // The last lines, where birda says why it failed.
      const stderrTail: string[] = [];

      // stdout = final JSON envelope (not progress)
      proc.stdout.on('data', (data: Buffer) => {
        stdout += data.toString();
      });

      // stderr = indicatif progress bars ("<bar> 42% (58.0 MB/138.0 MB)")
      const handleLine = (line: string) => {
        stderrTail.push(line);
        if (stderrTail.length > 20) stderrTail.shift();
        onProgress?.(parseProgressLine(line));
      };

      proc.stderr.on('data', (data: Buffer) => {
        const combined = stderrRemainder + data.toString();
        const parts = combined.split('\n');
        stderrRemainder = parts.pop() ?? '';
        for (const line of parts) {
          const trimmed = line.trim();
          if (trimmed) handleLine(trimmed);
        }
      });

      proc.stdin.end();

      proc.on('close', (code) => {
        tracked.release();
        if (stderrRemainder.trim()) {
          handleLine(stderrRemainder.trim());
        }
        const outcome = classifyExit(code, cancelRequested());
        // A non-zero exit right after a cancel is the kill, not a real failure;
        // report it as a cancellation so the renderer labels it correctly.
        if (outcome === 'cancelled') {
          reject(new ModelInstallCancelledError());
          return;
        }
        if (outcome === 'failed') {
          reject(installFailure(stdout, stderrTail, code));
          return;
        }
        try {
          const envelope = JSON.parse(stdout) as BirdaJsonEnvelope;
          const payload = envelope.payload as unknown as ModelInstalledResult;
          resolve(payload);
        } catch {
          reject(new Error(`Failed to parse install result: ${stdout.slice(0, 200)}`));
        }
      });

      proc.on('error', (err) => {
        // A process that did start still emits close, which settles the install.
        if (proc.pid !== undefined) {
          console.warn(`Model install process error: ${err.message}`);
          return;
        }
        tracked.release();
        reject(new Error(`Model install failed: ${err.message}`));
      });
    });
  } finally {
    stopBirda = null;
    currentRequest = null;
    cancelState.requested = false;
  }
}

export async function removeModel(name: string): Promise<ModelRemovedResult> {
  const envelope = await runBirdaJson(['--output-mode', 'json', 'models', 'remove', name, '--purge'], {
    timeoutMs: SLOW_COMMAND_TIMEOUT_MS,
  });
  return envelope.payload as unknown as ModelRemovedResult;
}

export async function modelInfo(name: string): Promise<unknown> {
  const envelope = await runBirdaJson(['--output-mode', 'json', 'models', 'info', name]);
  return envelope.payload;
}

export async function getManifest(id: string, signal?: AbortSignal): Promise<ModelManifest> {
  const envelope = await runBirdaJson(['--output-mode', 'json', 'models', 'manifest', id], {
    timeoutMs: SLOW_COMMAND_TIMEOUT_MS,
    signal,
  });
  const payload = envelope.payload as { manifest?: ModelManifest } | null | undefined;
  const manifest = payload?.manifest;
  // Guard against an older/other birda whose payload lacks a usable manifest, so
  // the caller gets a clear error to fall back on rather than a later TypeError.
  if (!manifest || typeof manifest.id !== 'string' || !Array.isArray(manifest.variants)) {
    throw new Error(`birda returned no usable manifest for ${id}`);
  }
  return manifest;
}

/** Every region of a model that covers a point, best first, by birda's own rule. None means the global model. */
export async function lookUpRegions(id: string, lat: number, lon: number): Promise<string[]> {
  const args = ['--output-mode', 'json', 'models', 'regions', id, '--lat', String(lat), '--lon', String(lon)];
  const { matches } = (await runBirdaJson(args)).payload as { matches?: { region: string }[] };
  if (!Array.isArray(matches)) throw new Error(`birda returned no region lookup for ${id}`);
  return matches.map((match) => match.region);
}

const DOCUMENT_MAX_BYTES = 256 * 1024;
const DOCUMENT_TIMEOUT_MS = 20_000;

/** The text of one of a model's documents, checked against the checksum in its manifest. */
export async function getDocument(id: string, sha256: string): Promise<string> {
  const doc = (await getManifest(id)).documents?.find((d) => d.sha256 === sha256);
  if (!doc) throw new Error(`${id} has no such document`);
  const content = await fetchRemoteFile(doc.url, { maxBytes: DOCUMENT_MAX_BYTES, timeoutMs: DOCUMENT_TIMEOUT_MS });
  if (createHash('sha256').update(content).digest('hex') !== sha256.toLowerCase()) {
    throw new Error(`${doc.url} does not match the checksum birda published for it`);
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(content);
}
