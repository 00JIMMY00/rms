import { registerId } from "./routes";

function errorText(
  body: { _server_messages?: string; message?: unknown; exc_type?: string },
  fallback: string
) {
  try {
    const messages = JSON.parse(body._server_messages || "[]").map((raw: string) => {
      const message = JSON.parse(raw).message;
      return new DOMParser().parseFromString(String(message), "text/html").body.textContent;
    });
    if (messages.length) return messages.join("\n");
  } catch {
    /* The server may return a plain error. */
  }
  return typeof body.message === "string" ? body.message : body.exc_type || fallback;
}

export class RpcError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export class SavedInvoiceConflict extends Error {
  constructor(message: string, readonly invoice: string) {
    super(message);
  }
}

export async function rpc<T>(method: string, args: Record<string, unknown> = {}, workstationUSB = window.rmsLocalPrint?.enabled()): Promise<T> {
  const path = method.includes(".") ? method : "rms.api.pos." + method;
  const response = await fetch("/api/method/" + path, {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      ...(registerId ? {"X-RMS-Register-ID": registerId} : {}),
      Accept: "application/json",
      "X-RMS-Thermal-Width": String(window.rmsLocalPrint?.width() || 512),
      "X-RMS-Workstation-Print": workstationUSB ? "1" : "0",
      "X-RMS-Operator": encodeURIComponent(document.getElementById("app")?.dataset.user || ""),
      "X-Frappe-CSRF-Token":
        document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content || "",
    },
    body: JSON.stringify(args),
  });
  const body = await response.json().catch(() => {
    throw new RpcError(
      response.ok ? "The register received an unreadable server response." : response.statusText, response.status
    );
  });
  if (!response.ok || body.exc_type || body.exc) {
    const message = errorText(body, response.statusText || "Request failed");
    if (typeof body.rms_existing_invoice === "string" && body.rms_existing_invoice)
      throw new SavedInvoiceConflict(message, body.rms_existing_invoice);
    throw new RpcError(message, response.status);
  }
  if ((body.message?.workstation_usb && body.message?.name && body.message?.status) || body.message?.job?.workstation_usb ||
      body.message?.checkout?.job?.workstation_usb || body.message?.print_job?.workstation_usb) {
    window.rmsUSB?.wake(true);
  }
  return body.message as T;
}

// Keep the identifier across a lost response or a tab reload. Only explicit online submissions use it.
export function transactionId(scope: string, args: object) {
  const key = "rms:transaction:" + scope + ":" + JSON.stringify(args);
  let id = sessionStorage.getItem(key);
  if (!id) {
    id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
      byte.toString(16).padStart(2, "0")
    ).join("");
    sessionStorage.setItem(key, id);
  }
  return { id, completed: () => sessionStorage.removeItem(key) };
}

export function printScope(store: string): LocalPrintScope {
  return {store, user: document.getElementById("app")?.dataset.user || ""};
}
