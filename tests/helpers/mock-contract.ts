import type * as ApiClient from "@/lib/api-client";
import { successContractError } from "@/tests/helpers/contract";

/**
 * The contract check of the fetch mocks of the DOM tests. `tests/setup-dom.ts`
 * replaces `@/lib/api-client` with `checkedApiClient(actual)`, and fails the
 * test when `takeContractErrors()` gives an error after it ends.
 *
 * Each mocked success response of an operation of openapi/openapi.json must
 * match the schema of the operation, as a response of the server does. The
 * client functions are wrapped, so a test that stubs fetch gets the check
 * with no change. A component can catch the error of its request, so the
 * error is kept, and reported when the test ends.
 */
const errors: string[] = [];

/**
 * The differences found since the last call, once each. Empties the list.
 * A test that sends a body outside the contract on purpose (to check how a
 * component handles a bad answer) calls it and asserts the error, so that
 * the check of the setup does not fail the test.
 */
export function takeContractErrors(): string[] {
  return [...new Set(errors.splice(0))];
}

export function checkedApiClient(actual: typeof ApiClient): typeof ApiClient {
  const checked = async <T>(method: string, url: string, answer: Promise<T>): Promise<T> => {
    const body = await answer;
    const error = successContractError(method, new URL(url, "http://localhost").pathname, body);
    if (error) errors.push(error);
    return body;
  };
  return {
    ...actual,
    apiFetch: <T>(url: string, init?: ApiClient.ApiInit) =>
      checked(String(init?.method ?? "GET"), url, actual.apiFetch<T>(url, init)),
    apiGet: <T>(url: string, init?: ApiClient.ApiInit) => checked("GET", url, actual.apiGet<T>(url, init)),
    apiPost: <T>(url: string, body?: unknown, init?: ApiClient.ApiInit) =>
      checked("POST", url, actual.apiPost<T>(url, body, init)),
    apiPut: <T>(url: string, body?: unknown, init?: ApiClient.ApiInit) =>
      checked("PUT", url, actual.apiPut<T>(url, body, init)),
    apiDelete: <T>(url: string, init?: ApiClient.ApiInit) =>
      checked("DELETE", url, actual.apiDelete<T>(url, init)),
  };
}
