import type { User } from '@supabase/supabase-js';
import { useState } from 'react';
import { Cloud, LogOut } from 'lucide-react';
import type { Workspace } from '../../../packages/domain/src/index';
import { cloud } from './persistence';
import { IntegrationPanel } from './IntegrationPanel';
import { CanvaSettings } from './CanvaSettings';
import { MailboxSettings } from './MailboxSettings';
import { AiServiceSettings } from './AiServiceSettings';
import { ExtensionPairing } from './ExtensionPairing';
import { SavedData } from './SavedData';
import { DailyReminderSettings } from './DailyReminderSettings';
import { followSystem, useTheme } from './theme';
import { DataSecurity } from './DataSecurity';
import { PrivacyTable } from './PrivacyTable';
import { RecoveryPanel } from './RecoveryPanel';
import { PrivateVaultSettings } from './PrivateVault';
import {
  AccountApprovals,
  SignInForm,
  useAccountAccess,
  useTour,
} from './AccessGate';
import { Field, type T, type Update, type Confirm } from './ui';

export function SettingsPage({
  workspace,
  update,
  user,
  status,
  run,
  onRefresh,
  t,
  confirm,
}: {
  workspace: Workspace;
  update: Update;
  user: User | null;
  status: string;
  run: (action: () => Promise<void>) => Promise<void>;
  onRefresh: () => void;
  t: T;
  confirm: Confirm;
}) {
  const { admin } = useAccountAccess();
  const tour = useTour();
  const theme = useTheme(workspace.preferences.theme);
  const [notifications, setNotifications] = useState(false);
  return (
    <>
      <div className="page-heading">
        <div>
          <div className="eyebrow">BACK ON TRACK</div>
          <h1>{t('settings')}</h1>
          <p>{t('tagline')}</p>
        </div>
      </div>
      <ExtensionPairing t={t} signedIn={!!user} />
      <section className="panel">
        <h2>{t('theme')}</h2>
        <div className="form-grid">
          <Field label={t('theme')}>
            <select
              value={theme}
              onChange={(e) => {
                const next = e.target
                  .value as Workspace['preferences']['theme'];
                followSystem(next === 'system');
                update({
                  ...workspace,
                  preferences: { ...workspace.preferences, theme: next },
                });
              }}
            >
              {(['dark', 'light', 'system'] as const).map((v) => (
                <option key={v} value={v}>
                  {t(v)}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('language')}>
            <select
              value={workspace.preferences.locale}
              onChange={(e) =>
                update({
                  ...workspace,
                  preferences: {
                    ...workspace.preferences,
                    locale: e.target.value as 'de' | 'en',
                  },
                })
              }
            >
              <option value="de">Deutsch</option>
              <option value="en">English</option>
            </select>
          </Field>
        </div>
      </section>
      <section className="panel">
        <h2>
          <Cloud size={20} />
          {t('cloud')}
        </h2>
        <p>{t('cloudText')}</p>
        {!cloud ? (
          <div className="alert">{t('unconfigured')}</div>
        ) : user ? (
          <>
            <p className="signed-in">{user.email}</p>
            <p role="status">
              {status}. Änderungen und neue ILIAS-Materialien werden automatisch
              übernommen.
            </p>
            <button
              className="text-button"
              onClick={() =>
                void run(async () => {
                  const { error } = await cloud!.auth.signOut();
                  if (error) throw error;
                })
              }
            >
              <LogOut size={16} />
              {t('signOut')}
            </button>
          </>
        ) : tour ? (
          <p className="subtle">{t('tourSettingsHint')}</p>
        ) : (
          <SignInForm t={t} />
        )}
      </section>
      {user && admin && <AccountApprovals account={user.id} t={t} />}
      {user && <PrivateVaultSettings />}
      <AiServiceSettings t={t} locale={workspace.preferences.locale} />
      <MailboxSettings t={t} />
      <CanvaSettings t={t} />
      <PrivacyTable locale={workspace.preferences.locale} />
      <DataSecurity
        email={user?.email ?? tour?.email ?? null}
        locale={workspace.preferences.locale}
        t={t}
      />
      {user && (
        <details
          className="panel settings-fold ilias-settings"
          open={
            location.hash === '#settings/ilias' ||
            location.hash === '#imports' ||
            undefined
          }
        >
          <summary>{t('iliasSynchronization')}</summary>
          <IntegrationPanel workspace={workspace} onRefresh={onRefresh} />
        </details>
      )}
      {user && (
        <details
          className="panel settings-fold"
          onToggle={(e) => setNotifications(e.currentTarget.open)}
        >
          <summary>{t('notifications')}</summary>
          {notifications && (
            <>
              <DailyReminderSettings t={t} />
              <IntegrationPanel
                workspace={workspace}
                section="notifications"
                onRefresh={onRefresh}
              />
            </>
          )}
        </details>
      )}
      {user && (
        <IntegrationPanel
          workspace={workspace}
          section="rules"
          onRefresh={onRefresh}
        />
      )}
      <RecoveryPanel workspace={workspace} update={update} confirm={confirm} />
      <SavedData t={t} />
    </>
  );
}
