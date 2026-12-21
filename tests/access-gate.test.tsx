// @vitest-environment jsdom
// The access gate with a configured backend: without an approved account the
// app is a read-only tour, and an unanswered access check never opens it.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import type { User } from '@supabase/supabase-js';

const transport = vi.hoisted(() => ({ apiTransport: vi.fn() }));
vi.mock('../apps/web/src/persistence', () => ({
  cloud: {
    auth: { signOut: vi.fn(), signInWithOtp: vi.fn(async () => ({})) },
  },
}));
vi.mock('../apps/web/src/api-transport', () => ({
  ACCESS_CHANGED_EVENT: 'bot:access-changed',
  apiTransport: transport.apiTransport,
}));
const { AccessGate, TourBanner, TourScope, forgetApprovals } =
  await import('../apps/web/src/AccessGate');
const { translator } = await import('../apps/web/src/i18n');
const t = translator('en');

const saved = vi.fn();
beforeEach(() => {
  localStorage.clear();
  saved.mockClear();
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
  };
});
afterEach(cleanup);

const user = { id: 'account-1', email: 'new@example.com' } as User;
function app(account: User | null) {
  return render(
    <AccessGate user={account}>
      {(approved) => (
        <>
          <TourBanner t={t} />
          <p>{approved ? `Signed in as ${approved.id}` : 'Signed out'}</p>
          <TourScope>
            <button onClick={saved}>Save</button>
            <div role="button" tabIndex={0} onClick={saved}>
              Custom control
            </div>
            <a href="#exams">Exams</a>
          </TourScope>
        </>
      )}
    </AccessGate>,
  );
}

it('shows signed-out visitors a read-only tour with a way to sign in', async () => {
  app(null);
  expect(screen.getByText("You're looking around")).toBeVisible();
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  fireEvent.click(screen.getByText('Custom control'));
  expect(saved).not.toHaveBeenCalled();
  expect(screen.getByRole('link', { name: 'Exams' })).toBeVisible();

  fireEvent.click(screen.getByRole('button', { name: /Sign in or create/ }));
  expect(screen.getByRole('dialog')).toHaveTextContent('no login password');
});

it('keeps an account in the tour until the administrator approves it', async () => {
  transport.apiTransport.mockResolvedValueOnce({
    status: 'pending',
    admin: false,
    approvalsEnabled: true,
  });
  app(user);
  expect(await screen.findByText('Waiting for approval')).toBeVisible();
  expect(screen.getByText('Signed out')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
});

it('opens the app for an approved account', async () => {
  transport.apiTransport.mockResolvedValueOnce({
    status: 'approved',
    admin: false,
    approvalsEnabled: true,
  });
  app(user);
  expect(await screen.findByText('Signed in as account-1')).toBeVisible();
  expect(screen.queryByText("You're looking around")).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(saved).toHaveBeenCalled();
});

it('opens offline only for an account this browser has seen approved', async () => {
  transport.apiTransport.mockRejectedValueOnce(new Error('offline'));
  app(user);
  expect(await screen.findByText("Access couldn't be checked")).toBeVisible();
  cleanup();

  transport.apiTransport.mockResolvedValueOnce({
    status: 'approved',
    admin: false,
    approvalsEnabled: true,
  });
  app(user);
  await screen.findByText('Signed in as account-1');
  cleanup();

  transport.apiTransport.mockRejectedValueOnce(new Error('offline'));
  app(user);
  expect(await screen.findByText('Signed in as account-1')).toBeVisible();
  cleanup();

  // Signing out forgets it again.
  forgetApprovals();
  transport.apiTransport.mockRejectedValueOnce(new Error('offline'));
  app(user);
  expect(await screen.findByText("Access couldn't be checked")).toBeVisible();
});
