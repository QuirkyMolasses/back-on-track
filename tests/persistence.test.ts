// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyWorkspace } from '../packages/domain/src/index';
import { loadLocal, saveLocal } from '../apps/web/src/persistence';
import { fixtureCourse } from './helpers';

const key = 'back-on-track:v1:local';
beforeEach(() => localStorage.clear());

describe('local workspace persistence', () => {
  it('starts with an empty workspace without inventing courses or progress', () => {
    expect(loadLocal(key)).toEqual({
      workspace: emptyWorkspace(),
      error: null,
    });
  });
  it('preserves manual totals, progress, weights and ECTS across a reload', () => {
    const workspace = {
      ...emptyWorkspace(),
      courses: [
        fixtureCourse({
          ects: 7.5,
          materialPlan: { lectures: { total: 12, completed: 7 } },
        }),
      ],
    };
    workspace.courses[0]!.items[0]!.weightOverride = 3;
    saveLocal(key, workspace);
    expect(loadLocal(key)).toEqual({ workspace, error: null });
  });
  it('retains an invalid original and reports recovery instructions', () => {
    const original = '{"version":9000,"courses":[]}';
    localStorage.setItem(key, original);
    expect(loadLocal(key).error).toContain('Original bleibt');
    expect(localStorage.getItem(key)).toBe(original);
    expect(() =>
      saveLocal(key, { ...emptyWorkspace(), version: 9000 } as never),
    ).toThrow();
    expect(localStorage.getItem(key)).toBe(original);
  });
  it('reports storage failure without overwriting the saved workspace', () => {
    saveLocal(key, emptyWorkspace());
    const storage = vi
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementationOnce(() => {
        throw new DOMException('Storage full', 'QuotaExceededError');
      });
    expect(() =>
      saveLocal(key, { ...emptyWorkspace(), courses: [fixtureCourse()] }),
    ).toThrow('Storage full');
    expect(loadLocal(key).workspace).toEqual(emptyWorkspace());
    storage.mockRestore();
  });
});
