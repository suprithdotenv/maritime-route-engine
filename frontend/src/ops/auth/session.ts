import { createContext, useContext } from 'react';
import type { User } from '../api/types';

export interface Session {
  user: User;
  setUser: (u: User) => void;
  /** Ends the session here and on the server; the note is shown on the sign-in screen. */
  signOut: (note?: string) => Promise<void>;
}

export const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const s = useContext(SessionContext);
  if (!s) throw new Error('useSession needs a signed-in user');
  return s;
}
