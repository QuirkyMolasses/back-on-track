import { useEffect, useState } from 'react';
import { z } from 'zod';
import {
  storedDocumentSchema,
  type StoredDocument,
  type Course,
} from '../../../packages/domain/src/index';
import { apiRequest } from './push';
import { cloud } from './persistence';
import { Modal, Field, errorText, formData, str } from './ui';
export function CourseDocuments({ course }: { course: Course }) {
  const [documents, setDocuments] = useState<StoredDocument[]>([]),
    [edit, setEdit] = useState<StoredDocument | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  async function load() {
    if (!cloud || !course.sourceId) return;
    const session = await cloud.auth.getSession();
    if (!session.data.session) return;
    try {
      setDocuments(
        z
          .array(storedDocumentSchema)
          .parse(await apiRequest('/api/documents'))
          .filter((d) => d.courseId === course.id),
      );
    } catch (e) {
      setError(errorText(e));
    }
  }
  useEffect(() => {
    void load();
  }, [course.id, course.sourceId]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!documents.length && !error) return null;
  return (
    <section className="panel">
      <h2>
        Importierte Dokumente <span className="count">{documents.length}</span>
      </h2>
      <p>
        Dateien und Lernaufgaben sind getrennt. Zusammengehörige Dokumente
        können dieselbe gewichtete Aufgabe verwenden. Unbekannte Upload-Daten
        werden nie aus dem Fundzeitpunkt geschätzt.
      </p>
      {error && (
        <div className="alert error" role="alert">
          {error}
        </div>
      )}
      {documents.map((d) => (
        <div className="document-row" key={d.id}>
          <div>
            <a href={d.url} target="_blank" rel="noopener noreferrer">
              {d.title}
            </a>
            {d.needsReview && (
              <span className="pill danger">Klassifikation prüfen</span>
            )}
            {d.missing && (
              <span className="pill">Nicht mehr gesehen; erhalten</span>
            )}
            <small>
              {d.category} · {d.format ?? d.objectType} ·{' '}
              {d.relevant ? 'Relevant' : 'Irrelevant'} ·{' '}
              {d.folderPath.join(' / ')}
            </small>
            <small>
              Original-Upload: {d.uploadedOn ?? 'Unbekannt'} · Geändert:{' '}
              {d.modifiedOn ?? 'Unbekannt'} · Erstmals entdeckt:{' '}
              {new Date(d.firstSeenAt).toLocaleString()}
            </small>
            <small>
              Aufgabe:{' '}
              {course.items.find((i) => i.id === d.taskId)?.title ??
                'Keine gewichtete Aufgabe'}{' '}
              · Quelle: {d.id}
            </small>
          </div>
          <button className="text-button" onClick={() => setEdit(d)}>
            Korrigieren
          </button>
        </div>
      ))}
      {edit && (
        <Modal title="Dokument korrigieren" onClose={() => setEdit(null)}>
          <form
            onSubmit={(e) => {
              const d = formData(e);
              setBusy(true);
              void (async () => {
                try {
                  await apiRequest('/api/documents', 'PATCH', {
                    courseSourceId: edit.courseSourceId,
                    sourceId: edit.id,
                    overrides: {
                      category: str(d, 'category'),
                      relevant: d.has('relevant'),
                      uploadedOn: str(d, 'upload') || null,
                      taskKey: str(d, 'task'),
                    },
                  });
                  setEdit(null);
                  await load();
                  setError(
                    'Korrektur gespeichert. Cloud-Daten laden, um aktualisierte Aufgaben und Planung lokal zu übernehmen.',
                  );
                } catch (e) {
                  setError(errorText(e));
                } finally {
                  setBusy(false);
                }
              })();
            }}
          >
            <Field label="Kategorie">
              <input
                name="category"
                required
                maxLength={100}
                defaultValue={edit.category}
              />
            </Field>
            <Field label="Verifiziertes Original-Upload-Datum">
              <input
                name="upload"
                type="date"
                defaultValue={edit.uploadedOn ?? ''}
              />
            </Field>
            <Field label="Zugehörige Lernaufgabe">
              <select
                name="task"
                defaultValue={
                  edit.taskId ? `task:${edit.taskId}` : `document:${edit.id}`
                }
              >
                <option value={`document:${edit.id}`}>
                  Eigenständige Aufgabe
                </option>
                {course.items.map((i) => (
                  <option key={i.id} value={`task:${i.id}`}>
                    {i.title}
                  </option>
                ))}
              </select>
            </Field>
            <label className="checkbox-label">
              <input
                name="relevant"
                type="checkbox"
                defaultChecked={edit.relevant}
              />
              Planungsrelevant
            </label>
            <div className="modal-actions">
              <button className="primary" disabled={busy}>
                Korrektur speichern
              </button>
            </div>
          </form>
        </Modal>
      )}
    </section>
  );
}
