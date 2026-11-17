import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";
import { cx } from "./cx";
import { Spinner } from "./spinner";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "inverse";
export type ButtonSize = "sm" | "md" | "lg";

const base =
  "inline-flex select-none items-center justify-center gap-2 rounded-control font-sans font-semibold uppercase tracking-[0.16em] transition-colors duration-150 ease-soft disabled:cursor-not-allowed";

const variants: Record<ButtonVariant, string> = {
  primary:
    "bg-action text-action-text hover:bg-action-hover active:bg-action-active disabled:bg-surface-sunken disabled:text-text-subtle",
  secondary:
    "border border-text text-text hover:bg-text hover:text-text-inverse active:bg-text disabled:border-border disabled:bg-transparent disabled:text-text-subtle",
  ghost: "text-text underline-offset-4 hover:underline disabled:text-text-subtle disabled:no-underline",
  danger: "bg-danger text-text-inverse hover:bg-[#7f1619] disabled:bg-surface-sunken disabled:text-text-subtle",
  inverse:
    "bg-ivory text-wine hover:bg-surface-raised focus-visible:outline-ivory disabled:bg-ivory/40 disabled:text-wine/50",
};

const sizes: Record<ButtonSize, string> = {
  sm: "h-9 px-4 text-[0.6875rem]",
  md: "h-11 px-6 text-xs",
  lg: "h-13 px-8 text-[0.8125rem]",
};

type StyleProps = { variant?: ButtonVariant; size?: ButtonSize; fullWidth?: boolean };

export function buttonClasses({ variant = "primary", size = "md", fullWidth }: StyleProps = {}): string {
  return cx(base, variants[variant], variant === "ghost" ? "h-auto px-1 text-xs" : sizes[size], fullWidth && "w-full");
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
