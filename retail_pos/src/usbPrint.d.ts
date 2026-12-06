interface LocalSlip {
  id: string;
  reference: string;
  store: string;
  rows?: [string, string, string][];
  format?: string;
  bitmap?: string;
  width?: number;
  error?: string;
}
interface LocalPrintScope { user: string; store: string }
interface LocalPrintJob extends LocalPrintScope {
  name: number;
  reference: string;
  printer: string;
  status: "Queued" | "Printing" | "Sent to printer" | "Failed" | "Check printer";
  created: string;
  attempts: number;
  error?: string;
  original?: string;
  copyOf?: number;
  preview: string;
  history: {at: string; status: LocalPrintJob["status"]; error?: string}[];
}
interface Window {
  rmsUSB: {wake(active?: boolean): void};
  rmsLocalPrint: {
    enabled(): boolean;
    width(): number;
    setEnabled(value: boolean): void;
    settings(): Promise<{paired: boolean; queue?: string; width?: number}>;
    importPair(cert: File, key: File): Promise<void>;
    printers(): Promise<string[]>;
    binding(queue: string, width: number): Promise<void>;
    print(scope: LocalPrintScope, slip?: LocalSlip, action?: "original" | "retry" | "copy" | "checkout", job?: number): Promise<LocalPrintJob>;
    warm(): Promise<void>;
    resume(scope: LocalPrintScope): Promise<void>;
    history(scope: LocalPrintScope, limit?: number): Promise<LocalPrintJob[]>;
    latest(scope: LocalPrintScope, slipId: string): Promise<LocalPrintJob | undefined>;
    checkoutAttempt(scope: LocalPrintScope, cartId: string): Promise<Pick<LocalPrintJob, "name" | "original" | "status" | "error"> | undefined>;
    test(scope: LocalPrintScope): Promise<LocalPrintJob>;
  };
}
