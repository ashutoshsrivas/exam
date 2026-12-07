'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { GraduationCap, ShieldCheck, ArrowRight, Loader2 } from 'lucide-react';
import { api, setAuth, AuthUser } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Alert } from '@/components/ui/alert';

// Set NEXT_PUBLIC_ORG_NAME / NEXT_PUBLIC_ORG_UNIT in .env.local to match the
// institution. These appear on the sign-in screen, which is the only page an
// unauthenticated visitor ever sees.
const ORG = process.env.NEXT_PUBLIC_ORG_NAME || 'Graphic Era University';
const UNIT = process.env.NEXT_PUBLIC_ORG_UNIT || 'Examination Cell';

export default function LoginPage() {
  const router = useRouter();
  // A scan page that needs a login sends people here with ?next=/q/<token>.
  // Only a path on this site is accepted — never an absolute URL. Read straight
  // from the URL rather than useSearchParams(): this page is prerendered, and
  // that hook opts it out of static generation unless it sits under <Suspense>.
  const [nextPath, setNextPath] = useState('');
  useEffect(() => {
    const raw = new URLSearchParams(window.location.search).get('next') || '';
    setNextPath(/^\/[^/\\]/.test(raw) ? raw : '');
  }, []);
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const data = await api<{ token: string; user: AuthUser }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ identifier, password }),
      });
      setAuth(data.token, data.user);
      if (nextPath) router.replace(nextPath);
      else if (String(data.user.role).toLowerCase() === 'admin') router.replace('/admin/dashboard');
      else router.replace('/dashboard');
    } catch (e) {
      setError((e as Error).message);
      setLoading(false);
    }
  }

  return (
    <div className="grid min-h-screen md:grid-cols-2">
      {/* Institution panel — identity, not a product pitch. Nothing here should
          describe what the system can do: the only people who should reach it
          are staff who already have an account. */}
      <aside className="relative hidden flex-col justify-between overflow-hidden p-10 text-white md:flex grain">
        <div className="relative z-10 flex items-center gap-3 animate-fade-up">
          <div className="grid h-11 w-11 place-items-center rounded-xl bg-white/10 backdrop-blur ring-1 ring-white/20">
            <GraduationCap className="h-6 w-6" />
          </div>
          <div>
            <div className="font-display text-xl font-bold tracking-tight">{ORG}</div>
            <div className="text-xs text-white/70">{UNIT}</div>
          </div>
        </div>

        <div className="relative z-10 space-y-5 animate-fade-up" style={{ animationDelay: '120ms' }}>
          <h1 className="font-display text-4xl font-bold leading-tight tracking-tight">
            Examination Duty<br />Portal
          </h1>
          <div className="flex max-w-md items-start gap-3 rounded-lg border border-white/15 bg-white/5 p-4 backdrop-blur">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-white/70" />
            <p className="text-sm text-white/70">
              Accounts are issued by the {UNIT}. There is no public registration —
              if you need access, contact the office directly.
            </p>
          </div>
        </div>

        <div className="relative z-10 text-xs text-white/50">
          © {new Date().getFullYear()} {ORG} · Authorised use only
        </div>
      </aside>

      {/* Form */}
      <main className="flex items-center justify-center p-6 md:p-10">
        <div className="w-full max-w-sm animate-fade-up">
          <div className="mb-8 flex items-center gap-3 md:hidden">
            <div className="grid h-10 w-10 place-items-center rounded-xl bg-primary text-primary-foreground">
              <GraduationCap className="h-5 w-5" />
            </div>
            <div>
              <div className="font-display text-base font-semibold leading-tight">{ORG}</div>
              <div className="text-xs text-muted-foreground">Examination Duty Portal</div>
            </div>
          </div>

          <div className="mb-8">
            <h2 className="font-display text-2xl font-semibold tracking-tight">Staff sign in</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Use the employee ID or email registered with the {UNIT}.
            </p>
          </div>

          <form onSubmit={onSubmit} className="space-y-4">
            {error && <Alert variant="destructive">{error}</Alert>}
            <div className="space-y-1.5">
              <Label htmlFor="identifier">Employee ID or email</Label>
              <Input
                id="identifier"
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                required
                autoFocus
                autoComplete="username"
                placeholder="E12345"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="password">Password</Label>
              <Input
                id="password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                autoComplete="current-password"
                placeholder="••••••••"
              />
            </div>
            <Button type="submit" className="group w-full" size="lg" disabled={loading}>
              {loading ? (
                <><Loader2 className="h-4 w-4 animate-spin" /> Signing in…</>
              ) : (
                <>Sign in <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" /></>
              )}
            </Button>
          </form>

          <p className="mt-8 text-center text-xs text-muted-foreground md:hidden">
            © {new Date().getFullYear()} {ORG}
          </p>
        </div>
      </main>
    </div>
  );
}
