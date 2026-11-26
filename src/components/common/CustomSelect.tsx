import React, { useState, useRef, useEffect, useId } from 'react';
import { ChevronDown, Check } from 'lucide-react';

export interface SelectOption {
  value: string;
  label: string;
  description?: string;
  disabled?: boolean;
}

export interface CustomSelectProps {
  options: SelectOption[];
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  ariaLabel?: string;
  placeholder?: string;
  disabled?: boolean;
  /**
   * 'default': standalone select with single-layer inset box-shadow border
   * 'ghost': borderless trigger for controls nested inside a bordered container (hover changes background)
   */
  variant?: 'default' | 'ghost';
  size?: 'xs' | 'sm' | 'md';
  placement?: 'bottom' | 'top' | 'auto';
  align?: 'left' | 'right';
  className?: string;
  triggerClassName?: string;
  menuClassName?: string;
  prefixIcon?: React.ReactNode;
}

export const CustomSelect: React.FC<CustomSelectProps> = ({
  options,
  value: controlledValue,
  defaultValue,
  onChange,
  ariaLabel,
  placeholder = '请选择',
  disabled = false,
  variant = 'default',
  size = 'sm',
  placement = 'auto',
  align = 'left',
  className = '',
  triggerClassName = '',
  menuClassName = '',
  prefixIcon,
}) => {
  const isControlled = controlledValue !== undefined;
  const [internalValue, setInternalValue] = useState<string>(
    defaultValue ?? options[0]?.value ?? ''
  );
  const currentValue = isControlled ? controlledValue! : internalValue;

  const [isOpen, setIsOpen] = useState(false);
  const [resolvedPlacement, setResolvedPlacement] = useState<'bottom' | 'top'>('bottom');
  const [highlightedIndex, setHighlightedIndex] = useState<number>(-1);

  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listboxId = useId();

  const selectedOption = options.find((opt) => opt.value === currentValue) ?? options[0];

  const computePlacement = () => {
    if (placement === 'top' || placement === 'bottom') {
      setResolvedPlacement(placement);
      return;
    }
    if (triggerRef.current) {
      const rect = triggerRef.current.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom;
      const estimatedHeight = Math.min(options.length * 34 + 16, 260);
      if (spaceBelow < estimatedHeight && rect.top > estimatedHeight) {
        setResolvedPlacement('top');
      } else {
        setResolvedPlacement('bottom');
      }
    }
  };

  const openMenu = () => {
    if (disabled) return;
    computePlacement();
    const idx = options.findIndex((o) => o.value === currentValue);
    setHighlightedIndex(idx >= 0 ? idx : 0);
    setIsOpen(true);
  };

  const closeMenu = () => {
    setIsOpen(false);
  };

  const handleSelect = (option: SelectOption) => {
    if (option.disabled) return;
    if (!isControlled) {
      setInternalValue(option.value);
    }
    onChange?.(option.value);
    closeMenu();
    triggerRef.current?.focus();
  };

  useEffect(() => {
    if (!isOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        closeMenu();
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isOpen]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (!isOpen) {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        openMenu();
      }
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeMenu();
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightedIndex((prev) => {
        let next = prev + 1;
        while (next < options.length && options[next]?.disabled) next++;
        return next < options.length ? next : prev;
      });
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightedIndex((prev) => {
        let next = prev - 1;
        while (next >= 0 && options[next]?.disabled) next--;
        return next >= 0 ? next : prev;
      });
      return;
    }

    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      const opt = options[highlightedIndex];
      if (opt && !opt.disabled) {
        handleSelect(opt);
      }
    }
  };

  const sizeStyles = {
    xs: 'h-7 px-2 text-[12px] rounded-[6px] gap-1',
    sm: 'h-8 px-2.5 text-[12px] rounded-[8px] gap-1.5',
    md: 'h-9 px-3 text-[13px] rounded-[8px] gap-2',
  }[size];

  const variantStyles =
    variant === 'ghost'
      ? 'bg-transparent hover:bg-[var(--color-surface-hover)] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]'
      : 'bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[var(--color-text-primary)] shadow-[inset_0_0_0_1px_var(--color-border)]';

  return (
    <div ref={containerRef} className={`relative inline-flex items-center ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-label={ariaLabel}
        aria-expanded={isOpen}
        aria-haspopup="listbox"
        aria-controls={listboxId}
        disabled={disabled}
        onClick={() => (isOpen ? closeMenu() : openMenu())}
        onKeyDown={handleKeyDown}
        className={`w-full inline-flex items-center justify-between font-medium transition-colors duration-150 select-none outline-none focus-visible:ring-2 focus-visible:ring-zinc-900/15 dark:focus-visible:ring-white/20 ${sizeStyles} ${variantStyles} ${
          disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'
        } ${
          isOpen && variant === 'ghost'
            ? 'bg-[var(--color-surface-hover)] text-[var(--color-text-primary)]'
            : ''
        } ${triggerClassName}`}
      >
        <span className="flex items-center gap-1.5 min-w-0 truncate">
          {prefixIcon && <span className="shrink-0 inline-flex items-center">{prefixIcon}</span>}
          <span className="truncate">{selectedOption ? selectedOption.label : placeholder}</span>
        </span>
        <ChevronDown
          className={`w-3.5 h-3.5 shrink-0 text-[var(--color-text-muted)] transition-transform duration-150 ${
            isOpen ? 'rotate-180 text-[var(--color-text-primary)]' : ''
          }`}
        />
      </button>

      {isOpen && (
        <div
          id={listboxId}
          role="listbox"
          aria-label={ariaLabel}
          // Outer radius = 10px, Padding = 4px (p-1), Inner item radius = 6px (10 = 6 + 4)
          className={`absolute z-50 min-w-full w-max max-w-[280px] p-1 rounded-[10px] bg-[var(--color-surface-elevated)] shadow-[inset_0_0_0_1px_var(--color-border),0_10px_28px_-6px_rgba(0,0,0,0.14),0_4px_10px_-3px_rgba(0,0,0,0.07)] max-h-[260px] overflow-y-auto custom-scrollbar animate-in fade-in duration-120 ${
            resolvedPlacement === 'top' ? 'bottom-full mb-1.5' : 'top-full mt-1.5'
          } ${align === 'right' ? 'right-0' : 'left-0'} ${menuClassName}`}
        >
          {options.map((option, index) => {
            const isSelected = option.value === currentValue;
            const isHighlighted = index === highlightedIndex;
            return (
              <button
                key={option.value}
                type="button"
                role="option"
                aria-selected={isSelected}
                disabled={option.disabled}
                onMouseEnter={() => setHighlightedIndex(index)}
                onClick={() => handleSelect(option)}
                className={`w-full flex items-center justify-between gap-3 px-2.5 py-1.5 rounded-[6px] text-left text-[12px] transition-colors duration-100 ${
                  option.disabled
                    ? 'opacity-40 cursor-not-allowed text-[var(--color-text-muted)]'
                    : isSelected
                    ? 'bg-[var(--color-surface-muted)] text-[var(--color-text-primary)] font-semibold'
                    : isHighlighted
                    ? 'bg-[var(--color-surface-hover)] text-[var(--color-text-primary)] font-medium'
                    : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)] font-medium'
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate">{option.label}</div>
                  {option.description && (
                    <div className="text-[11px] text-[var(--color-text-muted)] truncate mt-0.5 font-normal">
                      {option.description}
                    </div>
                  )}
                </div>
                {isSelected && (
                  <Check className="w-3.5 h-3.5 shrink-0 text-[var(--color-text-primary)]" />
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
