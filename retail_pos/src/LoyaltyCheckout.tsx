import type { ComponentProps } from "preact";
import { useState } from "preact/hooks";
import { TenderEditor } from "./TenderEditor";

export type LoyaltyOffer = { program: string; balance: number; factor: number; exchange_rate: number };
type Redemption = { loyalty_points: number; loyalty_program: string; loyalty_value: number };
type Tender = ComponentProps<typeof TenderEditor>;

export function LoyaltyCheckout({ offer, onPay, ...props }: Omit<Tender, "onPay"> & {
  offer?: LoyaltyOffer;
  onPay: (payments: Parameters<Tender["onPay"]>[0], onAccount?: boolean, redemption?: Redemption) => void;
}) {
  const [raw, change] = useState("");
  const { t, due, currency } = props;
  const points = Number(raw);
  const rate = offer && offer.exchange_rate > 0 ? offer.factor / offer.exchange_rate : 0;
  const value = Math.round(points * rate * 100) / 100;
  const max = rate ? Math.min(offer!.balance, Math.floor((due + 1e-9) / rate)) : 0;
  const valid = Number.isSafeInteger(points) && points >= 0 && points <= max && (!points || value > 0);
  return <>
    {offer && <section class="loyalty-checkout">
      <div><strong>{offer.program}</strong><small>{offer.balance} {t("points available", "نقطة متاحة")}</small></div>
      {max > 0 && <label>{t("Use points", "استخدام نقاط")}
        <input type="number" min="0" max={max} step="1" value={raw} placeholder="0"
          disabled={props.busy} aria-invalid={!valid} onInput={event => change(event.currentTarget.value)} />
      </label>}
      {points > 0 && valid && <output dir="ltr">−{value.toFixed(2)} {currency}</output>}
      {!valid && <small role="alert">{t("Enter whole points up to", "أدخل نقاطاً صحيحة بحد أقصى")} {max}</small>}
    </section>}
    <TenderEditor {...props} disabled={props.disabled || !valid}
      due={Math.max(0,due - (valid ? value : 0))}
      onPay={(payments,onAccount) => onPay(payments,onAccount, offer && points ? {
        loyalty_points: points, loyalty_program: offer.program, loyalty_value: value
      } : undefined)} />
  </>;
}
