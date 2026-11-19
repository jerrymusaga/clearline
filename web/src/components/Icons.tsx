// One small icon set, drawn on a 20 px grid with a 2 px square-capped stroke to match the lane paint.

type Props = { size?: number; title?: string };

function Icon({ size = 20, title, children }: Props & { children: React.ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="square"
      strokeLinejoin="miter"
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      focusable="false"
    >
      {children}
    </svg>
  );
}

/** Direction of travel. */
export const ArrowRight = (p: Props) => (
  <Icon {...p}>
    <path d="M3 10h13M11 5l5 5-5 5" />
  </Icon>
);

/** Swap origin and destination. */
export const Swap = (p: Props) => (
  <Icon {...p}>
    <path d="M4 7h12M13 4l3 3-3 3M16 13H4M7 10l-3 3 3 3" />
  </Icon>
);

/** Opens on a block explorer. */
export const External = (p: Props) => (
  <Icon {...p}>
    <path d="M8 4H4v12h12v-4M11 4h5v5M16 4l-7 7" />
  </Icon>
);

export const Check = (p: Props) => (
  <Icon {...p}>
    <path d="M4 10.5l4 4 8-9" />
  </Icon>
);

/** Waiting: held or queued. */
export const Hold = (p: Props) => (
  <Icon {...p}>
    <path d="M7 4v12M13 4v12" />
  </Icon>
);

/** Returned to the sender. */
export const Return = (p: Props) => (
  <Icon {...p}>
    <path d="M16 15V9H5M9 5L5 9l4 4" />
  </Icon>
);

export const Alert = (p: Props) => (
  <Icon {...p}>
    <path d="M10 3l8 14H2L10 3zM10 8v4M10 14.5v.5" />
  </Icon>
);

/** Step a value down. */
export const Minus = (p: Props) => (
  <Icon {...p}>
    <path d="M5 10h10" />
  </Icon>
);

/** Step a value up. */
export const Plus = (p: Props) => (
  <Icon {...p}>
    <path d="M5 10h10M10 5v10" />
  </Icon>
);
