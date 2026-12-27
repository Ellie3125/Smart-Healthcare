import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { QueryClientContext } from '@tanstack/react-query';
import { UserProfile, LoginResponse } from '../types/auth';
import { apiClient } from '../api/client';
import {
  broadcastStaffLogout,
  clearLegacyStaffAuth,
  clearStaffSession,
  getStaffToken,
  getStaffUser,
  isStaffLogoutStorageEvent,
  isStaffSessionInvalidatedByLogout,
  setStaffSession,
  setStaffUser,
} from '../shared/lib/authStorage';

interface AuthContextType {
  user: UserProfile | null;
  token: string | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  login: (data: LoginResponse) => void;
  logout: () => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const queryClient = useContext(QueryClientContext);
  const [user, setUser] = useState<UserProfile | null>(() =>
    isStaffSessionInvalidatedByLogout() ? null : getStaffUser(),
  );
  const [token, setToken] = useState<string | null>(() =>
    isStaffSessionInvalidatedByLogout() ? null : getStaffToken(),
  );
  const [isLoading, setIsLoading] = useState(true);

  const clearLocalSession = useCallback(() => {
    setToken(null);
    setUser(null);
    clearStaffSession();
    queryClient?.clear();
  }, [queryClient]);

  useEffect(() => {
    let cancelled = false;

    const initializeAuth = async () => {
      clearLegacyStaffAuth();
      if (isStaffSessionInvalidatedByLogout()) {
        clearLocalSession();
        if (!cancelled) setIsLoading(false);
        return;
      }
      const storedToken = getStaffToken();
      if (storedToken) {
        try {
          const res = await apiClient.get<UserProfile>('/me');
          if (!cancelled && getStaffToken() === storedToken && !isStaffSessionInvalidatedByLogout()) {
            setUser(res.data);
            setStaffUser(res.data);
          }
        } catch {
          if (!cancelled) clearLocalSession();
        }
      }
      if (!cancelled) setIsLoading(false);
    };

    initializeAuth();
    return () => {
      cancelled = true;
    };
  }, [clearLocalSession]);

  useEffect(() => {
    const handleStorage = (event: StorageEvent) => {
      if (isStaffLogoutStorageEvent(event)) {
        clearLocalSession();
      }
    };

    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener('storage', handleStorage);
    };
  }, [clearLocalSession]);

  const login = (data: LoginResponse) => {
    const profile: UserProfile = {
      userId: data.userId,
      userName: data.userName,
      role: data.role,
      doctorId: data.doctorId,
      roomId: data.roomId,
    };
    setStaffSession(data.accessToken, profile);
    setToken(data.accessToken);
    setUser(profile);
  };

  const logout = () => {
    clearLocalSession();
    broadcastStaffLogout();
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        isAuthenticated: !!token && !!user,
        isLoading,
        login,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};

