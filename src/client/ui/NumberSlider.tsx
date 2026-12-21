// A compact numeric field that opens a small slider popover when clicked.
import { useEffect, useRef, useState } from 'react';

export function NumberSlider({ label, value, min, max, step = 1, suffix = '', onChange, onCommit }: {
  label: string; value: number; min: number; max: number; step?: number; suffix?: string;
  onChange: (v: number) => void; onCommit?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) { setOpen(false); onCommit?.(); } };
    window.addEventListener('pointerdown', down, true);
    return () => window.removeEventListener('pointerdown', down, true);
  }, [open, onCommit]);
  const shown = Math.round(value * 100) / 100;
  return (
    <div className="numslider" ref={ref}>
      <span className="field-label">{label}</span>
      <button type="button" className="numslider-value" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        {shown}{suffix}
      </button>
      {open && (
        <div className="numslider-pop">
          <input type="range" min={min} max={max} step={step} value={value} autoFocus
            onChange={(e) => onChange(Number(e.target.value))}
            onPointerUp={() => onCommit?.()}
            onKeyUp={() => onCommit?.()} aria-label={label} />
          <input type="number" className="input input-sm" min={min} max={max} step={step} value={shown}
            onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) onChange(Math.min(max, Math.max(min, v))); }}
            onBlur={() => onCommit?.()} aria-label={`${label} value`} />
        </div>
      )}
    </div>
  );
}
