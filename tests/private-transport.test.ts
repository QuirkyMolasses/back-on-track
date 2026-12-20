import { beforeEach, expect, it, vi } from 'vitest';
const fixture = vi.hoisted(() => ({
  account: '00000000-0000-4000-8000-000000000001',
  request: vi.fn(),
}));
vi.mock('../apps/web/src/persistence', () => ({
  cloud: {
    auth: {
      getSession: async () => ({
        data: {
          session: {
            user: { id: fixture.account },
            access_token: 'synthetic-token',
          },
        },
        error: null,
      }),
    },
  },
}));
vi.mock('../apps/web/src/api-transport', () => ({
  apiTransport: fixture.request,
  ApiResponseError: class extends Error {},
}));
beforeEach(() => {
  vi.resetModules();
  fixture.request.mockReset();
});
it('blocks readable edits if another device activated encryption and keeps subsequent requests locked', async () => {
  fixture.request.mockResolvedValue({
    accountId: fixture.account,
    active: true,
  });
  const { apiRequest } = await import('../apps/web/src/push');
  await expect(
    apiRequest('/api/habits', 'POST', { private: 'habit' }),
  ).rejects.toThrow('encrypted on another device');
  expect(fixture.request.mock.calls).toEqual([
    ['/api/private-mode', 'GET', undefined, fixture.account],
  ]);
  await expect(apiRequest('/api/workspace', 'GET')).rejects.toThrow('Unlock');
  expect(fixture.request).toHaveBeenCalledTimes(1);
});
it('allows an explicitly unencrypted legacy account and fails closed for unknown mode responses', async () => {
  const { apiRequest } = await import('../apps/web/src/push');
  fixture.request
    .mockResolvedValueOnce({ accountId: fixture.account, active: false })
    .mockResolvedValueOnce({ ok: true });
  expect(
    await apiRequest('/api/habits', 'POST', { private: 'legacy habit' }),
  ).toEqual({ ok: true });
  expect(fixture.request.mock.calls[1]).toEqual([
    '/api/habits',
    'POST',
    { private: 'legacy habit' },
    fixture.account,
  ]);
  fixture.request.mockReset().mockResolvedValue({});
  await expect(
    apiRequest('/api/habits', 'POST', { private: 'must not upload' }),
  ).rejects.toThrow();
  expect(fixture.request).toHaveBeenCalledTimes(1);
});
