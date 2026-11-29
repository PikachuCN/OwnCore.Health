import { Loader2, ShieldCheck } from 'lucide-react';
import { AppShell } from '@/components/AppShell';
import { LoginView } from '@/components/LoginView';
import { AuthProvider, useAuth } from '@/lib/auth';

function RootRouter() {
  const { isAuthenticated, isRestoring } = useAuth();

  if (isRestoring) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-background text-foreground">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary text-primary-foreground">
          <ShieldCheck className="h-5 w-5 stroke-[1.75]" />
        </div>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
          <span>正在恢复本地加密会话...</span>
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
