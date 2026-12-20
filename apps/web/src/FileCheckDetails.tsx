import { useEffect, useState } from 'react';
import {
  extensionCommandResponseSchema,
  savedFileDetailsSchema,
  type IntegrationStatus,
  type FileScanDetails,
  inventoryChildren,
  inventoryBreadcrumbs,
  type InventoryLocation,
} from '../../../packages/domain/src/index';
import { apiRequest } from './push';
import { cloud } from './persistence';
import { errorText } from './ui';

type Tab = 'contents' | 'pages' | 'files' | 'folders' | 'pending';
type Row = {
  key: string;
  title: string;
  url: string;
  location: string;
  status: string;
  navigable: boolean;
};
const pageSize = 100;

function ScanInspector({
  status,
  accountId,
}: {
  status: IntegrationStatus;
  accountId: string;
}) {
  const courses = status.courses.filter((course) => course.available);
  const [selected, setSelected] = useState(courses[0]?.source_id ?? '');
  const courseId = courses.some((course) => course.source_id === selected)
    ? selected
    : (courses[0]?.source_id ?? '');
  const [saved, setSaved] = useState<ReturnType<
    typeof savedFileDetailsSchema.parse
  > | null>(null);
  const [local, setLocal] = useState<FileScanDetails | null>(null);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState<Tab>('contents');
  const [navigation, setNavigation] = useState<{
    courseId: string;
    path: InventoryLocation[];
  } | null>(null);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const head = status.fileChecks?.find(
    (check) => check.course_source_id === courseId,
  );
  const serverStamp = `${head?.revision ?? ''}/${head?.last_checked_at ?? ''}`;
  useEffect(() => {
    if (!courseId) return;
    let active = true,
      polling = false,
      hadLocal = false;
    async function readSaved() {
      if (active) setLoading(true);
      try {
        const response = savedFileDetailsSchema.parse(
          await apiRequest(
            '/api/integration/file-checks/details?courseSourceId=' +
              encodeURIComponent(courseId),
            'GET',
            undefined,
            accountId,
          ),
        );
        if (active) {
          setSaved(response);
          setError('');
        }
      } catch (e) {
        if (active) setError(errorText(e));
      } finally {
        if (active) setLoading(false);
      }
    }
    async function readLocal() {
      if (polling) return;
      polling = true;
      let next: FileScanDetails | null = null;
      try {
        const id = localStorage.getItem('bot:extension-id');
        if (
          id &&
          typeof chrome !== 'undefined' &&
          chrome.runtime?.sendMessage &&
          cloud
        ) {
          const sessionAccount = (await cloud.auth.getSession()).data.session
            ?.user.id;
          if (sessionAccount === accountId) {
            const nonce = crypto.randomUUID();
            const response = extensionCommandResponseSchema.parse(
              await chrome.runtime.sendMessage(id, {
                kind: 'back-on-track/file-check-details',
                version: 2,
                nonce,
                accountId,
                courseSourceId: courseId,
              }),
            );
            if (
              response.ok &&
              response.nonce === nonce &&
              response.fileDetails?.courseSourceId === courseId
            )
              next = response.fileDetails;
          }
        }
      } catch {
        /* Saved details remain readable without a connected extension. */
      } finally {
        polling = false;
      }
      if (active) {
        setLocal(next);
        if (hadLocal && !next) void readSaved();
        hadLocal = Boolean(next);
      }
    }
    void Promise.allSettled([readSaved(), readLocal()]);
    const timer = setInterval(() => void readLocal(), 5000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [courseId, serverStamp, refresh, accountId]);

  const savedForCourse = saved?.courseSourceId === courseId ? saved : null;
  const live = local?.courseSourceId === courseId ? local : null;
  const report = live ?? savedForCourse?.latest ?? null;
  const entries = report?.entries ?? savedForCourse?.entries ?? [];
  const read = new Set(report?.pages.map((page) => page.url));
  const course = courses.find((item) => item.source_id === courseId);
  const root = {
    id: courseId,
    url: course?.url ?? '',
    title: course?.title ?? 'Kursseite',
  };
  const path =
    navigation?.courseId === courseId
      ? navigation.path
      : [{ url: root.url, title: root.title }];
  const location = path.at(-1)!;
  const contents = inventoryChildren(root, entries, report, location.url);
  function openLocation(target: InventoryLocation) {
    const existing = path.findIndex((item) => item.url === target.url);
    const next =
      existing >= 0
        ? path.slice(0, existing + 1)
        : tab === 'contents'
          ? [...path, target]
          : inventoryBreadcrumbs(root, entries, report, target);
    setNavigation({ courseId, path: next });
    setTab('contents');
    setSearch('');
    setPage(0);
  }
  function goBack(index: number) {
    setNavigation({ courseId, path: path.slice(0, Math.max(1, index + 1)) });
    setTab('contents');
    setSearch('');
    setPage(0);
  }
  const counts = {
    contents: contents.links.length,
    pages: report?.pages.length ?? 0,
    files: entries.filter((entry) => entry.type === 'file').length,
    folders: entries.filter((entry) => entry.type !== 'file').length,
    pending: report?.pending.length ?? 0,
  };
  const labels: Record<Tab, string> = {
    contents: 'Ordnerinhalt',
    pages: 'Gelesene Seiten',
    files: 'Gefundene Dateien',
    folders: 'Ordner und Sitzungen',
    pending: 'Noch offen',
  };
  const rows: Row[] =
    tab === 'contents'
      ? contents.links.map((item) => ({
          key: item.url,
          title: item.title,
          url: item.url,
          location:
            report?.pending.find((pending) => pending.url === item.url)
              ?.error ??
            (item.type === 'page'
              ? 'Verlinkte Kursseite oder weitere Listenseite'
              : item.type === 'file'
                ? 'Datei auf dieser Seite gefunden'
                : 'Unterordner oder Bereich'),
          status:
            item.type === 'file'
              ? 'Gefunden'
              : report?.pending.some(
                    (pending) => pending.url === item.url && pending.error,
                  ) || report?.failure?.url === item.url
                ? 'Nicht gelesen'
                : read.has(item.url)
                  ? 'Gelesen'
                  : report?.pending.some((pending) => pending.url === item.url)
                    ? 'Offen'
                    : 'Gefunden',
          navigable: item.type !== 'file',
        }))
      : tab === 'pages'
        ? (report?.pages ?? []).map((item) => ({
            key: item.url,
            title: item.title || 'ILIAS-Seite',
            url: item.url,
            location: item.readAt
              ? new Date(item.readAt).toLocaleString()
              : 'Lesezeit nicht aufgezeichnet',
            status: 'Gelesen',
            navigable: true,
          }))
        : tab === 'pending'
          ? (report?.pending ?? []).map((item) => ({
              key: item.url,
              title: item.title,
              url: item.url,
              location:
                item.error ??
                (report?.failure?.url === item.url
                  ? report.failure.message
                  : 'Wird bei einer späteren Prüfung gelesen'),
              navigable: true,
              status:
                item.error || report?.failure?.url === item.url
                  ? 'Nicht gelesen'
                  : 'Offen',
            }))
          : entries
              .filter((entry) =>
                tab === 'files' ? entry.type === 'file' : entry.type !== 'file',
              )
              .map((entry) => ({
                navigable: entry.type !== 'file',
                key: entry.id,
                title: entry.title,
                url: entry.url,
                location:
                  entry.folderPath.join(' / ') || 'Direkt auf der Kursseite',
                status: !report
                  ? 'Gespeichert'
                  : entry.type === 'file'
                    ? 'Gefunden'
                    : read.has(entry.url)
                      ? 'Gelesen'
                      : 'Gefunden',
              }));
  const filtered = rows.filter((row) =>
    `${row.title} ${row.location} ${row.url}`
      .toLocaleLowerCase('de')
      .includes(search.trim().toLocaleLowerCase('de')),
  );
  const currentPage = Math.min(
    page,
    Math.max(0, Math.ceil(filtered.length / pageSize) - 1),
  );
  const visible = filtered.slice(
    currentPage * pageSize,
    (currentPage + 1) * pageSize,
  );
  return (
    <div className="scan-inspector">
      <p>
        Klicke auf einen Ordner oder eine gelesene Seite, um die dort gefundenen
        Links zu sehen. Über den Ordnerpfad kommst du zurück. Dateiinhalte
        werden nicht heruntergeladen.
      </p>
      <div className="form-grid">
        <label>
          Kurs
          <select
            value={courseId}
            onChange={(event) => {
              setSelected(event.target.value);
              setNavigation(null);
              setTab('contents');
              setPage(0);
              setSearch('');
            }}
          >
            {!courses.length && (
              <option value="">Noch keine Favoriten erkannt</option>
            )}
            {courses.map((course) => (
              <option value={course.source_id} key={course.source_id}>
                {course.title}
              </option>
            ))}
          </select>
        </label>
        <label>
          Seiten und Dateien durchsuchen
          <input
            type="search"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(0);
            }}
            placeholder="Name, Ordner oder Link"
          />
        </label>
      </div>
      <nav className="scan-breadcrumbs" aria-label="Ordnerpfad">
        {path.map((item, index) => (
          <span key={item.url}>
            {index > 0 && <span aria-hidden="true"> / </span>}
            <button
              className="text-button"
              aria-current={index === path.length - 1 ? 'page' : undefined}
              onClick={() => goBack(index)}
            >
              {item.title}
            </button>
          </span>
        ))}
      </nav>
      <div className="button-row scan-folder-actions">
        <button
          className="secondary"
          disabled={path.length <= 1}
          onClick={() => goBack(path.length - 2)}
        >
          Zum übergeordneten Ordner
        </button>
        {location.url && (
          <a href={location.url} target="_blank" rel="noopener noreferrer">
            Aktuelle Seite öffnen ↗
          </a>
        )}
      </div>
      <div
        className="button-row scan-views"
        role="group"
        aria-label="Prüfdetails anzeigen"
      >
        {(Object.keys(labels) as Tab[]).map((key) => (
          <button
            key={key}
            className="secondary"
            aria-pressed={tab === key}
            onClick={() => {
              setTab(key);
              setPage(0);
            }}
          >
            {labels[key]} ({counts[key]})
          </button>
        ))}
      </div>
      <p role="status" aria-live="polite">
        {report
          ? `${live ? 'Stand auf diesem Gerät' : 'Gespeicherte Prüfung'} · ${report.complete ? 'Vollständig gelesen' : 'Unvollständig'} · Aktualisiert: ${new Date(report.updatedAt).toLocaleString()}`
          : savedForCourse?.baselineAt
            ? `Letztes vollständiges Inventar: ${new Date(savedForCourse.baselineAt).toLocaleString()}. Für diese ältere Prüfung wurde kein Seitenprotokoll gespeichert.`
            : loading
              ? 'Prüfdetails werden geladen …'
              : 'Noch kein Dateiinventar gespeichert. Starte eine Dateiprüfung.'}
      </p>
      {live && (
        <p className="subtle">
          Diese Ansicht aktualisiert sich während der Prüfung alle fünf
          Sekunden. Der aktuelle Stand ist noch nicht als vollständige
          Ausgangsbasis gespeichert.
        </p>
      )}
      {report?.warnings.map((warning, index) => (
        <p className="alert warning" key={`${index}:${warning}`}>
          {warning}
        </p>
      ))}
      {error && (
        <p className="alert error" role="alert">
          {error}
        </p>
      )}
      {tab === 'contents' ? (
        <div className="scan-folder-heading">
          <h3>{location.title}</h3>
          {contents.exact ? (
            <p>Direkte Links auf dieser gelesenen Seite.</p>
          ) : contents.page ||
            !report ||
            (report.pages.length > 0 &&
              report.pages.every((item) => item.links === undefined)) ? (
            <p>
              Aus den gespeicherten Ordnerpfaden rekonstruiert. Eine neue
              Dateiprüfung zeichnet die direkten Seitenlinks auf.
            </p>
          ) : (
            <p>
              Diese Seite wurde noch nicht gelesen. Ihre Untereinträge sind noch
              nicht bekannt.
            </p>
          )}
          {(report?.pending.find((pending) => pending.url === location.url)
            ?.error ||
            report?.failure?.url === location.url) && (
            <p className="alert warning">
              {report?.pending.find((pending) => pending.url === location.url)
                ?.error ?? report?.failure?.message}
            </p>
          )}
        </div>
      ) : (
        <p className="subtle">
          Gesamtansicht des Kurses. Ein Klick auf eine Seite oder einen Ordner
          öffnet dessen Inhalt.
        </p>
      )}
      <div className="scan-table-container">
        <table className="scan-table" aria-label={labels[tab]}>
          <thead>
            <tr>
              <th>Name und Link</th>
              <th>{tab === 'pages' ? 'Gelesen am' : 'Ort / Hinweis'}</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => (
              <tr key={row.key}>
                <td>
                  {row.navigable ? (
                    <button
                      className="scan-entry-button"
                      onClick={() =>
                        openLocation({ url: row.url, title: row.title })
                      }
                    >
                      {row.title} <span aria-hidden="true">→</span>
                    </button>
                  ) : (
                    <a href={row.url} target="_blank" rel="noopener noreferrer">
                      {row.title}
                    </a>
                  )}
                  <small>{row.url}</small>
                  {row.navigable && (
                    <a
                      className="scan-external-link"
                      href={row.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={'Originalseite öffnen: ' + row.title}
                    >
                      Originalseite öffnen ↗
                    </a>
                  )}
                </td>
                <td>{row.location}</td>
                <td>{row.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!visible.length && (
        <p>
          {search
            ? 'Keine passenden Einträge.'
            : tab === 'contents'
              ? contents.exact
                ? 'Diese gelesene Seite enthält keine weiteren erkannten Dateien oder Ordner.'
                : 'Für diese Seite sind noch keine Untereinträge aufgezeichnet.'
              : `Keine Einträge unter „${labels[tab]}“.`}
        </p>
      )}
      <div className="button-row scan-pagination">
        <button
          className="secondary"
          disabled={currentPage === 0}
          onClick={() => setPage(currentPage - 1)}
        >
          Vorherige Einträge
        </button>
        <span>
          {filtered.length
            ? `${currentPage * pageSize + 1}–${Math.min((currentPage + 1) * pageSize, filtered.length)} von ${filtered.length}`
            : '0 Einträge'}
        </span>
        <button
          className="secondary"
          disabled={(currentPage + 1) * pageSize >= filtered.length}
          onClick={() => setPage(currentPage + 1)}
        >
          Weitere Einträge
        </button>
        <button
          className="text-button"
          disabled={loading}
          onClick={() => setRefresh((value) => value + 1)}
        >
          Details aktualisieren
        </button>
      </div>
    </div>
  );
}

export function FileCheckDetails({ status }: { status: IntegrationStatus }) {
  const [open, setOpen] = useState(false);
  const [accountId, setAccountId] = useState<string | null>(null);
  useEffect(() => {
    if (!cloud) return;
    const listener = cloud.auth.onAuthStateChange((_event, session) =>
      setAccountId(session?.user.id ?? null),
    );
    return () => listener.data.subscription.unsubscribe();
  }, []);
  return (
    <details
      className="file-check-details"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>Details: Gelesene Seiten und Dateien</summary>
      {open && accountId && (
        <ScanInspector key={accountId} status={status} accountId={accountId} />
      )}
    </details>
  );
}
