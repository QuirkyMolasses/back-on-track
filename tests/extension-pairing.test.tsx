// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

const apiRequest = vi.fn();
vi.mock('../apps/web/src/push', () => ({ apiRequest }));
const { ExtensionPairing } = await import('../apps/web/src/ExtensionPairing');
const { translator } = await import('../apps/web/src/i18n');
const t = translator('en');
const id = 'abcdefghijklmnopabcdefghijklmnop';
const token = 'bot_sync_' + 'B'.repeat(43);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  apiRequest.mockReset();
  history.replaceState(null, '', '/');
  localStorage.clear();
});

it('stays hidden unless the extension opened the page', () => {
  const { container } = render(<ExtensionPairing t={t} signedIn />);
  expect(container).toBeEmptyDOMElement();
});

it('connects the extension with one click and forgets the request', async () => {
  history.replaceState(null, '', `/?pair-extension=${id}#settings`);
  apiRequest.mockResolvedValue({ token });
  const sendMessage = vi.fn(
    async (_id: string, message: { nonce: string; token: string }) => ({
      version: 1,
      nonce: message.nonce,
      ok: true,
    }),
  );
  vi.stubGlobal('chrome', { runtime: { sendMessage } });
  render(<ExtensionPairing t={t} signedIn />);
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
  expect(await screen.findByText(/^Connected\./)).toBeVisible();
  expect(apiRequest).toHaveBeenCalledWith(
    '/api/integration/connections',
    'POST',
    { extensionId: id, label: 'Browser extension' },
  );
  expect(sendMessage.mock.calls[0]![0]).toBe(id);
  expect(sendMessage.mock.calls[0]![1]).toMatchObject({
    kind: 'back-on-track/pair',
    token,
  });
  expect(location.search).toBe('');
  expect(location.hash).toBe('#settings');
  expect(localStorage.getItem('bot:extension-id')).toBe(id);
});

it('explains a missing website permission', async () => {
  history.replaceState(null, '', `/?pair-extension=${id}#settings`);
  apiRequest.mockResolvedValue({ token });
  vi.stubGlobal('chrome', {
    runtime: {
      sendMessage: vi.fn(async (_id: string, message: { nonce: string }) => ({
        version: 1,
        nonce: message.nonce,
        ok: false,
        error: 'permission',
      })),
    },
  });
  render(<ExtensionPairing t={t} signedIn />);
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'may not reach this website yet',
  );
  expect(location.search).toBe(`?pair-extension=${id}`);
});

it('asks to sign in first', () => {
  history.replaceState(null, '', `/?pair-extension=${id}#settings`);
  render(<ExtensionPairing t={t} signedIn={false} />);
  expect(screen.getByText(/Sign in first/)).toBeVisible();
  expect(screen.queryByRole('button')).toBeNull();
});
