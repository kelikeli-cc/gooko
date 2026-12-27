// What kind of thing went wrong, for an app to act on; the message beside it is for a person. The list is closed: a new
// code is worth it only when an app would do something else with it.

export type ErrorCode =
  /** A field is missing or wrong. */
  | "invalid_params"
  | "unauthorized"
  /** Only the admin may. */
  | "forbidden"
  /** Not there, or someone else's: the two are never told apart. */
  | "not_found"
  /** Not in the state it is in: the name is taken, the task is still running. */
  | "conflict"
  | "too_large"
  | "rate_limited"
  /** The server is about to restart and takes nothing new. */
  | "restarting"
  /** Something has to be set up first: no account, no Git, not a Mac. */
  | "not_configured"
  /** Something it depends on does not answer now. */
  | "unavailable"
  | "timeout"
  /** Everything else. */
  | "failed";

/** An error as the apps get it, in a response and over HTTP; the message is in the person's language. */
export interface WireError {
  readonly code: ErrorCode;
  readonly message: string;
}

/** The words of an error answered over HTTP: the server's, or the plain text of what stands between. */
export function answeredError(body: string): string {
  try {
    const { error }: { error?: Partial<WireError> } = JSON.parse(body);
    return error?.message ?? body;
  } catch {
    return body;
  }
}
