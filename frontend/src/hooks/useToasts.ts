import { useCallback, useState } from 'react';

export interface Toast {
  id: number;
  kind: 'ok' | 'info' | 'warn';
  text: string;
}

let seq = 0;

/** Minimal toast queue: short confirmations that never block the map. */
export function useToasts() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const dismiss = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const push = useCallback((kind: Toast['kind'], text: string, ms = 4500) => {
    const id = ++seq;
    setToasts((t) => [...t.slice(-2), { id, kind, text }]);
    window.setTimeout(() => dismiss(id), ms);
  }, [dismiss]);
  return { toasts, push, dismiss };
}
