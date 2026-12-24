import { useCallback, useEffect, useState } from 'react';
import { apiUrl } from '../config.js';

const TOKEN_STORAGE_KEY = 'krikbuzz_token';

async function parseJsonSafe(res) {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

// Manages the saved JWT token and keeps the current user in sync with /api/auth.
export function useAuth() {
  const [token, setToken] = useState(() => localStorage.getItem(TOKEN_STORAGE_KEY));
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(Boolean(localStorage.getItem(TOKEN_STORAGE_KEY)));
  const [authError, setAuthError] = useState('');

  const clearSession = useCallback(() => {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
    setToken(null);
    setUser(null);
  }, []);

  useEffect(() => {
    if (!token) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);

    async function loadCurrentUser() {
      try {
        const res = await fetch(apiUrl('/api/auth/me'), {
          headers: { Authorization: `Bearer ${token}` },
        });

        if (cancelled) return;

        if (res.status === 401) {
          clearSession();
          return;
        }

        const data = await parseJsonSafe(res);
        if (!res.ok) {
          throw new Error(data?.error || 'Could not verify your session.');
        }

        setUser(data);
        setAuthError('');
      } catch (err) {
        if (!cancelled) {
          setAuthError(err.message || 'Network error while checking your session.');
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    loadCurrentUser();
    return () => {
      cancelled = true;
    };
  }, [token, clearSession]);

  const authenticate = useCallback(async (endpoint, payload) => {
    setAuthError('');
    const res = await fetch(apiUrl(endpoint), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    const data = await parseJsonSafe(res);
    if (!res.ok) {
      const message = data?.error || 'Something went wrong. Please try again.';
      setAuthError(message);
      throw new Error(message);
    }

    localStorage.setItem(TOKEN_STORAGE_KEY, data.token);
    setToken(data.token);
    setUser(data.user);
    return data.user;
  }, []);

  const login = useCallback(
    ({ email, password }) => authenticate('/api/auth/login', { email, password }),
    [authenticate]
  );

  const signup = useCallback(
    ({ email, password, name }) =>
      authenticate('/api/auth/signup', { email, password, name }),
    [authenticate]
  );

  const updateName = useCallback(
    async (name) => {
      if (!token) throw new Error('Please log in again.');
      const res = await fetch(apiUrl('/api/auth/me'), {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ name }),
      });

      if (res.status === 401) {
        clearSession();
        throw new Error('Session expired. Please log in again.');
      }

      const data = await parseJsonSafe(res);
      if (!res.ok) {
        throw new Error(data?.error || 'Could not update name.');
      }

      setUser(data);
      return data;
    },
    [token, clearSession]
  );

  const logout = useCallback(() => {
    clearSession();
    setAuthError('');
  }, [clearSession]);

  const clearError = useCallback(() => setAuthError(''), []);

  return {
    token,
    user,
    loading,
    error: authError,
    login,
    signup,
    updateName,
    logout,
    clearError,
  };
}
