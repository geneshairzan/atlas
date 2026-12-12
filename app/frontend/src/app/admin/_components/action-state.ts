/** Result of a form server action used with <ActionForm>. */
export type ActionState = {
  ok?: boolean;
  error?: string;
  message?: string;
  /** Shown once in a copy box (invite link, API token). */
  secret?: string;
  secretLabel?: string;
  /** OAuth client id (shown once / always). */
  clientId?: string;
} | null;

export const fail = (error: string): ActionState => ({ ok: false, error });
export const done = (message?: string, extra: Partial<NonNullable<ActionState>> = {}): ActionState => ({ ok: true, message, ...extra });
