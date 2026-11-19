import { forwardRef, type ButtonHTMLAttributes, type ComponentProps, type ReactNode } from "react";
import Link from "next/link";

type ButtonVariant = "primary" | "secondary" | "quiet" | "danger";

const base = "inline-flex min-h-11 items-center justify-center gap-2 px-4 py-2 text-small transition-colors duration-300 ease-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text disabled:cursor-not-allowed disabled:opacity-60";
const variants: Record<ButtonVariant, string> = {
  primary: "bg-action eyebrow text-text-inverse hover:bg-action-hover",
  secondary: "border border-border-strong bg-surface-raised text-text hover:bg-surface-sunken",
  quiet: "text-text underline underline-offset-4 hover:bg-surface-sunken",
  danger: "bg-danger eyebrow text-text-inverse hover:bg-danger/90",
};

export const Button = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant }>(function Button({ variant = "primary", className = "", type = "button", ...props }, ref) {
  return <button ref={ref} className={`${base} ${variants[variant]} ${className}`} type={type} {...props} />;
});

export function ButtonLink({ className = "", ...props }: ComponentProps<typeof Link>) {
  return <Link className={`${base} ${variants.primary} ${className}`} {...props} />;
}

export const IconButton = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { label: string; children: ReactNode }>(function IconButton({ label, children, className = "", type = "button", ...props }, ref) {
  return <button ref={ref} className={`inline-flex min-h-11 min-w-11 items-center justify-center border border-border-strong bg-surface-raised text-text hover:bg-surface-sunken focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text disabled:cursor-not-allowed disabled:opacity-60 ${className}`} type={type} aria-label={label} {...props}>{children}</button>;
});
