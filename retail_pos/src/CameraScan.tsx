import { useEffect, useRef, useState } from "preact/hooks";
import {
  BrowserMultiFormatReader,
  type IScannerControls,
} from "@zxing/browser";
import { OrderModal } from "./OrderDialogs";
import { translate, type Lang } from "./register";

export default function CameraScan({
  lang,
  close,
  scan,
}: {
  lang: Lang;
  close(): void;
  scan(code: string): void;
}) {
  const t = translate(lang);
  const video = useRef<HTMLVideoElement>(null);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selected, select] = useState("");
  const [error, fail] = useState("");
  const [controls, setControls] = useState<IScannerControls>();
  const [torch, setTorch] = useState(false);
  const receive = useRef(scan);
  receive.current = scan;
  useEffect(() => {
    let active = true;
    let controller: IScannerControls | undefined;
    let stream: MediaStream | undefined;
    async function start() {
      fail("");
      setControls(undefined);
      setTorch(false);
      if (!navigator.mediaDevices?.getUserMedia)
        throw new Error(
          t(
            "Camera scanning requires HTTPS and an available camera.",
            "يتطلب المسح اتصال HTTPS وكاميرا متاحة.",
          ),
        );
      stream = await navigator.mediaDevices.getUserMedia({
        video: selected
          ? { deviceId: { exact: selected } }
          : { facingMode: "environment" },
        audio: false,
      });
      if (!active) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      const inputs = await navigator.mediaDevices.enumerateDevices();
      if (!active || !video.current) return;
      setDevices(inputs.filter((device) => device.kind === "videoinput"));
      let consumed = false;
      controller = await new BrowserMultiFormatReader().decodeFromStream(
        stream,
        video.current,
        (result, _error, reader) => {
          if (!active || consumed || !result) return;
          consumed = true;
          reader.stop();
          receive.current(result.getText());
        },
      );
      if (active) setControls(controller);
      else controller.stop();
    }
    start().catch((e) => {
      stream?.getTracks().forEach((track) => track.stop());
      if (active) fail(String(e.message || e));
    });
    return () => {
      active = false;
      controller?.stop();
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, [selected]);
  return (
    <OrderModal
      title={t("Scan barcode or QR code", "مسح باركود أو رمز QR")}
      onClose={close}
    >
      <div class="modal-body order-fields">
        <video
          ref={video}
          muted
          autoPlay
          playsInline
          style={{
            width: "100%",
            maxHeight: "45vh",
            background: "#19252a",
            borderRadius: 8,
          }}
        />
        {devices.length > 1 && (
          <label>
            {t("Camera", "الكاميرا")}
            <select
              class="input"
              value={selected}
              onChange={(e) => select(e.currentTarget.value)}
            >
              <option value="">{t("Automatic", "تلقائي")}</option>
              {devices.map((d, i) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label || String(i + 1)}
                </option>
              ))}
            </select>
          </label>
        )}
        {controls?.switchTorch && (
          <button
            class="button secondary"
            aria-pressed={torch}
            onClick={async () => {
              try {
                await controls.switchTorch?.(!torch);
                setTorch(!torch);
              } catch (e) {
                fail(String(e));
              }
            }}
          >
            {t("Camera light", "ضوء الكاميرا")}
          </button>
        )}
        {error && <p role="alert">{error}</p>}
        <button class="button secondary" onClick={close}>
          {t("Use keyboard scanner", "استخدام ماسح لوحة المفاتيح")}
        </button>
      </div>
    </OrderModal>
  );
}
