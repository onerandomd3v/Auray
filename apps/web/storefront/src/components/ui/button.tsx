import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";
import { cx } from "./cx";
import { Spinner } from "./spinner";

export type ButtonVariant = "primary" | "secondary" | "link" | "danger" | "inverse" | "inverse-outline";
export type ButtonSize = "sm" | "md" | "lg";

const base =
  "relative inline-flex select-none items-center justify-center gap-3 whitespace-nowrap text-small tracking-[0.01em] transition-[background-color,color,border-color] duration-500 ease-soft disabled:cursor-not-allowed";

const variants: Record<ButtonVariant, string> = {
  primary:
    "bg-action text-action-text hover:bg-action-hover active:bg-action-active disabled:bg-surface-sunken disabled:text-text-subtle",
  secondary:
    "border border-text text-text hover:bg-text hover:text-text-inverse disabled:border-border disabled:bg-transparent disabled:text-text-subtle",
  link: "link-draw text-text disabled:text-text-subtle",
  danger: "bg-danger text-text-inverse hover:bg-[#7f1619] disabled:bg-surface-sunken disabled:text-text-subtle",
  inverse: "bg-ivory text-wine hover:bg-surface-raised focus-visible:outline-ivory disabled:opacity-50",
  "inverse-outline":
    "border border-ivory text-ivory hover:bg-ivory hover:text-wine focus-visible:outline-ivory disabled:opacity-50",
};

const sizes: Record<ButtonSize, string> = {
  sm: "h-10 px-5",
  md: "h-12 px-8",
  lg: "h-14 px-10",
};

type StyleProps = { variant?: ButtonVariant; size?: ButtonSize; fullWidth?: boolean };

export function buttonClasses({ variant = "primary", size = "md", fullWidth }: StyleProps = {}): string {
  return cx(base, variants[variant], variant === "link" ? "h-auto px-0" : sizes[size], fullWidth && "w-full");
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
