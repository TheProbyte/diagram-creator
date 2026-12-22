import { useEffect, useState } from 'react';

type Theme = 'light' | 'dark';

function initial(): Theme {
  const saved = localStorage.getItem('np-theme');
  if (saved === 'light' || saved === 'dark') return saved;
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

let current: Theme = initial();
const listeners = new Set<(t: Theme) => void>();
document.documentElement.dataset.theme = current;

export const currentTheme = () => current;
export function toggleTheme() {
  const swap = () => {
    current = current === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = current;
    localStorage.setItem('np-theme', current);
    listeners.forEach((l) => l(current));
  };
  // browsers that can: cross-fade between the two
  const doc = document as Document & { startViewTransition?: (fn: () => void) => unknown };
  if (doc.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) doc.startViewTransition(swap);
  else swap();
}

export function useTheme(): [Theme, () => void] {
  const [t, setT] = useState(current);
  useEffect(() => { listeners.add(setT); return () => { listeners.delete(setT); }; }, []);
  return [t, toggleTheme];
}
