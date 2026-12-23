'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Search, X } from 'lucide-react';

export type SelectOption = {
  value: string;
  label: string;
  icon?: React.ReactNode;
  hint?: string;
  disabled?: boolean;
};

type SelectFieldProps = {
  value: string;
  onChange: (value: string) => void;
  options: readonly SelectOption[];
  name?: string;
  placeholder?: string;
  searchable?: boolean;
  searchPlaceholder?: string;
  emptyText?: string;
  disabled?: boolean;
  className?: string;
  ariaLabel?: string;
};

type MenuPosition = {
  top: number;
  left: number;
  width: number;
  maxHeight: number;
  placement: 'bottom' | 'top';
};

export function SelectField({
  value,
  onChange,
  options,
  name,
  placeholder = 'Select an option',
  searchable = false,
  searchPlaceholder = 'Filter options...',
  emptyText = 'No matching options',
  disabled = false,
  className = '',
  ariaLabel,
}: SelectFieldProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(-1);
  const [position, setPosition] = useState<MenuPosition | null>(null);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listboxId = useId();

  const selectedOption = useMemo(
    () => options.find((option) => option.value === value) ?? null,
    [options, value]
  );

  const filteredOptions = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) return options;
    return options.filter(
      (option) =>
        option.label.toLowerCase().includes(trimmed) ||
        option.value.toLowerCase().includes(trimmed) ||
        option.hint?.toLowerCase().includes(trimmed)
    );
  }, [options, query]);

  const updatePosition = () => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const gap = 6;
    const viewportHeight = window.innerHeight;
    const spaceBelow = viewportHeight - rect.bottom - gap - 12;
    const spaceAbove = rect.top - gap - 12;
    const preferredHeight = searchable ? 310 : 260;

    const placeTop = spaceBelow < 180 && spaceAbove > spaceBelow;
    const available = placeTop ? spaceAbove : spaceBelow;
    const maxHeight = Math.max(150, Math.min(preferredHeight, available));

    const width = Math.max(rect.width, 240);
    const maxLeft = Math.max(12, window.innerWidth - width - 12);
    const left = Math.min(rect.left, maxLeft);

    setPosition({
      top: placeTop ? rect.top - gap : rect.bottom + gap,
      left,
      width,
      maxHeight,
      placement: placeTop ? 'top' : 'bottom',
    });
  };

  useEffect(() => {
    if (!open) return;

    updatePosition();
    const currentIdx = filteredOptions.findIndex((option) => option.value === value);
    setActiveIndex(currentIdx >= 0 ? currentIdx : 0);

    const frame = requestAnimationFrame(() => {
      if (searchable) {
        searchInputRef.current?.focus();
      } else {
        menuRef.current?.focus();
      }
    });

    const handleReposition = () => updatePosition();
    window.addEventListener('resize', handleReposition);
    window.addEventListener('scroll', handleReposition, true);

    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', handleReposition);
      window.removeEventListener('scroll', handleReposition, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
      setQuery('');
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setOpen(false);
        setQuery('');
        triggerRef.current?.focus();
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const listEl = listRef.current;
    const activeEl = listEl?.querySelector<HTMLElement>(`[data-option-index="${activeIndex}"]`);
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open]);

  const selectOption = (nextValue: string) => {
    onChange(nextValue);
    setOpen(false);
    setQuery('');
    triggerRef.current?.focus();
  };

  const handleListKeyDown = (event: React.KeyboardEvent) => {
    if (!filteredOptions.length) return;

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((prev) => (prev + 1) % filteredOptions.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((prev) => (prev <= 0 ? filteredOptions.length - 1 : prev - 1));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const target = filteredOptions[activeIndex];
      if (target && !target.disabled) selectOption(target.value);
    }
  };

  const menu =
    open && position && typeof document !== 'undefined'
      ? createPortal(
          <div
            ref={menuRef}
            tabIndex={-1}
            onKeyDown={handleListKeyDown}
            style={{
              position: 'fixed',
              left: position.left,
              width: position.width,
              top: position.placement === 'bottom' ? position.top : undefined,
              bottom: position.placement === 'top' ? window.innerHeight - position.top : undefined,
            }}
            className="z-[90] flex flex-col overflow-hidden rounded-[14px] border border-[#dce5df] bg-white shadow-[0_18px_44px_rgba(20,35,31,0.14),0_2px_8px_rgba(20,35,31,0.05)] outline-none"
          >
            {searchable && (
              <div className="border-b border-[#edf1ee] bg-[#fafcfb] p-2">
                <div className="relative flex items-center">
                  <Search
                    size={12}
                    className="pointer-events-none absolute left-2.5 text-[#8d9b92]"
                  />
                  <input
                    ref={searchInputRef}
                    type="text"
                    value={query}
                    onChange={(event) => {
                      setQuery(event.target.value);
                      setActiveIndex(0);
                    }}
                    placeholder={searchPlaceholder}
                    className="h-8 w-full rounded-[9px] border border-[#dfe7e2] bg-white pl-7 pr-7 text-[11px] text-[#24342d] outline-none transition placeholder:text-[#9aa79f] focus:border-[#55a27c] focus:shadow-[0_0_0_3px_rgba(57,145,99,0.12)]"
                  />
                  {query && (
                    <button
                      type="button"
                      onClick={() => {
                        setQuery('');
                        setActiveIndex(0);
                        searchInputRef.current?.focus();
                      }}
                      aria-label="Clear filter"
                      className="absolute right-2 rounded p-0.5 text-[#8d9b92] transition hover:bg-[#edf2ee] hover:text-[#34443b]"
                    >
                      <X size={11} />
                    </button>
                  )}
                </div>
              </div>
            )}

            <div
              ref={listRef}
              id={listboxId}
              role="listbox"
              aria-label={ariaLabel || placeholder}
              style={{ maxHeight: position.maxHeight - (searchable ? 49 : 0) }}
              className="overflow-y-auto p-1.5"
            >
              {filteredOptions.length === 0 ? (
                <div className="px-3 py-6 text-center text-[11px] text-[#8d9b92]">{emptyText}</div>
              ) : (
                filteredOptions.map((option, index) => {
                  const isSelected = option.value === value;
                  const isActive = index === activeIndex;

                  return (
                    <button
                      key={option.value || '__all__'}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      aria-disabled={option.disabled}
                      disabled={option.disabled}
                      data-option-index={index}
                      onMouseEnter={() => {
                        if (!option.disabled) setActiveIndex(index);
                      }}
                      onClick={() => {
                        if (!option.disabled) selectOption(option.value);
                      }}
                      className={`flex w-full items-center justify-between gap-2.5 rounded-[9px] px-2.5 py-2 text-left text-[11px] transition ${
                        option.disabled
                          ? 'cursor-not-allowed text-[#9aa79f] opacity-70'
                          : isSelected
                            ? 'bg-[#edf7f2] font-semibold text-[#176b52]'
                            : isActive
                              ? 'bg-[#f3f7f4] text-[#24342d]'
                              : 'text-[#34443b] hover:bg-[#f3f7f4]'
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        {option.icon && (
                          <span
                            className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border ${
                              isSelected
                                ? 'border-[#cde6d8] bg-white text-[#176b52]'
                                : 'border-[#e7ede9] bg-[#fafcfb] text-[#6d7d74]'
                            }`}
                          >
                            {option.icon}
                          </span>
                        )}
                        <span className="truncate">{option.label}</span>
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5">
                        {option.hint && (
                          <span className="text-[9px] font-medium text-[#8e9b93]">
                            {option.hint}
                          </span>
                        )}
                        {isSelected && <Check size={13} className="text-[#176b52]" />}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>,
          document.body
        )
      : null;

  return (
    <>
      {name && <input type="hidden" name={name} value={value} />}
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-label={ariaLabel}
        onClick={() => setOpen((prev) => !prev)}
        className={`flex h-10 w-full items-center justify-between gap-2 rounded-[12px] border bg-white px-3 text-left text-[10px] font-normal normal-case tracking-normal text-[#24342d] outline-none transition ${
          open
            ? 'border-[#55a27c] shadow-[0_0_0_4px_rgba(57,145,99,0.12)]'
            : 'border-[#dce5df] hover:border-[#c3d3c9] focus:border-[#55a27c] focus:shadow-[0_0_0_4px_rgba(57,145,99,0.12)]'
        } disabled:cursor-not-allowed disabled:opacity-60 ${className}`}
      >
        <span className="flex min-w-0 items-center gap-2">
          {selectedOption?.icon && (
            <span className="flex shrink-0 items-center text-[#5c7267]">{selectedOption.icon}</span>
          )}
          <span className={`truncate ${selectedOption ? 'text-[#24342d]' : 'text-[#89968e]'}`}>
            {selectedOption ? selectedOption.label : placeholder}
          </span>
        </span>
        <ChevronDown
          size={14}
          className={`shrink-0 text-[#718078] transition-transform duration-150 ${
            open ? 'rotate-180 text-[#176b52]' : ''
          }`}
        />
      </button>
      {menu}
    </>
  );
}
