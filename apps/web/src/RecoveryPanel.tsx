import {
  type Workspace,
  MAX_IMPORT_BYTES,
  workspaceSchema,
  recoverLegacyWorkspace,
  todayInBerlin,
} from '../../../packages/domain/src/index';
import { downloadJson } from './persistence';
import { useState } from 'react';
import { errorText, type Confirm, type Update } from './ui';
import { z } from 'zod';
import { usePrivateVault } from './PrivateVault';
import { ciphertextSchema } from '../../../packages/domain/src/private-vault';
import {
  decryptVault,
  encryptVault,
} from '../../../packages/domain/src/vault-crypto';

const encryptedBackupSchema = z.strictObject({
  format: z.literal('back-on-track/encrypted-workspace'),
  account: z.string().uuid(),
  payload: ciphertextSchema,
});
export function RecoveryPanel({
  workspace,
  update,
  confirm,
}: {
  workspace: Workspace;
  update: Update;
  confirm: Confirm;
}) {
  const [error, setError] = useState('');
  const { controller } = usePrivateVault();
  async function saveBackup(beforeRestore = false) {
    const name = `back-on-track-${beforeRestore ? 'vor-wiederherstellung-' : ''}${todayInBerlin()}.json`;
    if (!controller) {
      downloadJson(workspace, name);
      return;
    }
    const key = controller.localEncryptionKey;
    if (!key)
      throw new Error(
        'Entsperre dein Konto für eine verschlüsselte Sicherung.',
      );
    const payload = await encryptVault(
      key,
      `workspace-backup/${controller.account}`,
      1,
      workspace,
    );
    if (controller.localEncryptionKey !== key)
      throw new Error('Das Konto ist gesperrt.');
    downloadJson(
      {
        format: 'back-on-track/encrypted-workspace',
        account: controller.account,
        payload,
      },
      name,
    );
  }
  return (
    <details className="panel">
      <summary>Datensicherung und Wiederherstellung</summary>
      <p>
        Sichere deinen Stand als Datei. Eine Wiederherstellung ergänzt Kurse und
        Projekte und Prozesse und übernimmt den gesicherten Fortschritt. Bereits
        vorhandene Materialien und Aktivitäten bleiben erhalten.
      </p>
      <button
        className="secondary"
        onClick={() =>
          void saveBackup().catch((failure) => setError(errorText(failure)))
        }
      >
        {controller
          ? 'Verschlüsselte Sicherung herunterladen'
          : 'Sicherung herunterladen'}
      </button>
      <label className="field">
        <span>Sicherung wiederherstellen</span>
        <input
          type="file"
          accept="application/json,.json"
          onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = '';
            if (!file) return;
            void (async () => {
              try {
                if (file.size > MAX_IMPORT_BYTES * 2)
                  throw new Error('Die Sicherungsdatei ist zu groß.');
                const raw: unknown = JSON.parse(await file.text());
                const encrypted = encryptedBackupSchema.safeParse(raw);
                let data = raw;
                if (encrypted.success) {
                  const key = controller?.localEncryptionKey;
                  if (!key || encrypted.data.account !== controller?.account)
                    throw new Error(
                      'Entsperre das Konto, zu dem diese Sicherung gehört.',
                    );
                  data = await decryptVault(
                    key,
                    `workspace-backup/${controller.account}`,
                    1,
                    encrypted.data.payload,
                  );
                } else if (file.size > MAX_IMPORT_BYTES) {
                  throw new Error('Die Datei darf höchstens 5 MB groß sein.');
                }
                const backup = workspaceSchema.parse(data);
                const recovered = recoverLegacyWorkspace(backup, workspace);
                confirm(
                  `${backup.courses.length} Kurse, ${backup.projects?.length ?? 0} Projekte und ${backup.processes?.length ?? 0} Prozesse aus der Sicherung übernehmen? Dein aktueller Stand wird vorher als Datei gesichert.`,
                  () => {
                    void saveBackup(true)
                      .then(() => update(recovered))
                      .catch((failure) => setError(errorText(failure)));
                  },
                );
                setError('');
              } catch (e) {
                setError(
                  e instanceof z.ZodError || e instanceof SyntaxError
                    ? 'Diese Datei ist keine gültige Back-on-Track-Sicherung.'
                    : errorText(e),
                );
              }
            })();
          }}
        />
      </label>
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
