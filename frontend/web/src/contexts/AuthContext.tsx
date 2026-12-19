import React, { createContext, useContext, useEffect, useState } from 'react';
import { QueryClientContext } from '@tanstack/react-query';
import { UserProfile, LoginResponse } from '../types/auth';
import { apiClient } from '../api/client';
import {
  clearLegacyStaffAuth,
  clearStaffSession,
  getStaffToken,
  getStaffUser,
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
  const [user, setUser] = useState<UserProfile | null>(() => getStaffUser());
  const [token, setToken] = useState<string | null>(() => getStaffToken());
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    const initializeAuth = async () => {
      clearLegacyStaffAuth();
      const storedToken = getStaffToken();
      if (storedToken) {
        try {
          const res = await apiClient.get<UserProfile>('/me');
          setUser(res.data);
          setStaffUser(res.data);
        } catch {
          logout();
        }
      }
      setIsLoading(false);
    };

    initializeAuth();
  }, []);

  const login = (data: LoginResponse) => {
    setToken(data.accessToken);
    const profile: UserProfile = {
      userId: data.userId,
      userName: data.userName,
      role: data.role,
      doctorId: data.doctorId,
      roomId: data.roomId,
    };
    setUser(profile);
    setStaffSession(data.accessToken, profile);
  };

  const logout = () => {
    setToken(null);
    setUser(null);
    clearStaffSession();
    queryClient?.clear();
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

