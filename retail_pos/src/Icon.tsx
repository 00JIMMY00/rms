export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width={1.7}
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      {shapes[name]}
    </svg>
  );
}
const shapes = {
  sidebarExpand: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M9 4v16m4-11 3 3-3 3" /></>,
  sidebarCollapse: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M9 4v16m7-11-3 3 3 3" /></>,
  star: <path d="m12 3 2.8 5.8 6.4.9-4.6 4.5 1.1 6.4-5.7-3-5.7 3 1.1-6.4-4.6-4.5 6.4-.9Z" />,
  grip: <>{[4,12,20].map(y=><g key={y} fill="currentColor" stroke="none"><circle cx={8} cy={y} r={1.8}/><circle cx={15} cy={y} r={1.8}/></g>)}</>,
  pin: <path d="m15 3 6 6-3 1-4 4-1 4-7-7 4-1 4-4 1-3ZM9 15l-6 6"/>,
  locked: <><rect x={5} y={10} width={14} height={11} rx={2}/><path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v3"/></>,
  unlocked: <><rect x={5} y={10} width={14} height={11} rx={2}/><path d="M8 10V7a4 4 0 0 1 7.7-1.5M12 14v3"/></>,
  moon: <path d="M20.8 13A9 9 0 0 1 11 3.2 9 9 0 1 0 20.8 13Z"/>,
  command: <path d="M8 8H5a3 3 0 1 1 3-3v14a3 3 0 1 1-3-3h14a3 3 0 1 1-3 3V5a3 3 0 1 1 3 3H8Z"/>,
  store: (
    <>
      {" "}
      <path d="M3 10h18M4 10v10h16V10M3 10l2-6h14l2 6" />
      <path d="M3 10a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0M9 20v-6h6v6" />
    </>
  ),
  cart: (
    <>
      {" "}
      <path d="M3 4h2l2.3 11h11.8L21 7H6" />
      <path d="M8 18h10" />
      <circle cx="9" cy="21" r=".7" />
      <circle cx="18" cy="21" r=".7" />
    </>
  ),
  receipt: (
    <>
      {" "}
      <path d="M6 3l2 1.5L10 3l2 1.5L14 3l2 1.5L18 3v18l-2-1.5-2 1.5-2-1.5-2 1.5-2-1.5L6 21Z" />
      <path d="M9 8h6M9 12h6M9 16h3" />
    </>
  ),
  wallet: (
    <>
      {" "}
      <path d="M20 8V5a2 2 0 0 0-2-2L5 6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h15V8H5" />
      <path d="M20 12h-5v5h5" />
      <circle cx="16.8" cy="14.5" r=".5" />
    </>
  ),
  settings: (
    <>
      {" "}
      <path d="m9.5 3-.7 2.2-2 .9-2.2-.5-2 3.4 1.5 1.7-.1 2.4-1.4 1.7 2 3.4 2.2-.5 2 .9.7 2.2h4l.7-2.2 2-.9 2.2.5 2-3.4-1.4-1.7-.1-2.4L22 9l-2-3.4-2.2.5-2-.9L15.1 3Z" />
      <circle cx="12.2" cy="12" r="3.2" />
    </>
  ),
  search: (
    <>
      {" "}
      <circle cx="10.7" cy="10.7" r="6.7" />
      <path d="m16 16 4.5 4.5" />
    </>
  ),
  barcode: (
    <>
      {" "}
      <path d="M3 7V4h3M18 4h3v3M21 17v3h-3M6 20H3v-3M6 8v8M9 8v8M12 8v8M15 8v8M18 8v8" />
    </>
  ),
  plus: (
    <>
      {" "}
      <path d="M12 5v14M5 12h14" />
    </>
  ),
  minus: (
    <>
      {" "}
      <path d="M5 12h14" />
    </>
  ),
  chevronDown: (
    <>
      {" "}
      <path d="m6 9 6 6 6-6" />
    </>
  ),
  chevronUp: (
    <>
      {" "}
      <path d="m6 15 6-6 6 6" />
    </>
  ),
  chevronRight: (
    <>
      {" "}
      <path d="m9 6 6 6-6 6" />
    </>
  ),
  chevronLeft: (
    <>
      {" "}
      <path d="m15 6-6 6 6 6" />
    </>
  ),
  more: (
    <>
      {" "}
      <circle cx="5" cy="12" r="1" />
      <circle cx="12" cy="12" r="1" />
      <circle cx="19" cy="12" r="1" />
    </>
  ),
  trash: (
    <>
      {" "}
      <path d="M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7" />
    </>
  ),
  clock: (
    <>
      {" "}
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3.5 2" />
    </>
  ),
  check: (
    <>
      {" "}
      <path d="m5 12 4 4L19 6" />
    </>
  ),
  checkCircle: (
    <>
      {" "}
      <circle cx="12" cy="12" r="9" />
      <path d="m8 12 2.5 2.5 5.5-6" />
    </>
  ),
  x: (
    <>
      {" "}
      <path d="m6 6 12 12M6 18 18 6" />
    </>
  ),
  grid: (
    <>
      {" "}
      <rect x="3" y="3" width="7" height="7" rx="1.3" />
      <rect x="14" y="3" width="7" height="7" rx="1.3" />
      <rect x="3" y="14" width="7" height="7" rx="1.3" />
      <rect x="14" y="14" width="7" height="7" rx="1.3" />
    </>
  ),
  list: (
    <>
      {" "}
      <path d="M8 5h13M8 12h13M8 19h13" />
      <circle cx="3" cy="5" r=".7" />
      <circle cx="3" cy="12" r=".7" />
      <circle cx="3" cy="19" r=".7" />
    </>
  ),
  sliders: (
    <>
      {" "}
      <path d="M4 7h4M14 7h6M4 17h10M20 17h0" />
      <circle cx="11" cy="7" r="3" />
      <circle cx="17" cy="17" r="3" />
    </>
  ),
  columns: (
    <>
      {" "}
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M9 4v16M15 4v16" />
    </>
  ),
  user: (
    <>
      {" "}
      <circle cx="12" cy="7.5" r="3.5" />
      <path d="M4 21v-2a8 8 0 0 1 16 0v2" />
    </>
  ),
  users: (
    <>
      {" "}
      <circle cx="9" cy="8" r="3" />
      <path d="M3 20v-2a6 6 0 0 1 12 0v2M16 4.5a3.5 3.5 0 0 1 0 7M18 14a6 6 0 0 1 3 5v1" />
    </>
  ),
  creditcard: (
    <>
      {" "}
      <rect x="2" y="5" width="20" height="14" rx="2.5" />
      <path d="M2 10h20M6 15h4" />
    </>
  ),
  banknote: (
    <>
      {" "}
      <rect x="2" y="5" width="20" height="14" rx="2" />
      <circle cx="12" cy="12" r="3" />
      <path d="M5 9h1M18 15h1" />
    </>
  ),
  bank: (
    <>
      {" "}
      <path d="m3 8 9-5 9 5H3ZM3 21h18M5 18v-7M10 18v-7M14 18v-7M19 18v-7" />
    </>
  ),
  printer: (
    <>
      {" "}
      <path d="M6 8V3h12v5M6 17H3V9h18v8h-3M6 14h12v7H6Z" />
      <path d="M17 11h1" />
    </>
  ),
  return: (
    <>
      {" "}
      <path d="M8 5 3 10l5 5M3 10h12a6 6 0 0 1 0 12" />
      <path d="M15 22h-2" />
    </>
  ),
  arrowRight: (
    <>
      {" "}
      <path d="M4 12h16m-6-6 6 6-6 6" />
    </>
  ),
  externalLink: <path d="M13 4h7v7m0-7-9 9m7 0v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h5" />,
  arrowLeft: (
    <>
      {" "}
      <path d="M20 12H4m6-6-6 6 6 6" />
    </>
  ),
  arrowUp: (
    <>
      {" "}
      <path d="M12 20V4m-6 6 6-6 6 6" />
    </>
  ),
  arrowDown: (
    <>
      {" "}
      <path d="M12 4v16m-6-6 6 6 6-6" />
    </>
  ),
  package: (
    <>
      {" "}
      <path d="m3 7 9-4 9 4v10l-9 4-9-4Z" />
      <path d="m3 7 9 5 9-5M12 12v9M7.5 5 17 9.5" />
    </>
  ),
  tag: (
    <>
      {" "}
      <path d="M3 3h8l10 10-8 8L3 11Z" />
      <circle cx="7.5" cy="7.5" r="1" />
    </>
  ),
  percent: (
    <>
      {" "}
      <path d="m5 19 14-14" />
      <circle cx="7" cy="7" r="3" />
      <circle cx="17" cy="17" r="3" />
    </>
  ),
  keyboard: (
    <>
      {" "}
      <rect x="2" y="5" width="20" height="14" rx="2" />
      <path d="M6 9h.1M10 9h.1M14 9h.1M18 9h.1M6 12h.1M10 12h.1M14 12h.1M18 12h.1M7 16h10" />
    </>
  ),
  help: (
    <>
      {" "}
      <circle cx="12" cy="12" r="9" />
      <path d="M9.5 8a2.6 2.6 0 1 1 4.1 2.1c-1 .7-1.6 1.1-1.6 2.9M12 17h.01" />
    </>
  ),
  bell: (
    <>
      {" "}
      <path d="M5 9a7 7 0 0 1 14 0c0 6 2 7 2 7H3s2-1 2-7M9 20a3 3 0 0 0 6 0" />
    </>
  ),
  utensils: (
    <>
      {" "}
      <path d="M4 3v5a3 3 0 0 0 6 0V3M7 3v18M19 3v18M19 3c-4 2-5 6-5 10h5" />
    </>
  ),
  delivery: (
    <>
      {" "}
      <path d="M1 6h13v12H1ZM14 10h5l4 5v3h-9" />
      <circle cx="5" cy="19" r="2" />
      <circle cx="19" cy="19" r="2" />
    </>
  ),
  table: (
    <>
      {" "}
      <path d="M3 8h18v4H3ZM5 12v9M19 12v9M7 3v5M17 3v5M5 17h14" />
    </>
  ),
  hold: (
    <>
      {" "}
      <rect x="5" y="4" width="5" height="16" rx="1" />
      <rect x="14" y="4" width="5" height="16" rx="1" />
    </>
  ),
  refresh: (
    <>
      {" "}
      <path d="M20 7V3l-3 3A8 8 0 0 0 4 9M4 17v4l3-3a8 8 0 0 0 13-3M16 7h4M4 17h4" />
    </>
  ),
  fullscreen: (
    <>
      {" "}
      <path d="M8 3H3v5M16 3h5v5M21 16v5h-5M3 16v5h5" />
    </>
  ),
  globe: (
    <>
      {" "}
      <circle cx="12" cy="12" r="9" />
      <ellipse cx="12" cy="12" rx="4" ry="9" />
      <path d="M3 12h18M5 6h14M5 18h14" />
    </>
  ),
  logout: (
    <>
      {" "}
      <path d="M9 3H4v18h5M9 12h12m-5-5 5 5-5 5" />
    </>
  ),
  sparkles: (
    <>
      {" "}
      <path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5ZM20 2v4M18 4h4" />
    </>
  ),
  bookmark: (
    <>
      {" "}
      <path d="M6 3h12v18l-6-4-6 4Z" />
    </>
  ),
  note: (
    <>
      {" "}
      <path d="M4 3h16v13l-5 5H4ZM15 21v-5h5M8 8h8M8 12h5" />
    </>
  ),
  copy: (
    <>
      {" "}
      <rect x="8" y="8" width="12" height="13" rx="2" />
      <path d="M16 8V3H3v13h5" />
    </>
  ),
  edit: (
    <>
      {" "}
      <path d="m16 3 5 5-12 12-6 1 1-6ZM13 6l5 5" />
    </>
  ),
  sun: (
    <>
      {" "}
      <circle cx="12" cy="12" r="4" />
      <path d="M12 1v2M12 21v2M1 12h2M21 12h2M4 4l1.5 1.5M18.5 18.5 20 20M4 20l1.5-1.5M18.5 5.5 20 4" />
    </>
  ),
  wifi: (
    <>
      {" "}
      <path d="M2 8a16 16 0 0 1 20 0M5.5 11.5a10.5 10.5 0 0 1 13 0M9 15a5 5 0 0 1 6 0" />
      <circle cx="12" cy="19" r=".7" />
    </>
  ),
  shield: (
    <>
      {" "}
      <path d="m12 3 9 4v5c0 5-9 9-9 9s-9-4-9-9V7Z" />
      <path d="m8 12 3 3 5-6" />
    </>
  ),
  terminal: (
    <>
      {" "}
      <rect x="5" y="2" width="14" height="20" rx="2" />
      <path d="M8 5h8v6H8ZM8 15h.01M12 15h.01M16 15h.01M8 18h.01M12 18h.01M16 18h.01" />
    </>
  ),
  expand: (
    <>
      {" "}
      <path d="M15 3h6v6M21 3l-7 7M9 21H3v-6M3 21l7-7" />
    </>
  ),
  heart: (
    <>
      {" "}
      <path d="M20.8 4.7a5.5 5.5 0 0 0-7.8 0L12 5.8l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.5a5.5 5.5 0 0 0 0-7.8Z" />
    </>
  ),
};
export type IconName = keyof typeof shapes;
