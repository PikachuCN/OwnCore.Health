import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  ApiError,
  clearAuthToken,
  fetchAuthMe,
  listPersons,
  loginLocal,
  logoutLocal,
  setAuthToken,
  setUnauthorizedHandler,
} from '@/lib/api';
import { clearAllCaptureMemories } from '@/lib/captureMemory';
import type { AccountSummary, GrantRole, PersonWithGrant } from '@/lib/types';

const TOKEN_STORAGE_KEY = 'owncore_session_token';
const PERSON_STORAGE_KEY = 'owncore_selected_person_id';

function readStoredToken(): string | null {
  try {
    return window.sessionStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeStoredToken(token: string | null): void {
  try {
    if (token) {
      window.sessionStorage.setItem(TOKEN_STORAGE_KEY, token);
    } else {
      window.sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage unavailability
  }
}

function readStoredPersonId(): string | null {
  try {
    return window.sessionStorage.getItem(PERSON_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeStoredPersonId(personId: string | null): void {
  try {
    if (personId) {
      window.sessionStorage.setItem(PERSON_STORAGE_KEY, personId);
    } else {
      window.sessionStorage.removeItem(PERSON_STORAGE_KEY);
    }
  } catch {
    // Ignore storage unavailability
  }
}

export function getPersonRole(person: PersonWithGrant | null | undefined): GrantRole | null {
  if (!person) return null;
  return person.my_role ?? person.caller_role ?? null;
}

export function getPersonUpdatedAt(person: PersonWithGrant | null | undefined): string | null {
  if (!person) return null;
  return person.data_updated_at ?? person.data_as_of ?? null;
}

interface AuthContextValue {
  token: string | null;
  account: AccountSummary | null;
  isAuthenticated: boolean;
  isRestoring: boolean;
  sessionError: string | null;
  persons: PersonWithGrant[];
  personsLoading: boolean;
  personsError: ApiError | null;
  selectedPersonId: string | null;
  selectedPerson: PersonWithGrant | null;
  selectPerson: (personId: string) => void;
  refreshPersons: () => Promise<void>;
  login: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();

  const [token, setTokenState] = useState<string | null>(() => {
    const initial = readStoredToken();
    if (initial) {
      setAuthToken(initial);
    }
    return initial;
  });

  const [account, setAccount] = useState<AccountSummary | null>(null);
  const [isRestoring, setIsRestoring] = useState<boolean>(() => Boolean(readStoredToken()));
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [selectedPersonId, setSelectedPersonId] = useState<string | null>(() =>
    readStoredPersonId(),
  );

  const resetLocalSession = useCallback(() => {
    clearAuthToken();
    clearAllCaptureMemories();
    writeStoredToken(null);
    writeStoredPersonId(null);
    setTokenState(null);
    setAccount(null);
    setSelectedPersonId(null);
    setIsRestoring(false);
    queryClient.clear();
  }, [queryClient]);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setSessionError('登录会话已失效或已退出，请重新登录。');
      resetLocalSession();
    });
    return () => setUnauthorizedHandler(null);
  }, [resetLocalSession]);

  // Restore session on mount when token exists in sessionStorage
  useEffect(() => {
    if (!token) {
      setIsRestoring(false);
      return;
    }
    if (account) {
      setIsRestoring(false);
      return;
    }

    const controller = new AbortController();
    setIsRestoring(true);
    fetchAuthMe(controller.signal)
      .then((res) => {
        setAccount(res.account);
        setSessionError(null);
        setIsRestoring(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        if (err instanceof ApiError && err.status === 401) {
          resetLocalSession();
        } else {
          // Network unreachable: keep token cleared or surface honest offline banner on login
          setIsRestoring(false);
          setSessionError(
            err instanceof ApiError
              ? err.message
              : '无法验证当前会话，请检查本地 healthd 连接状态',
          );
          resetLocalSession();
        }
      });

    return () => controller.abort();
  }, [token, account, resetLocalSession]);

  const personsQuery = useQuery({
    queryKey: ['account', account?.id ?? 'none', 'persons'],
    queryFn: ({ signal }) => listPersons(signal),
    enabled: Boolean(token && account),
  });

  const persons = useMemo(() => personsQuery.data?.items ?? [], [personsQuery.data]);

  // Synchronize selectedPersonId when accessible persons list changes
  useEffect(() => {
    if (!account) return;
    if (personsQuery.isPending) return;

    if (persons.length === 0) {
      if (selectedPersonId !== null) {
        setSelectedPersonId(null);
        writeStoredPersonId(null);
      }
      return;
    }

    const stillExists =
      selectedPersonId !== null && persons.some((p) => p.id === selectedPersonId);
    if (!stillExists) {
      const firstId = persons[0]?.id ?? null;
      setSelectedPersonId(firstId);
      writeStoredPersonId(firstId);
    }
  }, [account, persons, personsQuery.isPending, selectedPersonId]);

  const selectPerson = useCallback((personId: string) => {
    setSelectedPersonId(personId);
    writeStoredPersonId(personId);
  }, []);

  const refreshPersons = useCallback(async () => {
    await queryClient.invalidateQueries({
      queryKey: ['account', account?.id ?? 'none', 'persons'],
    });
  }, [queryClient, account?.id]);

  const login = useCallback(
    async (username: string, password: string) => {
      setSessionError(null);
      const res = await loginLocal(username.trim(), password);
      queryClient.clear();
      setAuthToken(res.access_token);
      writeStoredToken(res.access_token);
      writeStoredPersonId(null);
      setSelectedPersonId(null);
      setTokenState(res.access_token);
      setAccount(res.account);
    },
    [queryClient],
  );

  const logout = useCallback(async () => {
    try {
      if (token) {
        await logoutLocal();
      }
    } catch {
      // Even if network is unavailable, clear client state and query cache immediately
    } finally {
      clearAllCaptureMemories();
      setSessionError(null);
      resetLocalSession();
    }
  }, [token, resetLocalSession]);

  const selectedPerson = useMemo(
    () => persons.find((p) => p.id === selectedPersonId) ?? null,
    [persons, selectedPersonId],
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      token,
      account,
      isAuthenticated: Boolean(token && account),
      isRestoring,
      sessionError,
      persons,
      personsLoading: personsQuery.isPending,
      personsError: personsQuery.error instanceof ApiError ? personsQuery.error : null,
      selectedPersonId,
      selectedPerson,
      selectPerson,
      refreshPersons,
      login,
      logout,
    }),
    [
      token,
      account,
      isRestoring,
      sessionError,
      persons,
      personsQuery.isPending,
      personsQuery.error,
      selectedPersonId,
      selectedPerson,
      selectPerson,
      refreshPersons,
      login,
      logout,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return ctx;
}
