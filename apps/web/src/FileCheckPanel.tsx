import { useCallback, useEffect, useState } from 'react';
import {
  extensionCommandResponseSchema,
  type IntegrationStatus,
} from '../../../packages/domain/src/index';
import { cloud } from './persistence';
import { errorText } from './ui';
import { FileCheckDetails } from './FileCheckDetails';

export function FileCheckPanel({
  status,
  onRefresh,
}: {
  status: IntegrationStatus;
  onRefresh: () => void;
}) {
  const [state, setState] = useState<ReturnType<
    typeof extensionCommandResponseSchema.parse
  > | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const command = useCallback(
    async (
      kind:
        | 'back-on-track/file-check-status'
        | 'back-on-track/check-files'
        | 'back-on-track/enable-file-checks'
        | 'back-on-track/disable-file-checks',
    ) => {
      const id = localStorage.getItem('bot:extension-id');
      if (!id || typeof chrome === 'undefined' || !chrome.runtime?.sendMessage)
        throw new Error(
          'Dateiprüfungen laufen auf deinem Computer mit der verbundenen ILIAS-Erweiterung.',
        );
      const nonce = crypto.randomUUID();
      const response = extensionCommandResponseSchema.parse(
        await chrome.runtime.sendMessage(id, {
          kind,
          version: 2,
          nonce,
          accountId: (await cloud!.auth.getUser()).data.user?.id,
        }),
      );
      if (!response.ok || response.nonce !== nonce)
        throw new Error(response.error ?? 'Erweiterung erneut öffnen.');
      setState(response);
      return response;
    },
    [],
  );
  useEffect(() => {
    let active = true;
    const poll = () => {
      if (active)
        void command('back-on-track/file-check-status').catch(() => {});
    };
    poll();
    const timer = setInterval(poll, 5000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [command]);
  async function act(kind: Parameters<typeof command>[0]) {
    setBusy(true);
    setError('');
    try {
      await command(kind);
      onRefresh();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel" aria-labelledby="file-check-heading">
      <h2 id="file-check-heading">Neue ILIAS-Dateien</h2>
      <p>
        Prüft alle Dateien deiner Dashboard-Favoriten, auch Lösungen. Die erste
        vollständige Prüfung legt eine stille Ausgangsbasis an. Danach
        erscheinen neue Dateien im Verlauf.
      </p>
      <div className="button-row">
        <button
          className="primary"
          disabled={busy || state?.running}
          onClick={() => void act('back-on-track/check-files')}
        >
          Jetzt auf neue Dateien prüfen
        </button>
        <button
          className="secondary"
          disabled={busy || !state}
          onClick={() =>
            void act(
              state?.automatic
                ? 'back-on-track/disable-file-checks'
                : 'back-on-track/enable-file-checks',
            )
          }
        >
          Tägliche Dateiprüfung{' '}
          {state?.automatic ? 'deaktivieren' : 'aktivieren'}
        </button>
      </div>
      <p>
        Liest bis zu 500 Seiten und 25 Ebenen pro Kurs und nimmt sich dafür bis
        zu 20 Minuten. Verlinkte GitHub-Kursseiten werden nach Freigabe in der
        Erweiterung mitgeprüft. Offene und nicht lesbare Links stehen in
        Details.
      </p>
      <p>
        Dateiprüfungen laufen ohne KI. Brave muss geöffnet und die
        ILIAS-Anmeldung gültig sein. Nach 24 Stunden wird erneut geprüft;
        verpasste Prüfungen werden beim nächsten Browserstart nachgeholt.
        KI-Synchronisation startet ausschließlich manuell.
      </p>
      <p role="status" aria-live="polite">
        {state?.fileStatus ?? 'Noch keine Dateiprüfung auf diesem Gerät.'}
      </p>
      {error && (
        <div className="alert error" role="alert">
          {error}
        </div>
      )}
      {(status.fileChecks ?? []).map((check) => {
        const course = status.courses.find(
          (course) =>
            course.source_id === check.course_source_id && course.available,
        );
        if (!course) return null;
        return (
          <div className="history-row" key={check.course_source_id}>
            <div>
              <strong>{course.title}</strong>
              <small>
                {check.baseline_at
                  ? `${check.file_count} Dateien · Letzte vollständige Prüfung: ${check.last_success_at ? new Date(check.last_success_at).toLocaleString() : 'Noch keine'}`
                  : 'Ausgangsbasis noch nicht vollständig'}
              </small>
              {check.last_error && (
                <p className="alert warning">{check.last_error}</p>
              )}
            </div>
          </div>
        );
      })}
      <FileCheckDetails status={status} />
    </section>
  );
}
