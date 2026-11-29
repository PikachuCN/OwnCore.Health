import { Loader2 } from 'lucide-react';
import { AppShell } from '@/components/AppShell';
import { LoginView } from '@/components/LoginView';
import { AuthProvider, useAuth } from '@/lib/auth';

function RootRouter() {
  const { isAuthenticated, isRestoring } = useAuth();

  if (isRestoring) {
    return (
      <div className="relative flex min-h-screen flex-col items-center justify-center overflow-hidden bg-background px-6 text-foreground">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-80"
          style={{
            background:
              'radial-gradient(circle at 28% 24%, rgba(140, 130, 214, 0.14), transparent 46%), radial-gradient(circle at 72% 76%, rgba(238, 138, 91, 0.12), transparent 48%)',
          }}
        />
        <div className="surface-card relative flex flex-col items-center gap-3.5 rounded-[26px] border border-border bg-card/95 px-8 py-7 backdrop-blur-xs">
          <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-primary text-primary-foreground shadow-[0_8px_20px_-8px_rgba(35,30,48,0.45)]">
            <svg
              viewBox="0 0 24 24"
              className="h-5 w-5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <rect x="3.5" y="3.5" width="17" height="17" rx="5.5" />
              <path d="M12 8v8M8 12h8" />
            </svg>
          </div>
          <div className="text-center">
            <p className="text-sm font-semibold tracking-tight text-foreground">
              OwnCore.Health
            </p>
            <div className="mt-1.5 flex items-center justify-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-accent-lavender stroke-[1.75]" />
              <span>正在恢复本地加密会话...</span>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return isAuthenticated ? <AppShell /> : <LoginView />;
}

export function App() {
  return (
    <AuthProvider>
      <RootRouter />
    </AuthProvider>
  );
}
