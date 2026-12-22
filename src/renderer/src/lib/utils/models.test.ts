import { describe, expect, it } from 'vitest';
import { followSelectedModel } from './models';
import type { InstalledModel } from '$shared/types';

/** Models by id, sorted as birda lists them; the one marked with * is birda's default. */
const list = (...ids: string[]): InstalledModel[] =>
  ids.map((id) => ({ id: id.replace('*', ''), model_type: 'birdnet-v24', is_default: id.endsWith('*') }));

/** Follows a list after another; a pick is what the user selects before the next list comes. */
function follow(start: string) {
  const next = followSelectedModel();
  let selected = start;
  return {
    pick: (id: string) => (selected = id),
    lists: (models: InstalledModel[] | null, running = false) => (selected = next(models, selected, running)),
  };
}

describe('followSelectedModel', () => {
  it("starts with birda's default, else with the first model, whatever was selected before the first list", () => {
    expect(follow('a').lists(list('a', 'b*'))).toBe('b');
    expect(follow('b').lists(list('a', 'b'))).toBe('a');
    expect(follow('a').lists([])).toBe('');
  });

  it("keeps the user's pick when the models are listed again", () => {
    const { lists, pick } = follow('');
    lists(list('a', 'b*', 'c'));
    pick('c');
    expect(lists(list('a', 'b*', 'c'))).toBe('c');
    // Without a default, a model that now comes first is no change of default.
    const other = follow('');
    other.lists(list('b', 'c'));
    other.pick('c');
    expect(other.lists(list('a', 'b', 'c'))).toBe('c');
  });

  it('selects the first model once one is installed', () => {
    const { lists } = follow('');
    lists([]);
    expect(lists(list('a'))).toBe('a');
  });

  it("selects birda's default when that changes, or when the selected model is gone", () => {
    const { lists, pick } = follow('');
    lists(list('a*', 'b', 'c'));
    pick('c');
    expect(lists(list('a', 'b*', 'c'))).toBe('b');
    pick('c');
    expect(lists(list('a', 'b*'))).toBe('b');
    expect(lists(list('a'))).toBe('a');
    expect(lists([])).toBe('');
  });

  it('keeps the model of a running analysis, and applies what changed meanwhile when it ends', () => {
    const { lists, pick } = follow('');
    lists(list('a*', 'b', 'c'));
    pick('c');
    expect(lists(list('a', 'b*', 'c'), true)).toBe('c');
    // c is still there, so only the new default can move the selection.
    expect(lists(list('a', 'b*', 'c'))).toBe('b');

    pick('c');
    expect(lists(list('a', 'b*'), true)).toBe('c');
    expect(lists(list('a', 'b*'))).toBe('b');
  });

  it('keeps the pick when the default has changed and changed back during an analysis', () => {
    const { lists, pick } = follow('');
    lists(list('a*', 'b', 'c'));
    pick('c');
    lists(list('a', 'b*', 'c'), true);
    lists(list('a*', 'b', 'c'), true);
    expect(lists(list('a*', 'b', 'c'))).toBe('c');
  });

  it('keeps the model of an analysis that was already running at the first list', () => {
    const { lists } = follow('c');
    expect(lists(list('a*', 'c'), true)).toBe('c');
    expect(lists(list('a*', 'c'))).toBe('c');
  });

  it('keeps the model of an analysis that ended before the first list', () => {
    const { lists } = follow('c');
    expect(lists(null, true)).toBe('c');
    expect(lists(list('a*', 'c'))).toBe('c');
    // Later lists count as usual.
    expect(lists(list('a', 'b*', 'c'))).toBe('b');
  });
});
