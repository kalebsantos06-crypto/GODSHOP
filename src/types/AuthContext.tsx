import React, { createContext, useContext, useState, useEffect } from 'react';
import {
  supabase,
  performD1AuthRequest,
  clearStaleAuthTokens,
} from '../lib/supabase';

export interface User {
  id: string;
  email?: string;
  name?: string;
  aud?: string;
  role?: string;
  app_metadata?: any;
  user_metadata?: any;
  created_at?: string;
}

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
  } catch {
    return null;
  }
};

const safeSetStorage = (key: string, value: string): void => {
  try {
    localStorage.setItem(key, value);
  } catch {}
};

const safeRemoveStorage = (key: string): void => {
  try {
    localStorage.removeItem(key);
  } catch {}
};

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(() => {
    try {
      const loggedOut = safeGetStorage('auth_logged_out') === 'true';
      if (loggedOut) return null;
      const cached = safeGetStorage('auth_cached_user');
      if (cached) return JSON.parse(cached);
      return {
        id: 'default-godshop-admin',
        email: safeGetStorage('godshop_saved_email') || 'admin@godshop.com',
        role: 'authenticated',
      };
    } catch {
      return {
        id: 'default-godshop-admin',
        email: 'admin@godshop.com',
        role: 'authenticated',
      };
    }
  });

  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(() => {
    try {
      const loggedOut = safeGetStorage('auth_logged_out') === 'true';
      if (loggedOut) return false;
      return true;
    } catch {
      return true;
    }
  });

  const [isOfflineMode, setIsOfflineMode] = useState<boolean>(() => {
    return safeGetStorage('auth_offline_mode') === 'true';
  });

  useEffect(() => {
    let mounted = true;
    const syncSession = async () => {
      try {
        const loggedOut = safeGetStorage('auth_logged_out') === 'true';
        if (loggedOut) {
          if (mounted) {
            setUser(null);
            setIsAuthenticated(false);
          }
          return;
        }

        const { data } = await supabase.auth.getSession();
        if (!mounted) return;
        if (data?.session?.user) {
          setUser(data.session.user);
          setIsAuthenticated(true);
          setIsOfflineMode(data.session.access_token === 'local');
          safeSetStorage('auth_cached_user', JSON.stringify(data.session.user));
          safeSetStorage('auth_offline_mode', data.session.access_token === 'local' ? 'true' : 'false');
        } else {
          const cachedUserStr = safeGetStorage('auth_cached_user');
          if (cachedUserStr) {
            setUser(JSON.parse(cachedUserStr));
            setIsAuthenticated(true);
          } else {
            const defaultUser: User = {
              id: 'default-godshop-admin',
              email: safeGetStorage('godshop_saved_email') || 'admin@godshop.com',
              role: 'authenticated',
            };
            setUser(defaultUser);
            setIsAuthenticated(true);
            safeSetStorage('auth_cached_user', JSON.stringify(defaultUser));
          }
        }
      } catch {
        // Never block app boot on network/storage error
      }
    };

    syncSession();
    return () => {
      mounted = false;
    };
  }, []);

  const login = async (email: string, password: string) => {
    try {
      const result = await performD1AuthRequest('/api/auth/login', email, password);
      if (result.error || !result.user) {
        return { error: result.error || { message: 'E-mail ou senha incorretos.' } };
      }

      safeRemoveStorage('auth_logged_out');
      setUser(result.user);
      setIsAuthenticated(true);
      setIsOfflineMode(Boolean(result.fallbackUsed));
      safeSetStorage('auth_cached_user', JSON.stringify(result.user));
      safeSetStorage('auth_offline_mode', result.fallbackUsed ? 'true' : 'false');
      return { error: null };
    } catch (err: any) {
      return { error: { message: err?.message || 'Erro ao autenticar usuário.' } };
    }
  };

  const signUp = async (email: string, password: string) => {
    try {
      const result = await performD1AuthRequest('/api/auth/register', email, password);
      if (result.error || !result.user) {
        return { error: result.error || { message: 'Erro ao realizar cadastro.' } };
      }

      safeRemoveStorage('auth_logged_out');
      setUser(result.user);
      setIsAuthenticated(true);
      setIsOfflineMode(Boolean(result.fallbackUsed));
      safeSetStorage('auth_cached_user', JSON.stringify(result.user));
      safeSetStorage('auth_offline_mode', result.fallbackUsed ? 'true' : 'false');
      return { error: null };
    } catch (err: any) {
      return { error: { message: err?.message || 'Erro ao processar cadastro.' } };
    }
  };

  const enterOfflineMode = async (email: string) => {
    const formattedEmail = email.trim() || 'offline@godshop.com';
    const fallbackUser: User = {
      id: 'offline-user-id-' + btoa(unescape(encodeURIComponent(formattedEmail))).replace(/[^a-zA-Z0-9]/g, ''),
      email: formattedEmail,
      aud: 'authenticated',
      role: 'authenticated',
      created_at: new Date().toISOString(),
    };

    safeRemoveStorage('auth_logged_out');
    setUser(fallbackUser);
    setIsAuthenticated(true);
    setIsOfflineMode(true);
    safeSetStorage('auth_cached_user', JSON.stringify(fallbackUser));
    safeSetStorage('auth_offline_mode', 'true');

    return { user: fallbackUser };
  };

  const logout = async () => {
    try {
      await supabase.auth.signOut();
    } catch {}
    try {
      const { db } = await import('../services/db');
      db.clearUser();
    } catch {}
    clearStaleAuthTokens();
    setUser(null);
    setIsAuthenticated(false);
    setIsOfflineMode(false);
    safeSetStorage('auth_logged_out', 'true');
    safeRemoveStorage('auth_offline_mode');
    safeRemoveStorage('auth_cached_user');
  };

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
