// Stands in for the mail connection in browser tests, which answer the
// requests themselves; the real one is tested in tests/mail-tls.test.ts.
import type { MailRequest, MailResult } from '../../packages/domain/src/mail';

export async function askMail(
  _account: string,
  request: MailRequest,
): Promise<MailResult> {
  const response = await fetch('/fixture/mail', {
    method: 'POST',
    body: JSON.stringify(request),
  });
  return (await response.json()) as MailResult;
}
