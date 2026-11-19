import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";
import { cx } from "./cx";
import { Spinner } from "./spinner";

export type ButtonVariant = "primary" | "secondary" | "link" | "danger" | "inverse" | "inverse-outline" | "glass";
export type ButtonSize = "sm" | "md" | "lg";

// Pills with a lacquered finish: a soft top highlight, a tinted shadow and a slight press.
const base =
  "relative inline-flex select-none items-center justify-center gap-3 whitespace-nowrap rounded-pill text-small tracking-[0.01em] transition-[background-color,color,border-color,box-shadow,transform] duration-500 ease-soft active:scale-[0.98] active:duration-150 disabled:cursor-not-allowed disabled:active:scale-100";

const variants: Record<ButtonVariant, string> = {
  primary:
    "bg-action bg-linear-to-b from-white/14 to-black/6 text-action-text shadow-lacquer hover:bg-action-hover active:bg-action-active disabled:bg-surface-sunken disabled:bg-none disabled:text-text-subtle disabled:shadow-none",
  secondary:
    "border border-text/70 text-text hover:border-text hover:bg-text hover:text-text-inverse disabled:border-border disabled:bg-transparent disabled:text-text-subtle",
  link: "link-draw min-h-6 rounded-none text-text active:scale-100 disabled:text-text-subtle",
  danger: "bg-danger text-text-inverse shadow-lacquer hover:bg-[#7f1619] disabled:bg-surface-sunken disabled:text-text-subtle disabled:shadow-none",
  inverse: "bg-ivory text-wine shadow-[inset_0_1px_0_rgb(255_255_255),0_14px_30px_-16px_rgb(0_0_0/0.55)] hover:bg-surface-raised focus-visible:outline-ivory disabled:opacity-50",
  "inverse-outline":
    "border border-ivory/80 text-ivory hover:bg-ivory hover:text-wine focus-visible:outline-ivory disabled:opacity-50",
  glass: "glass-dark hover:bg-ivory/90 hover:text-wine focus-visible:outline-ivory disabled:opacity-50",
};

const sizes: Record<ButtonSize, string> = {
  sm: "h-10 px-6",
  md: "h-12 px-8",
  lg: "h-14 px-10",
};

/** Trailing arrow inside its own small disc (button-in-button). It nudges forward on hover. */
export function ArrowDisc() {
  return (
    <span
      aria-hidden="true"
      className="-mr-3 inline-flex size-7 items-center justify-center rounded-pill bg-current/12 transition-transform duration-500 ease-soft group-hover/button:translate-x-0.5"
    >
      <svg viewBox="0 0 16 16" className="size-3" fill="none">
        <path d="M3 8h9.5M9 4.5 12.5 8 9 11.5" stroke="currentColor" strokeWidth="1.1" />
      </svg>
    </span>
  );
}

type StyleProps = { variant?: ButtonVariant; size?: ButtonSize; fullWidth?: boolean };

export function buttonClasses({ variant = "primary", size = "md", fullWidth }: StyleProps = {}): string {
  return cx("group/button", base, variants[variant], variant === "link" ? "h-auto px-0" : sizes[size], fullWidth && "w-full");
}

type ButtonProps = ComponentProps<"button"> & StyleProps & { loading?: boolean; icon?: ReactNode };

/** Action button. `loading` disables it and sets aria-busy while keeping the label visible. */
export function Button({
  variant,
  size,
  fullWidth,
  loading = false,
  icon,
  disabled,
  className,
  children,
  type = "button",
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cx(buttonClasses({ variant, size, fullWidth }), className)}
      {...rest}
    >
      {loading ? <Spinner /> : icon}
      {children}
    </button>
  );
}

type ButtonLinkProps = ComponentProps<typeof Link> & StyleProps;

/** A link styled as a button, for navigation (never for form submission). */
export function ButtonLink({ variant, size, fullWidth, className, ...rest }: ButtonLinkProps) {
  return <Link className={cx(buttonClasses({ variant, size, fullWidth }), className)} {...rest} />;
}
