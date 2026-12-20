import { type Workspace } from '../../../packages/domain/src/index';
import { IntegrationPanel } from './IntegrationPanel';
export function ImportPage({
  workspace,
  onCloudRefresh,
}: {
  workspace: Workspace;
  onCloudRefresh?: () => void;
}) {
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>ILIAS</h1>
          <p>
            Deine Favoriten und ihre Materialien erscheinen automatisch in der
            Übersicht.
          </p>
        </div>
      </div>
      <IntegrationPanel workspace={workspace} onRefresh={onCloudRefresh} />
    </>
  );
}
