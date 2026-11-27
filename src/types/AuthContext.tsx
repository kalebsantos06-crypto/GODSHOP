import React, { createContext, useContext, useState, useEffect } from 'react';
import { supabase, clearStaleAuthTokens } from '../lib/supabase';
import { User } from '@supabase/supabase-js';

export interface AuthContextType {
  user: User | null;
  isAuthenticated: boolean;
  login: (email: string, password: string) => Promise<{ error: any }>;
  signUp: (email: string, password: string) => Promise<{ error: any }>;
  logout: () => Promise<void>;
  enterOfflineMode: (email: string) => Promise<{ user: User }>;
  isOfflineMode: boolean;
}

export const AuthContext = createContext<AuthContextType | undefined>(undefined);

const safeGetStorage = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch (e) {
    return null;
  }
};

const safeSetStorage = (key: string, value: string): void => {
  try {
    localStorage.setItem(key, value);
  } catch (e) {}
};

const safeRemoveStorage = (key: string): void => {
  try {
    localStorage.removeItem(key);
  } catch (e) {}
};

const handleInvalidToken = async () => {
  clearStaleAuthTokens();
  try {
    await supabase.auth.signOut({ scope: 'local' });
  } catch (e) {}
};

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(() => {
    try {
      const cached = safeGetStorage('auth_cached_user');
      return cached ? JSON.parse(cached) : null;
    } catch (e) {
      return null;
    }
  });

  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(() => {
    try {
      const cached = safeGetStorage('auth_cached_user');
      return !!cached;
    } catch (e) {
      return false;
    }
  });

  const [isOfflineMode, setIsOfflineMode] = useState<boolean>(() => {
    return safeGetStorage('auth_offline_mode') === 'true';
  });

  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let isMounted = true;

    // Safety timeout: Ensure loading finishes within 2.5s even if network or auth hangs
    const safetyTimer = setTimeout(() => {
      if (isMounted) {
        setLoading(false);
      }
    }, 2500);

    supabase.auth.getSession().then(async ({ data: { session }, error }) => {
      if (!isMounted) return;
      clearTimeout(safetyTimer);

      if (error) {
        const errorMsg = (error.message || '').toLowerCase();
        if (errorMsg.includes('refresh token') || errorMsg.includes('invalid refresh') || errorMsg.includes('not found')) {
          await handleInvalidToken();
        }
      }

      if (session?.user) {
        setUser(session.user);
        setIsAuthenticated(true);
        setIsOfflineMode(false);
        safeSetStorage('auth_cached_user', JSON.stringify(session.user));
        safeSetStorage('auth_offline_mode', 'false');
      } else {
        // If there was no session, check if we are in offline mode with a cached user
        const offlineMode = safeGetStorage('auth_offline_mode') === 'true';
        const cachedUserStr = safeGetStorage('auth_cached_user');
        if (offlineMode && cachedUserStr) {
          try {
            setUser(JSON.parse(cachedUserStr));
            setIsAuthenticated(true);
            setIsOfflineMode(true);
          } catch (e) {
            setUser(null);
            setIsAuthenticated(false);
            setIsOfflineMode(false);
          }
        } else {
          setUser(null);
          setIsAuthenticated(false);
          setIsOfflineMode(false);
        }
      }
      setLoading(false);
    }).catch(async (err) => {
      if (!isMounted) return;
      clearTimeout(safetyTimer);
      
      const errorMsg = (err?.message || '').toLowerCase();
      if (errorMsg.includes('refresh token') || errorMsg.includes('invalid refresh') || errorMsg.includes('not found')) {
        await handleInvalidToken();
      }

      const cachedUserStr = safeGetStorage('auth_cached_user');
      if (cachedUserStr) {
        try {
          setUser(JSON.parse(cachedUserStr));
          setIsAuthenticated(true);
          setIsOfflineMode(true);
          safeSetStorage('auth_offline_mode', 'true');
        } catch (e) {
          setUser(null);
          setIsAuthenticated(false);
          setIsOfflineMode(false);
        }
      } else {
        setUser(null);
        setIsAuthenticated(false);
        setIsOfflineMode(false);
      }
      setLoading(false);
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange(async (_event, session) => {
      if (!isMounted) return;
      if (session?.user) {
        setUser(session.user);
        setIsAuthenticated(true);
        setIsOfflineMode(false);
        safeSetStorage('auth_cached_user', JSON.stringify(session.user));
        safeSetStorage('auth_offline_mode', 'false');
      } else if (_event === 'SIGNED_OUT') {
        setUser(null);
        setIsAuthenticated(false);
        setIsOfflineMode(false);
        safeRemoveStorage('auth_offline_mode');
        safeRemoveStorage('auth_cached_user');
        clearStaleAuthTokens();
      }
    });

    return () => {
      isMounted = false;
      clearTimeout(safetyTimer);
      subscription.unsubscribe();
    };
  }, []);


  const login = async (email: string, password: string) => {
    try {
      const { data, error } = await supabase.auth.signInWithPassword({ email, password });
      if (data?.user) {
        setUser(data.user);
        setIsAuthenticated(true);
        setIsOfflineMode(false);
        safeSetStorage('auth_cached_user', JSON.stringify(data.user));
        safeSetStorage('auth_offline_mode', 'false');
      }
      return { error };
    } catch (err: any) {
      console.error("Login exception:", err);
      return { error: err };
    }
  };

  const signUp = async (email: string, password: string) => {
    try {
      const { data, error } = await supabase.auth.signUp({ email, password });
      if (data?.user) {
        setUser(data.user);
        setIsAuthenticated(true);
        setIsOfflineMode(false);
        safeSetStorage('auth_cached_user', JSON.stringify(data.user));
        safeSetStorage('auth_offline_mode', 'false');
      }
      return { error };
    } catch (err: any) {
      console.error("Sign up exception:", err);
      return { error: err };
    }
  };

  const enterOfflineMode = async (email: string) => {
    const formattedEmail = email.trim() || 'offline@godshop.com';
    const fallbackUser = {
      id: 'offline-user-id-' + btoa(formattedEmail).replace(/[^a-zA-Z0-9]/g, ''),
      email: formattedEmail,
      aud: 'authenticated',
      role: 'authenticated',
      app_metadata: {},
      user_metadata: {},
      created_at: new Date().toISOString()
    } as User;
    
    setUser(fallbackUser);
    setIsAuthenticated(true);
    setIsOfflineMode(true);
    safeSetStorage('auth_cached_user', JSON.stringify(fallbackUser));
    safeSetStorage('auth_offline_mode', 'true');
    
    // Set a custom event to notify db services we switched to offline
    window.dispatchEvent(new CustomEvent('supabase_offline_status', { detail: { offline: true } }));
    
    return { user: fallbackUser };
  };

  const logout = async () => {
    try {
      await supabase.auth.signOut();
    } catch (e) {
      console.warn("Sign out from server failed/offline:", e);
    }
    try {
      const { db } = await import('../services/db');
      db.clearUser();
    } catch (e) {}
    setUser(null);
    setIsAuthenticated(false);
    setIsOfflineMode(false);
    safeRemoveStorage('auth_offline_mode');
    safeRemoveStorage('auth_cached_user');
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-950 flex flex-col items-center justify-center p-8 text-slate-100">
        <div className="text-2xl font-black tracking-[0.2em] text-white mb-3">
          GOD<span className="font-thin text-emerald-400">SHOP</span>
        </div>
        <div className="text-xs font-semibold uppercase tracking-[0.2em] text-sky-400 animate-pulse">
          Inicializando GODSHOP...
        </div>
      </div>
    );
  }

  return (
    <AuthContext.Provider value={{ user, isAuthenticated, login, signUp, logout, enterOfflineMode, isOfflineMode }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
