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
import { Field, errorText, formData, str } from './ui';
export function IntegrationPanel({
  workspace,
  section = 'integration',
  onRefresh,
}: {
  workspace: Workspace;
  section?: 'integration' | 'notifications';
  onRefresh?: () => void;
}) {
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
    void reload();
    const timer = setInterval(() => void reload(), 60000);
    return () => clearInterval(timer);
  }, [reload]);
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await action();
      await reload();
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
          Für automatische Synchronisation und geräteübergreifende
          Benachrichtigungen bitte anmelden. Das Workers-Backend und die neuen
          Migrationen müssen bereitgestellt sein.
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
              Verbinde die Erweiterung einmalig. Sie synchronisiert nur
              ausgewählte Kurse und erhält kein Supabase-Anmeldetoken.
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
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={status.settings.automatic}
                disabled={busy}
                onChange={(e) =>
                  settings({ ...status.settings, automatic: e.target.checked })
                }
              />
              Automatische Prüfung erlauben (Chrome und eine angemeldete
              ILIAS-Registerkarte erforderlich)
            </label>
            <Field label="Prüfintervall (Minuten, mindestens 60)">
              <input
                type="number"
                min={60}
                max={1440}
                defaultValue={status.settings.interval_minutes}
                onBlur={(e) => {
                  if (e.target.validity.valid)
                    settings({
                      ...status.settings,
                      interval_minutes: Number(e.target.value),
                    });
                }}
              />
            </Field>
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
                        'Erweiterungs-ID unten eintragen und gekoppelte Erweiterung laden.',
                      );
                    const nonce = crypto.randomUUID();
                    const response: unknown = await chrome.runtime.sendMessage(
                      id,
                      {
                        kind: 'back-on-track/run-sync',
                        version: 2,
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
                      'Synchronisation abgeschlossen. Cloud-Daten können jetzt übernommen werden.',
                    );
                    onRefresh?.();
                  })
                }
              >
                Jetzt synchronisieren
              </button>
              <button className="secondary" onClick={onRefresh}>
                Cloud-Daten übernehmen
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
            <h2>Kurse auswählen</h2>
            <p>
              Dashboard-Favoriten sind die Quelle der Kurserkennung. In der
              Erweiterung zuerst „Favoriten-Kurse entdecken“ wählen. Unbekannte
              Kurse bleiben ausgeschlossen, bis du sie auswählst. Bestehende
              Kurse anhand ihrer Quelle oder manuell zuordnen.
            </p>
            {status.courses.map((c) => (
              <div className="sync-course" key={c.source_id}>
                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={c.selected}
                    disabled={busy}
                    onChange={(e) =>
                      saveCourse(c, { selected: e.target.checked })
                    }
                  />
                  <strong>{c.title}</strong>
                </label>
                <small className="subtle">
                  {c.source_id} ·{' '}
                  {c.available
                    ? 'Zuletzt erreichbar'
                    : 'In letzter vollständiger Kursauswahl nicht erkannt; Daten bleiben erhalten'}
                </small>
                <div className="form-grid">
                  <Field label="Back-on-Track-Kurs">
                    <select
                      value={c.course_id ?? ''}
                      disabled={busy}
                      onChange={(e) =>
                        saveCourse(c, { course_id: e.target.value || null })
                      }
                    >
                      <option value="">
                        Automatisch anhand der Quell-ID / neuer Kurs
                      </option>
                      {workspace.courses.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <label className="checkbox-label">
                    <input
                      type="checkbox"
                      checked={c.notify}
                      disabled={busy}
                      onChange={(e) =>
                        saveCourse(c, { notify: e.target.checked })
                      }
                    />
                    Benachrichtigungen für diesen Kurs
                  </label>
                </div>
              </div>
            ))}
          </section>
          <section className="panel">
            <h2>Automatische Klassifikation</h2>
            <p>
              Erste passende Regel gewinnt. Titel, Ordnerpfad, Objektart und
              Beschreibung werden geprüft. Unklare Treffer bleiben zur Prüfung
              markiert. Gleiche Nummer und Aufgabenfamilie bündeln
              zusammengehörige Dokumente.
            </p>
            <form
              onSubmit={(e) => {
                const d = formData(e);
                try {
                  const rules = z
                    .array(syncRuleSchema)
                    .max(100)
                    .parse(JSON.parse(str(d, 'rules')));
                  settings({ ...status.settings, rules });
                } catch {
                  setError(
                    'Ungültige Regeln. Die unten beschriebenen Felder prüfen.',
                  );
                }
              }}
            >
              <Field label="Regeln (JSON, Reihenfolge = Priorität)">
                <textarea
                  name="rules"
                  rows={9}
                  key={JSON.stringify(status.settings.rules)}
                  defaultValue={JSON.stringify(status.settings.rules, null, 2)}
                />
              </Field>
              <small>
                Felder: contains, category, relevant, family, groupBy („number“
                oder „document“), field („title“, „path“, „description“, „all“).
              </small>
              <div className="modal-actions">
                <button className="secondary" disabled={busy}>
                  Klassifikationsregeln speichern
                </button>
              </div>
            </form>
          </section>
        </>
      ) : (
        <>
          <div className="page-heading">
            <div>
              <div className="eyebrow">BACK ON TRACK</div>
              <h1>Benachrichtigungen</h1>
              <p>Neue Materialien, auf deinen Geräten.</p>
            </div>
          </div>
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
                Push-Backend benötigt die serverseitigen VAPID-Schlüssel.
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
                      setNotice(
                        'Testnachricht in die Zustellwarteschlange aufgenommen.',
                      );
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
            {(status.deliveries ?? []).length > 0 && (
              <details>
                <summary>Push-Zustellstatus</summary>
                {(status.deliveries ?? []).map((d) => (
                  <p key={d.id}>
                    {status.devices.find((v) => v.id === d.device_id)?.label ??
                      'Gerät'}
                    : {d.status} · Versuch {d.attempts}
                    {d.last_status ? ` · HTTP ${d.last_status}` : ''}
                    {d.last_error ? ` · ${d.last_error}` : ''}
                  </p>
                ))}
              </details>
            )}
            <p>
              Beim ersten Import wird eine Ausgangsbasis angelegt. Bereits
              bekannte Dokumente lösen keine neue Benachrichtigung aus.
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
      <section className="panel">
        <h2>Entdeckung bei ausgeschaltetem Computer</h2>
        <p>
          {status.feeds.some(
            (f) => f.enabled && f.last_success_at && !f.last_error,
          )
            ? 'Autorisierter Feed wurde erfolgreich gelesen. Nur im Feed veröffentlichte Materiallinks werden unabhängig vom Browser geprüft.'
            : 'Kein erfolgreich geprüfter, unabhängiger Feed eingerichtet. Die Erweiterung entdeckt neue Materialien nur mit laufendem Chrome und erreichbarer ILIAS-Sitzung.'}
        </p>
        <p>
          Feed-Quellen werden höchstens stündlich geprüft. Ein erreichbarer Feed
          garantiert nicht, dass der Kurs alle Dateiänderungen darüber
          veröffentlicht. Verifiziere dies mit einem echten neuen Upload.
        </p>
        {status.feeds.map((f) => (
          <div className="history-row" key={f.id}>
            <div>
              <strong>
                {
                  status.courses.find((c) => c.source_id === f.course_source_id)
                    ?.title
                }
              </strong>
              <small>
                {f.last_success_at
                  ? `Feed zuletzt erfolgreich: ${new Date(f.last_success_at).toLocaleString()}`
                  : 'Feed noch nicht erfolgreich geprüft'}
              </small>
              {f.last_error && <p className="negative">{f.last_error}</p>}
            </div>
            <button
              className="text-button"
              onClick={() =>
                void run(async () => {
                  await apiRequest('/api/feeds', 'DELETE', { id: f.id });
                })
              }
            >
              Feed entfernen
            </button>
          </div>
        ))}
        {section === 'integration' && (
          <form
            onSubmit={(e) => {
              const d = formData(e);
              const form = e.currentTarget;
              void run(async () => {
                await apiRequest('/api/feeds', 'POST', {
                  courseSourceId: str(d, 'course'),
                  url: str(d, 'url'),
                  consent: true,
                });
                form.reset();
                setNotice(
                  'Feed sicher gespeichert. Status nach der Prüfung aktualisieren.',
                );
              });
            }}
          >
            <div className="form-grid">
              <Field label="Ausgewählter Kurs">
                <select name="course" required>
                  {status.courses
                    .filter((c) => c.selected)
                    .map((c) => (
                      <option key={c.source_id} value={c.source_id}>
                        {c.title}
                      </option>
                    ))}
                </select>
              </Field>
              <Field label="Von ILIAS bereitgestellte Feed-URL">
                <input
                  name="url"
                  type="url"
                  required
                  autoComplete="off"
                  placeholder="https://ilias.studium.kit.edu/feed.php?..."
                />
              </Field>
            </div>
            <label className="checkbox-label">
              <input type="checkbox" required />
              Ich erlaube dem Server, ausschließlich diesen Feed ohne
              KIT-Passwort oder Sitzungscookies regelmäßig abzurufen. Die URL
              wird verschlüsselt gespeichert.
            </label>
            <div className="modal-actions">
              <button
                className="secondary"
                disabled={busy || !status.feedConfigured}
              >
                Autorisierten Feed verbinden
              </button>
            </div>
          </form>
        )}
      </section>
    </>
  );
}
