// Form pieces used in the side panel: a slider that always shows its value, and a row of colors.
import { useRef, useState, type CSSProperties } from 'react';

/** `onChange` runs while dragging, `onCommit` once when let go. */
export function SliderField({ label, value, min, max, step = 1, suffix = '', onChange, onCommit }: {
  label: string; value: number; min: number; max: number; step?: number; suffix?: string;
  onChange: (v: number) => void; onCommit?: () => void;
}) {
  const [live, setLive] = useState<number | null>(null);
  const moved = useRef(false);
  const shown = live ?? value, top = Math.max(max, value);
  const done = () => { if (moved.current) { moved.current = false; onCommit?.(); } setLive(null); };
  return (
    <label className="field slider-field">
      <span className="field-label">{label} <b>{Math.round(shown * 100) / 100}{suffix}</b></span>
      <input className="slider" type="range" min={min} max={top} step={step} value={shown} aria-label={label}
        style={{ '--at': `${((shown - min) / (top - min || 1)) * 100}%` } as CSSProperties}
        onChange={(e) => { const v = Number(e.target.value); moved.current = true; setLive(v); onChange(v); }}
        onPointerUp={done} onKeyUp={done} onBlur={done} />
    </label>
  );
}

const COLORS: [string, string][] = [['#1f1f1f', 'Black'], ['#d9363e', 'Red'], ['#f08c00', 'Orange'], ['#f2c94c', 'Yellow'], ['#2f9e44', 'Green'], ['#2f7cf6', 'Blue'], ['#7b4fd6', 'Purple'], ['#ffffff', 'White']];

/** Common colors to click, and a last one that opens the full color picker. */
export function ColorField({ label, value, onPick, onChange }: { label: string; value: string; onPick: (c: string) => void; onChange: (c: string) => void }) {
  const known = COLORS.some(([c]) => c === value.toLowerCase());
  return (
    <div className="field">
      <span className="field-label">{label}</span>
      <div className="swatches" role="group" aria-label={label}>
        {COLORS.map(([c, name]) => <button key={c} type="button" className={c === value.toLowerCase() ? 'on' : ''} aria-label={name} title={name} aria-pressed={c === value.toLowerCase()} style={{ background: c }} onClick={() => onPick(c)} />)}
        <label className={`any ${known ? '' : 'on'}`} title="Any color" style={known ? undefined : { background: value }}>
          <input type="color" value={value} aria-label="Any color" onChange={(e) => onChange(e.target.value)} />
        </label>
      </div>
    </div>
  );
}
