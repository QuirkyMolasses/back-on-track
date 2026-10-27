import { afterEach, describe, it, expect, vi } from 'vitest';
import type { NewDocumentEvent } from '../packages/domain/src/index';
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});
async function setup(allowed = true) {
  let saved: Record<string, unknown> = {};
  const click: { callback?: (id: string) => void } = {};
  const create = vi.fn().mockResolvedValue('id'),
    open = vi.fn();
  const listen = { addListener: vi.fn() };
  vi.stubGlobal('chrome', {
    permissions: { contains: vi.fn().mockResolvedValue(allowed) },
    storage: {
      local: {
        get: vi.fn().mockImplementation(async () => structuredClone(saved)),
        set: vi.fn().mockImplementation(async (v: Record<string, unknown>) => {
          saved = { ...saved, ...structuredClone(v) };
        }),
      },
    },
    notifications: {
      create,
      onClicked: {
        addListener: (fn: (id: string) => void) => {
          click.callback = fn;
        },
      },
    },
    tabs: { create: open },
    alarms: { onAlarm: listen },
    runtime: { onInstalled: listen, onStartup: listen },
  });
  const module = await import('../apps/extension/src/sync');
  return { ...module, create, open, click };
}
const event = (): NewDocumentEvent & { previews: boolean } => ({
  id: crypto.randomUUID(),
  key: 'course/file',
  courseId: crypto.randomUUID(),
  courseSourceId: 'kit:crs:100',
  documentSourceId: 'kit:file:1',
  title: 'Private document title',
  category: 'Übungsblätter',
  url: 'https://ilias.studium.kit.edu/goto.php/file/1',
  createdAt: new Date().toISOString(),
  previews: false,
});
describe('desktop notification delivery', () => {
  it('requires explicit permission and does not emit historical backlog after permission was skipped', async () => {
    const s = await setup(false);
    await s.desktopNotifications([event()]);
    expect(s.create).not.toHaveBeenCalled();
  });
  it('deduplicates stable event IDs and omits private titles without opt-in', async () => {
    const s = await setup();
    const e = event();
    await s.desktopNotifications([e]);
    await s.desktopNotifications([e]);
    expect(s.create).toHaveBeenCalledTimes(1);
    expect(s.create.mock.calls[0]![1].message).not.toContain(
      'Private document',
    );
    s.click.callback!(`bot:${e.id}`);
    await vi.waitFor(() => expect(s.open).toHaveBeenCalledWith({ url: e.url }));
  });
});
