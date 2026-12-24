import { useEffect, useState } from "preact/hooks";
import type { Page } from "./Shell";

export const registerId = document.getElementById("app")?.dataset.registerId || "";
// A device without its own printer keeps the usual printer choices.
export const registerPrinter = document.getElementById("app")?.dataset.registerPrinter === "1";
const base = registerId ? "/retail-pos/" + registerId : "/retail-pos";
const paths: Record<Page, string> = {
  pos: "",
  invoices: "/invoices",
  payments: "/payments",
  documents: "/purchasing",
  settings: "/settings",
};

export function registerPath(page: Page, ...segments: string[]) {
  return base + paths[page] + segments.map(segment => "/" + encodeURIComponent(segment)).join("");
}

/** The running number that closes an invoice ID, which is all a cashier reads. */
export const shortInvoice = (name: string) => /-(\d{4,})$/.exec(name)?.[1] ?? name;

export type PurchasingList = "invoices" | "material-requests";

export function purchasingList(section: string): PurchasingList {
  return section === "material-requests" || section === "new-material-request" || section === "from-request"
    ? "material-requests"
    : "invoices";
}

export type Navigate = (target: string, options?: { up?: boolean }) => void;

function decode(segment = "") {
  try {
    return decodeURIComponent(segment);
  } catch {
    return "";
  }
}

export function useRegisterRoute() {
  const currentURL = () => location.pathname + location.search;
  const [url, setURL] = useState(currentURL);
  useEffect(() => {
    const sync = () => setURL(currentURL());
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, []);
  const [pathname, search] = url.split("?");
  const [, slug, section = "", name] = pathname.slice(base.length).split("/");
  const page = (Object.keys(paths) as Page[]).find(key => paths[key] === "/" + slug) || "pos";

  const go: Navigate = (target, options) => {
    const previous = currentURL();
    if (previous === target) return;
    if (options?.up && history.state?.rmsPrevious === target) {
      history.back();
      return;
    }
    if (options?.up) history.replaceState(null, "", target);
    else history.pushState({ rmsPrevious: previous }, "", target);
    setURL(currentURL());
  };

  return { page, section, name: decode(name), params: new URLSearchParams(search), go };
}

export type RegisterRoute = ReturnType<typeof useRegisterRoute>;
