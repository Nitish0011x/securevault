import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, refreshSession, setAccessToken, setSessionLostHandler } from './api.js';

const AuthContext = createContext(null);
export const useAuth = () => useContext(AuthContext);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    setSessionLostHandler(() => setUser(null));
    // Restore the session from the refresh cookie on page load.
    refreshSession().then((data) => {
      if (data) setUser(data.user);
      setReady(true);
    });
  }, []);

  /** Accepts the payload returned by /auth/login. */
  const signIn = useCallback((data) => {
    setAccessToken(data.accessToken);
    setUser(data.user);
  }, []);

  const signOut = useCallback(async () => {
    try { await fetch('/api/auth/logout', { method: 'POST', headers: { 'X-Requested-With': 'SecureVault' } }); } catch { /* offline */ }
    setAccessToken(null);
    setUser(null);
  }, []);

  const reloadUser = useCallback(async () => {
    const d = await api('GET', '/api/me');
    setUser(d.user);
  }, []);

  const value = useMemo(() => ({ user, ready, signIn, signOut, reloadUser }), [user, ready, signIn, signOut, reloadUser]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
