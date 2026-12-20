import type { ButtonHTMLAttributes, InputHTMLAttributes, SelectHTMLAttributes } from 'react';
import { cn } from '../../lib/utils';

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
type ButtonSize = 'sm' | 'md';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

export function Button({
  variant = 'primary',
  size = 'md',
  className,
  type = 'button',
  ...props
}: ButtonProps) {
  const variants: Record<ButtonVariant, string> = {
    primary: 'bg-[#1B5E3F] text-white hover:bg-[#144930] border border-transparent',
    secondary: 'bg-white text-[#111816] border border-[#D4DCD7] hover:bg-[#F3F5F4]',
    ghost: 'bg-transparent text-[#414F4A] border border-transparent hover:bg-[#EEF1EF] hover:text-[#111816]',
    danger: 'bg-white text-red-700 border border-red-200 hover:bg-red-50',
  };

  const sizes: Record<ButtonSize, string> = {
    sm: 'px-3 py-1.5 text-xs',
    md: 'px-4 py-2 text-sm',
  };

  return (
    <button
      type={type}
      className={cn(
        'inline-flex items-center justify-center gap-2 rounded-lg font-medium whitespace-nowrap shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1B5E3F]/40 disabled:opacity-50 disabled:pointer-events-none cursor-pointer',
        variants[variant],
        sizes[size],
        className,
      )}
      {...props}
    />
  );
}

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={cn(
        'w-full rounded-lg border border-[#D4DCD7] bg-white px-3 py-2 text-sm text-[#111816] placeholder:text-[#7A8782] focus:border-[#1B5E3F] focus:outline-none focus:ring-2 focus:ring-[#1B5E3F]/15 transition-colors',
        className,
      )}
      {...props}
    />
  );
}

export function Select({ className, children, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={cn(
        'w-full rounded-lg border border-[#D4DCD7] bg-white px-3 py-2 text-sm text-[#111816] focus:border-[#1B5E3F] focus:outline-none focus:ring-2 focus:ring-[#1B5E3F]/15 transition-colors',
        className,
      )}
      {...props}
    >
      {children}
    </select>
  );
}
