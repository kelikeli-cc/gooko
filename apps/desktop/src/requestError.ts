// Why a request failed: the server's kind and words, or the app's own when no answer came.

import type { RequestMethod } from "../../../src/protocol.ts";
import type { ErrorCode, WireError } from "../../../src/shared/error-codes.ts";
import { readsOnly } from "../../../src/shared/methods.ts";
import { t } from "./i18n.ts";

export class RequestError extends Error {
  readonly code: ErrorCode;
  constructor({ code, message }: WireError) {
    super(message);
    this.name = "RequestError";
    this.code = code;
  }
}

/** No answer in time. A change may have been made all the same, so its words never say to do it again. */
export const noAnswer = (method: RequestMethod) =>
  new RequestError({ code: "timeout", message: t(readsOnly(method) ? "error.noAnswer" : "error.noAnswerChange") });

export const unreachable = (message: string) => new RequestError({ code: "unavailable", message });
