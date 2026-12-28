/** An error with the HTTP status and the text the user should see. */
export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
/**
 * What may be written to the operator's log. Error texts of the database can
 * quote what a user entered; only plain identifiers stay readable.
 */
export function loggable(error: unknown) {
  if (!(error instanceof Error)) return 'unknown error';
  const text = error.message
    .replace(/\S+@\S+/g, '[email]')
    .replace(/=\([^)]*\)/g, '=([value])')
    .replace(/"([^"]*)"|'([^']*)'/g, (quoted, a?: string, b?: string) =>
      /^[a-z_][a-z0-9_.]{0,62}$/.test(a ?? b ?? '') ? quoted : '[value]',
    );
  return `${error.name}: ${text.slice(0, 300)}`;
}
