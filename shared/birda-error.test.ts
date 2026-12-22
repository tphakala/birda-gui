import { describe, expect, it } from 'vitest';
import {
  describeBirdaFailure,
  failureText,
  isUnknownCommand,
  rangeFilterDisabledReason,
  speciesFetchProblem,
  stripAnsi,
} from './birda-error';

const ESC = String.fromCharCode(27);

describe('stripAnsi', () => {
  it('removes colour codes', () => {
    expect(stripAnsi(`${ESC}[31mred${ESC}[0m plain`)).toBe('red plain');
  });
});

describe('describeBirdaFailure', () => {
  it('skips an error line with nothing after the marker', () => {
    expect(describeBirdaFailure('error: model not found\nerror:   \nexiting').headline).toBe('model not found');
  });

  it('takes the last error: line from ANSI stderr and strips the IPC prefix', () => {
    const msg =
      "Error invoking remote method 'birda:analyze': Error: Analysis failed: birda exited with code 1\n" +
      `${ESC}[2m2026-05-15T05:30:00Z${ESC}[0m ${ESC}[32m INFO${ESC}[0m birda: starting\n` +
      `${ESC}[31merror:${ESC}[0m first problem\n` +
      `error: model file missing`;
    const r = describeBirdaFailure(msg);
    expect(r.headline).toBe('model file missing');
    expect(r.details).not.toContain(ESC);
    expect(r.details).not.toContain('Error invoking remote method');
    expect(r.details).toContain('first problem');
  });

  it('adds the innermost cause of the last error', () => {
    const message = [
      'error: first problem',
      '  caused by: something else',
      "error: failed to download from 'https://x/model.onnx'",
      '  caused by: client error (Connect)',
      '  caused by: Connection refused (os error 61)',
    ].join('\n');
    expect(describeBirdaFailure(message).headline).toBe(
      "failed to download from 'https://x/model.onnx': Connection refused (os error 61)",
    );
  });

  it('falls back to the last tracing ERROR line', () => {
    const r = describeBirdaFailure('Analysis failed\n2026-05-15T05:30:00Z  ERROR birda::run: could not open device');
    expect(r.headline).toBe('could not open device');
  });

  it('takes a later tracing ERROR over an earlier error: line', () => {
    const r = describeBirdaFailure(
      'error: first problem\n2026-05-15T05:30:00Z  ERROR birda::run: could not open device',
    );
    expect(r.headline).toBe('could not open device');
  });

  it('falls back to the first line and has no details for one line', () => {
    expect(describeBirdaFailure('Analysis failed: birda exited with code 1')).toEqual({
      headline: 'Analysis failed: birda exited with code 1',
      details: null,
    });
  });
});

describe('failureText', () => {
  it('reads an error that crossed IPC, and anything else that was thrown', () => {
    const error = new Error(
      "Error invoking remote method 'birda:models-manifest': Error: birda command failed: error: registry is damaged\n",
    );
    expect(failureText(error)).toBe('registry is damaged');
    expect(failureText('no network')).toBe('no network');
  });
});

describe('isUnknownCommand', () => {
  it('knows what birda 1.8.1 answers to a command it does not have', () => {
    const answer = "error: unrecognized subcommand 'manifest'\n\nUsage: birda models [OPTIONS] <COMMAND>\n";
    expect(isUnknownCommand(failureText(new Error(`birda command failed: ${answer}`)))).toBe(true);
    expect(isUnknownCommand('registry entry is damaged')).toBe(false);
  });
});

describe('rangeFilterDisabledReason', () => {
  it('matches both birda 1.8.1 messages', () => {
    expect(
      rangeFilterDisabledReason("2026 WARN birda: Range filtering disabled for model 'x': no meta model configured"),
    ).toBe('no meta model configured');
    expect(rangeFilterDisabledReason('WARN Range filtering disabled: no labels found for meta model')).toBe(
      'no labels found for meta model',
    );
    expect(rangeFilterDisabledReason('INFO something else')).toBeNull();
  });
});

describe('speciesFetchProblem', () => {
  it('classifies known failures', () => {
    expect(speciesFetchProblem('configuration validation failed: no model specified')).toBe('no_model');
    expect(speciesFetchProblem('range filtering requires meta model')).toBe('no_range_model');
    expect(speciesFetchProblem("model 'a' has no meta model")).toBe('no_range_model');
    expect(speciesFetchProblem('no installed model has a range filter')).toBe('no_range_model');
    expect(speciesFetchProblem('No model is installed')).toBe('no_installed_model');
    expect(speciesFetchProblem('network down')).toBeNull();
  });
});

describe('rangeFilterDisabledReason cross-model', () => {
  it('matches the cross-model zero-species warning', () => {
    const line = `${ESC}[2m2026-05-15T05:30:00Z${ESC}[0m ${ESC}[33m WARN${ESC}[0m birda::inference::classifier: Cross-model range filter produced zero matching species, disabling`;
    expect(rangeFilterDisabledReason(line)).toBe('cross-model range filter produced zero matching species');
  });
});
