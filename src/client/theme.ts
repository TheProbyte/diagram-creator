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

export function useTheme(): [Theme, () => void] {
  const [t, setT] = useState(current);
  useEffect(() => { listeners.add(setT); return () => { listeners.delete(setT); }; }, []);
  const toggle = () => {
    current = current === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = current;
    localStorage.setItem('np-theme', current);
    listeners.forEach((l) => l(current));
  };
  return [t, toggle];
}
