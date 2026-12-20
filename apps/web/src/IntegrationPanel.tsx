import { useCallback, useEffect, useState } from 'react';
import { z } from 'zod';
import { Bell, FolderSync, Smartphone, Trash2 } from 'lucide-react';
import {
  integrationStatusSchema,
  extensionCommandResponseSchema,
  pushSubscriptionSchema,
  syncRuleSchema,
  type IntegrationStatus,
  type Workspace,
} from '../../../packages/domain/src/index';
import { apiRequest, enablePush, pushSupport } from './push';
import { cloud } from './persistence';
import { useWorkspaceSnapshot } from './useWorkspace';
import { Field, errorText, formData, str } from './ui';
import { FileCheckPanel } from './FileCheckPanel';
export function IntegrationPanel({
  section = 'integration',
  onRefresh,
}: {
  workspace: Workspace;
  section?: 'integration' | 'notifications' | 'rules';
  onRefresh?: () => void;
}) {
  const { snapshot } = useWorkspaceSnapshot();
  const [status, setStatus] = useState<IntegrationStatus | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [token, setToken] = useState(''),
    [notice, setNotice] = useState('');
  const reload = useCallback(async () => {
    if (!cloud) return;
    const session = await cloud.auth.getSession();
    if (!session.data.session) return;
    try {
      setStatus(
        integrationStatusSchema.parse(await apiRequest('/api/integration')),
      );
      setError('');
    } catch (e) {
      setError(errorText(e));
    }
  }, []);
  useEffect(() => {
    if (snapshot?.integration) setStatus(snapshot.integration);
    else void reload();
  }, [snapshot?.integration, reload]);
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await action();
      await reload();
      onRefresh?.();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  function settings(next: IntegrationStatus['settings']) {
    const previous = status;
    if (status) setStatus({ ...status, settings: next });
    void run(async () => {
      try {
        await apiRequest('/api/integration/settings', 'PUT', next);
      } catch (e) {
        setStatus(previous);
        throw e;
      }
      setNotice('Einstellungen gespeichert.');
    });
  }
  const support = pushSupport();
  if (!status)
    return (
      <section className="panel">
        <h2>
          {section === 'integration'
            ? 'ILIAS-Verbindung'
            : 'Benachrichtigungen'}
        </h2>
        <p>
          Melde dich in den Einstellungen an, um deine ILIAS-Favoriten und
          Materialien automatisch zu übernehmen.
        </p>
        {error && (
          <div className="alert error" role="alert">
            {error}
          </div>
        )}
        <button className="secondary" onClick={() => void reload()}>
          Verbindung prüfen
        </button>
      </section>
    );
  const saveCourse = (
    course: IntegrationStatus['courses'][number],
    patch: Partial<Pick<typeof course, 'selected' | 'notify' | 'course_id'>>,
  ) =>
    void run(async () => {
      const next = { ...course, ...patch };
      await apiRequest('/api/integration/courses', 'PUT', {
        sourceId: next.source_id,
        selected: next.selected,
        notify: next.notify,
        courseId: next.course_id,
      });
    });
  return (
    <>
      {error && (
        <div className="alert error" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className="alert success" role="status">
          {notice}
        </div>
      )}
      {section === 'integration' ? (
        <>
          <section className="panel">
            <h2>
              <FolderSync size={20} />
              ILIAS-Synchronisation
            </h2>
            <p>
              Verbinde die Erweiterung einmalig. Sie synchronisiert nur alle
              Kurse in deinen ILIAS-Favoriten.
            </p>
            <dl className="calculation-inputs">
              <div>
                <dt>Letzter Prüfversuch</dt>
                <dd>
                  {status.last_checked_at
                    ? new Date(status.last_checked_at).toLocaleString()
                    : 'Noch keiner'}
                </dd>
              </div>
              <div>
                <dt>Letzte erfolgreiche Prüfung</dt>
                <dd>
                  {status.last_success_at
                    ? new Date(status.last_success_at).toLocaleString()
                    : 'Noch keine'}
                </dd>
              </div>
              <div>
                <dt>Kurserkennung</dt>
                <dd>
                  {status.discovery_coverage === 'memberships'
                    ? 'Mitgliedschaftsnavigation gelesen'
                    : 'Dashboard-Favoriten / sichtbare Kurse'}
                </dd>
              </div>
            </dl>
            {status.last_error && (
              <div className="alert warning">{status.last_error}</div>
            )}
            <p>
              KI-Synchronisation startet nur manuell. Tägliche Prüfungen auf
              neue Dateien kannst du unter Benachrichtigungen oder in der
              Erweiterung aktivieren. Sie laufen ohne KI.
            </p>
            <div className="button-row">
              <button
                className="primary"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const id = localStorage.getItem('bot:extension-id');
                    if (
                      !id ||
                      typeof chrome === 'undefined' ||
                      !chrome.runtime?.sendMessage
                    )
                      throw new Error(
                        'Verbinde deine Erweiterung zuerst mit dem Formular unten.',
                      );
                    const nonce = crypto.randomUUID();
                    const response: unknown = await chrome.runtime.sendMessage(
                      id,
                      {
                        kind: 'back-on-track/run-sync',
                        version: 2,
                        accountId: (await cloud!.auth.getUser()).data.user?.id,
                        nonce,
                      },
                    );
                    const checked =
                      extensionCommandResponseSchema.parse(response);
                    if (checked.nonce !== nonce || !checked.ok)
                      throw new Error(
                        checked.error ?? 'Synchronisation fehlgeschlagen',
                      );
                    setNotice(
                      'Synchronisation abgeschlossen. Die Übersicht wird automatisch aktualisiert.',
                    );
                    onRefresh?.();
                  })
                }
              >
                Jetzt synchronisieren
              </button>
            </div>
            <form
              onSubmit={(e) => {
                const d = formData(e);
                void run(async () => {
                  const result = z.object({ token: z.string() }).parse(
                    await apiRequest('/api/integration/connections', 'POST', {
                      extensionId: str(d, 'extension'),
                      label: str(d, 'label'),
                    }),
                  );
                  localStorage.setItem('bot:extension-id', str(d, 'extension'));
                  setToken(result.token);
                });
              }}
            >
              <div className="form-grid">
                <Field label="Erweiterungs-ID">
                  <input
                    name="extension"
                    pattern="[a-p]{32}"
                    required
                    defaultValue={
                      localStorage.getItem('bot:extension-id') ?? ''
                    }
                  />
                </Field>
                <Field label="Verbindungsname">
                  <input
                    name="label"
                    required
                    maxLength={100}
                    defaultValue="Mein Browser"
                  />
                </Field>
              </div>
              <button className="secondary" disabled={busy}>
                Verbindungscode erstellen
              </button>
            </form>
            {token && (
              <div className="alert">
                <p>
                  Einmalig in das Feld „Verbindungscode“ der Erweiterung
                  kopieren. Nicht weitergeben. Nach 90 Tagen neu verbinden.
                </p>
                <input
                  aria-label="Verbindungscode"
                  readOnly
                  value={token}
                  onFocus={(e) => e.target.select()}
                />
                <button className="text-button" onClick={() => setToken('')}>
                  Code ausblenden
                </button>
              </div>
            )}
            {status.connections
              .filter((c) => !c.revoked)
              .map((c) => (
                <div className="rule-row" key={c.id}>
                  <span>{c.label}</span>
                  <span>
                    {c.last_used_at
                      ? new Date(c.last_used_at).toLocaleString()
                      : 'Noch nicht benutzt'}
                  </span>
                  <button
                    className="text-button"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await apiRequest(
                          '/api/integration/connections',
                          'DELETE',
                          { id: c.id },
                        );
                      })
                    }
                  >
                    Widerrufen
                  </button>
                </div>
              ))}
          </section>
          <section className="panel">
            <h2>Deine Favoriten</h2>
            <p>
              Alle Favoriten werden gelesen. Entfernte Favoriten werden mit
              ihrem Fortschritt archiviert.
            </p>
            {status.courses
              .filter((c) => c.available)
              .map((c) => (
                <p key={c.source_id}>
                  {c.course_id ? (
                    <a href={`#course/${c.course_id}`}>{c.title}</a>
                  ) : (
                    c.title
                  )}
                </p>
              ))}
            {!status.courses.some((c) => c.available) && (
              <p>
                Noch keine Favoriten gelesen. Klicke nach dem Verbinden auf
                „Jetzt synchronisieren“.
              </p>
            )}
          </section>
        </>
      ) : section === 'rules' ? (
        <section className="panel">
          <h2>Materialien erkennen</h2>
          <p>
            Materialien zählen automatisch zur Planung. Optional kannst du
            Wörter vorgeben, um sie zuzuordnen. Die erste passende Regel gilt.
            Eigene Korrekturen bleiben erhalten.
          </p>
          {status.settings.rules.map((rule, index) => (
            <div className="rule-row" key={index}>
              <span>
                „{rule.contains}“ → {rule.category}
                {rule.relevant ? '' : ' · Ohne Planung'}
              </span>
              <button
                className="text-button"
                disabled={busy}
                onClick={() =>
                  settings({
                    ...status.settings,
                    rules: status.settings.rules.filter((_, i) => i !== index),
                  })
                }
              >
                Entfernen
              </button>
            </div>
          ))}
          <form
            onSubmit={(e) => {
              const d = formData(e);
              const rule = syncRuleSchema.parse({
                contains: str(d, 'contains'),
                category: str(d, 'category'),
                relevant: d.has('relevant'),
                family: str(d, 'family'),
                groupBy: str(d, 'group'),
                field: str(d, 'field'),
              });
              settings({
                ...status.settings,
                rules: [rule, ...status.settings.rules],
              });
              e.currentTarget.reset();
            }}
          >
            <div className="form-grid">
              <Field label="Wort oder Teil des Namens">
                <input
                  name="contains"
                  required
                  maxLength={100}
                  placeholder="z. B. Skript"
                />
              </Field>
              <Field label="Kategorie">
                <input
                  name="category"
                  required
                  maxLength={100}
                  placeholder="z. B. Vorlesung"
                />
              </Field>
              <Field label="Suchen in">
                <select name="field">
                  <option value="all">Name, Ordner und Beschreibung</option>
                  <option value="title">Nur Name</option>
                  <option value="path">Nur Ordner</option>
                  <option value="description">Nur Beschreibung</option>
                </select>
              </Field>
              <Field label="Art des Materials">
                <select name="family">
                  <option value="lecture">Vorlesung</option>
                  <option value="exercise">Übung und Lösung</option>
                  <option value="tutorial">Tutorium</option>
                  <option value="material">Sonstiges Material</option>
                  <option value="admin">Organisation</option>
                </select>
              </Field>
              <Field label="Lernaufgaben bilden">
                <select name="group">
                  <option value="document">Eine pro Dokument</option>
                  <option value="number">Gleiche Nummer zusammenfassen</option>
                </select>
              </Field>
            </div>
            <label className="checkbox-label">
              <input type="checkbox" name="relevant" defaultChecked />
              In der Planung berücksichtigen
            </label>
            <button className="secondary" disabled={busy}>
              Regel hinzufügen und anwenden
            </button>
          </form>
        </section>
      ) : (
        <>
          <div className="page-heading">
            <div>
              <div className="eyebrow">BACK ON TRACK</div>
              <h1>Benachrichtigungen</h1>
              <p>Neue Dateien, auf deinen Geräten.</p>
              <p>
                Neue Materialien werden erkannt, solange dein Browser geöffnet
                und deine ILIAS-Anmeldung gültig ist.
              </p>
            </div>
          </div>
          <FileCheckPanel
            status={status}
            onRefresh={() => {
              void reload();
              onRefresh?.();
            }}
          />
          <section className="panel">
            <h2>
              <Bell size={20} />
              Benachrichtigungen einstellen
            </h2>
            {(['enabled', 'desktop', 'push', 'previews'] as const).map(
              (key) => (
                <label key={key} className="checkbox-label notification-option">
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={status.settings.notifications[key]}
                    onChange={(e) =>
                      settings({
                        ...status.settings,
                        notifications: {
                          ...status.settings.notifications,
                          [key]: e.target.checked,
                        },
                      })
                    }
                  />
                  {
                    {
                      enabled: 'Benachrichtigungen aktivieren',
                      desktop:
                        'Desktop-Benachrichtigungen (Berechtigung zusätzlich in der Erweiterung erlauben)',
                      push: 'Push auf verbundenen Geräten',
                      previews:
                        'Private Kurs-/Dokumenttitel in Vorschauen anzeigen (standardmäßig aus)',
                    }[key]
                  }
                </label>
              ),
            )}
            <Field label="Nur diese Kategorien (Komma-getrennt; leer = alle)">
              <input
                defaultValue={status.settings.notifications.categories.join(
                  ', ',
                )}
                onBlur={(e) =>
                  settings({
                    ...status.settings,
                    notifications: {
                      ...status.settings.notifications,
                      categories: e.target.value
                        .split(',')
                        .map((v) => v.trim())
                        .filter(Boolean),
                    },
                  })
                }
              />
            </Field>
          </section>
          <section className="panel">
            <h2>
              <Smartphone size={20} />
              Telefon und weitere Geräte
            </h2>
            <p>
              Android: Website als App installieren und Benachrichtigungen
              erlauben. iPhone/iPad: Safari → Teilen → Zum Home-Bildschirm,
              danach diese installierte App öffnen (iOS 16.4+). Push erreicht
              dich nach einer Entdeckung auch bei geschlossenem Browserfenster.
            </p>
            {!status.pushConfigured && (
              <div className="alert warning">
                Telefon-Benachrichtigungen sind noch nicht verfügbar.
              </div>
            )}
            {support.needsHomeScreen && (
              <div className="alert">
                Auf diesem iPhone/iPad zuerst die Home-Screen-App öffnen.
              </div>
            )}
            <form
              onSubmit={(e) => {
                const d = formData(e);
                void run(async () => {
                  await enablePush(str(d, 'device'));
                  setNotice(
                    'Gerät registriert. Globale und Push-Benachrichtigungen aktivieren und eine Testnachricht senden.',
                  );
                });
              }}
            >
              <Field label="Gerätename">
                <input
                  name="device"
                  required
                  maxLength={100}
                  defaultValue="Mein Telefon / Browser"
                />
              </Field>
              <div className="button-row">
                <button
                  className="primary"
                  disabled={busy || !status.pushConfigured}
                >
                  Telefon-Benachrichtigungen aktivieren
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={busy || !status.pushConfigured}
                  onClick={() =>
                    void run(async () => {
                      await apiRequest('/api/notifications/test', 'POST', {});
                      setNotice('Testnachricht wird gesendet.');
                    })
                  }
                >
                  Testbenachrichtigung senden
                </button>
              </div>
            </form>
            {status.devices.map((device) => (
              <div className="rule-row" key={device.id}>
                <span>
                  {device.label} ·{' '}
                  {device.active ? 'Aktiv' : 'Abgelaufen / neu verbinden'}
                </span>
                <button
                  className="text-button"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      const registration =
                        await navigator.serviceWorker?.getRegistration();
                      const subscription =
                        await registration?.pushManager.getSubscription();
                      const current =
                        localStorage.getItem('bot:push-device-id');
                      if (current === device.id && subscription) {
                        pushSubscriptionSchema.parse(subscription.toJSON());
                        await subscription.unsubscribe();
                        localStorage.removeItem('bot:push-device-id');
                      }
                      await apiRequest('/api/devices', 'DELETE', {
                        id: device.id,
                      });
                    })
                  }
                >
                  <Trash2 size={15} />
                  Entfernen
                </button>
              </div>
            ))}
          </section>
          <section className="panel">
            <h2>Benachrichtigungsverlauf</h2>
            <p>
              Bei der ersten vollständigen Dateiprüfung wird eine Ausgangsbasis
              angelegt. Bereits bekannte Dokumente lösen keine neue
              Benachrichtigung aus.
            </p>
            {status.events.length ? (
              status.events.map((event) => (
                <div className="history-row" key={event.id}>
                  <div>
                    <a
                      href={event.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => {
                        void run(async () => {
                          await apiRequest('/api/notifications/read', 'POST', {
                            id: event.id,
                          });
                        });
                      }}
                    >
                      {!event.read_at && <span className="count">Neu</span>}{' '}
                      {event.title}
                    </a>
                    <small>
                      {event.category} ·{' '}
                      {new Date(event.created_at).toLocaleString()}
                    </small>
                  </div>
                </div>
              ))
            ) : (
              <p>Noch keine neuen Materialien seit der Ausgangsbasis.</p>
            )}
          </section>
        </>
      )}
      {section === 'notifications' && (
        <section className="panel">
          <h2>Kurse mit Benachrichtigungen</h2>
          {status.courses
            .filter((c) => c.available)
            .map((c) => (
              <label className="checkbox-label" key={c.source_id}>
                <input
                  type="checkbox"
                  checked={c.notify}
                  disabled={busy}
                  onChange={(e) => saveCourse(c, { notify: e.target.checked })}
                />
                {c.title}
              </label>
            ))}
        </section>
      )}
    </>
  );
}
