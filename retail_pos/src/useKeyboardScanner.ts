import { useLayoutEffect, useRef } from "preact/hooks";

// Keyboard-mode scanners send a burst of keys, usually followed by Enter.
const scanKeyGap = 60;
const scanIdleTime = 100;
const minimumScanLength = 3;

export function useKeyboardScanner(
  input: { current: HTMLInputElement | null },
  enabled: boolean,
  receive: (code: string, submit: boolean) => void,
) {
  const latest = useRef(receive);
  useLayoutEffect(() => {
    latest.current = receive;
  }, [receive]);

  useLayoutEffect(() => {
    if (!enabled) return;

    let buffer = "";
    let lastKey = 0;
    let idleTimer: number | undefined;
    function reset() {
      buffer = "";
      window.clearTimeout(idleTimer);
    }
    function availableInput() {
      const field = input.current;
      if (!field || field.disabled || field.closest("[hidden], [inert]")) return;
      if (document.activeElement?.closest(
        'input:not([type="checkbox"]):not([type="radio"]),textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"]',
      ) || document.querySelector('[role="dialog"],dialog[open]')) return;
      return field;
    }
    function deliver(submit: boolean) {
      const field = availableInput();
      const code = buffer;
      reset();
      if (!field || code.length < minimumScanLength) return;
      field.focus();
      latest.current(code, submit);
    }
    function keydown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.repeat ||
          event.ctrlKey || event.metaKey || event.altKey || !availableInput()) {
        reset();
        return;
      }
      if (event.key === "Shift") return;
      if (event.key === "Enter" && buffer.length >= minimumScanLength) {
        event.preventDefault();
        event.stopPropagation();
        deliver(true);
        return;
      }
      if (event.timeStamp - lastKey > scanKeyGap) reset();
      if (event.key.length !== 1 || (!buffer && !/[\p{L}\p{N}]/u.test(event.key))) {
        reset();
        return;
      }
      if (buffer) {
        event.preventDefault();
        event.stopPropagation();
      }
      buffer += event.key;
      lastKey = event.timeStamp;
      window.clearTimeout(idleTimer);
      idleTimer = window.setTimeout(() => deliver(false), scanIdleTime);
    }

    window.addEventListener("keydown", keydown, true);
    window.addEventListener("blur", reset);
    document.addEventListener("focusin", reset);
    document.addEventListener("pointerdown", reset);
    return () => {
      reset();
      window.removeEventListener("keydown", keydown, true);
      window.removeEventListener("blur", reset);
      document.removeEventListener("focusin", reset);
      document.removeEventListener("pointerdown", reset);
    };
  }, [input, enabled]);
}
