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

export async function rpc<T>(method: string, args: Record<string, unknown> = {}): Promise<T> {
  const path = method.includes(".") ? method : "rms.api.pos." + method;
  const response = await fetch("/api/method/" + path, {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      "X-Frappe-CSRF-Token":
        document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content || "",
    },
    body: JSON.stringify(args),
  });
  const body = await response.json().catch(() => {
    throw new Error(
      response.ok ? "The register received an unreadable server response." : response.statusText
    );
  });
  if (!response.ok || body.exc_type || body.exc) {
    throw new Error(errorText(body, response.statusText || "Request failed"));
  }
  return body.message as T;
}
