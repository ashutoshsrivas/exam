'use client';

import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { AlertCircle, GraduationCap, Loader2, Lock, MapPin, QrCode, Search } from 'lucide-react';
import { api, getToken } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { deviceId, formatDistance, getPosition } from '@/lib/qr';

// The page a QR code leads to. It lives outside both route groups: no AuthProvider,
// no Shell, no nav — a phone camera opens it cold, and for an open dataset the
// visitor has no account at all.

type Meta = {
  title: string; description: string | null; key_cols: string[]; requires_login: number;
  track_location: number; track_device: number; require_location: number;
  ref_label: string | null; radius_m: number | null;
};
type Field = { label: string; value: string };
type Match = { matched_on: string; fields: Field[] };
type LookupResult = { matches: Match[]; distance_m?: number | null; ref_label?: string | null };

const ORG = process.env.NEXT_PUBLIC_ORG_NAME || 'Graphic Era University';

export default function ScanPage() {
  const params = useParams<{ token: string }>();
  const token = params?.token;

  const [meta, setMeta] = useState<Meta | null>(null);
  const [fatal, setFatal] = useState('');
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [matches, setMatches] = useState<Match[] | null>(null);
  const [distance, setDistance] = useState<number | null>(null);
  const [locating, setLocating] = useState(false);

  useEffect(() => {
    if (!token) return;
    api<Meta>(`/api/qr/public/${token}`)
      .then(setMeta)
      .catch((e) => setFatal((e as Error).message));
  }, [token]);

  const search = useCallback(async (e: React.FormEvent) => {
    e.preventDefault();
    if (!value.trim() || !meta) return;
    setBusy(true);
    setError('');
    setMatches(null);
    setDistance(null);
    try {
      // The browser only prompts for location when this QR asks for it, and the
      // prompt comes after a deliberate tap, not on page load.
      let lat: number | undefined;
      let lng: number | undefined;
      let accuracy: number | undefined;
      if (meta.track_location) {
        setLocating(true);
        const pos = await getPosition();
        setLocating(false);
        if (pos) {
          lat = pos.coords.latitude;
          lng = pos.coords.longitude;
          accuracy = pos.coords.accuracy;
        }
      }
      const r = await api<LookupResult>(`/api/qr/public/${token}/lookup`, {
        method: 'POST',
        body: JSON.stringify({
          value,
          lat, lng, accuracy,
          device_id: meta.track_device ? deviceId() : undefined,
        }),
      });
      setMatches(r.matches);
      setDistance(r.distance_m ?? null);
    } catch (err) {
      setError((err as Error).message);
    } finally { setBusy(false); setLocating(false); }
  }, [token, value, meta]);

  const needsLogin = !!meta?.requires_login && !getToken();

  return (
    <main className="min-h-screen bg-gradient-to-b from-secondary/60 to-background px-4 py-8">
      <div className="mx-auto w-full max-w-lg space-y-5">
        <div className="flex items-center justify-center gap-2 text-muted-foreground">
          <GraduationCap className="h-5 w-5" />
          <span className="text-sm font-medium">{ORG}</span>
        </div>

        {fatal ? (
          <div className="rounded-2xl border bg-card p-8 text-center shadow-sm">
            <div className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-destructive/10 text-destructive">
              <AlertCircle className="h-6 w-6" />
            </div>
            <h1 className="mt-4 font-display text-lg font-semibold">{fatal}</h1>
            <p className="mt-1 text-sm text-muted-foreground">Check with the examination cell if you think this is wrong.</p>
          </div>
        ) : !meta ? (
          <div className="grid place-items-center py-20 text-muted-foreground"><Loader2 className="h-6 w-6 animate-spin" /></div>
        ) : (
          <>
            <div className="rounded-2xl border bg-card p-6 shadow-sm">
              <div className="flex items-start gap-3">
                <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
                  <QrCode className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <h1 className="font-display text-xl font-semibold tracking-tight">{meta.title}</h1>
                  <p className="text-sm text-muted-foreground">
                    {meta.description || `Enter your ${meta.key_cols.join(' or ')} to see your details.`}
                  </p>
                </div>
              </div>

              {needsLogin ? (
                <div className="mt-5 rounded-xl border border-amber-200 bg-amber-50 p-4 text-center">
                  <Lock className="mx-auto h-5 w-5 text-amber-700" />
                  <p className="mt-2 text-sm text-amber-900">This information is for portal users. Please sign in first.</p>
                  <Button asChild className="mt-3 w-full">
                    <a href={`/login?next=/q/${token}`}>Sign in to continue</a>
                  </Button>
                </div>
              ) : (
                <form onSubmit={search} className="mt-5 space-y-3">
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      value={value}
                      onChange={(e) => setValue(e.target.value)}
                      placeholder={meta.key_cols[0] ? `Your ${meta.key_cols[0]}` : 'Enter your value'}
                      className="h-12 pl-9 text-base"
                      autoFocus
                      autoComplete="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      enterKeyHint="search"
                      aria-label={`Enter your ${meta.key_cols.join(' or ')}`}
                    />
                  </div>
                  <Button type="submit" className="h-12 w-full text-base" disabled={busy || !value.trim()}>
                    {locating
                      ? <><Loader2 className="h-4 w-4 animate-spin" /> Checking your location…</>
                      : busy
                        ? <><Loader2 className="h-4 w-4 animate-spin" /> Searching…</>
                        : <>Show my details</>}
                  </Button>
                  {meta.key_cols.length > 1 && (
                    <p className="text-center text-xs text-muted-foreground">
                      You can use any of: {meta.key_cols.join(', ')}
                    </p>
                  )}
                  {/* Said plainly, before the browser's own permission prompt. */}
                  {!!meta.track_location && (
                    <p className="flex items-start gap-1.5 rounded-lg bg-secondary/60 p-2.5 text-xs text-muted-foreground">
                      <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>
                        Your location is recorded with this lookup
                        {meta.ref_label ? ` and compared with ${meta.ref_label}` : ''}
                        {meta.require_location ? '. It is required here.' : '. You can decline.'}
                      </span>
                    </p>
                  )}
                </form>
              )}
            </div>

            {error && (
              <div className="flex items-start gap-3 rounded-2xl border border-destructive/20 bg-destructive/5 p-4 text-sm text-destructive">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {matches && matches.length > 0 && distance !== null && (
              <div className="flex items-center gap-3 rounded-2xl border bg-card p-4 shadow-sm">
                <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-info/10 text-info">
                  <MapPin className="h-4 w-4" />
                </div>
                <div className="min-w-0 text-sm">
                  <p className="font-medium">{formatDistance(distance)} away</p>
                  <p className="text-xs text-muted-foreground">
                    from {meta.ref_label || 'the recorded location'}
                    {meta.radius_m ? ` · within the ${formatDistance(meta.radius_m)} limit` : ''}
                  </p>
                </div>
              </div>
            )}

            {matches?.map((m, i) => (
              <div key={i} className="overflow-hidden rounded-2xl border bg-card shadow-sm">
                <div className="border-b bg-secondary/50 px-5 py-3">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Matched on {m.matched_on}
                  </p>
                </div>
                <dl className="divide-y">
                  {m.fields.map((f) => (
                    <div key={f.label} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-5 py-3">
                      <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{f.label}</dt>
                      <dd className="min-w-0 flex-1 text-right font-medium text-foreground sm:text-[15px]">
                        {f.value || <span className="text-muted-foreground">—</span>}
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>
            ))}

            {matches && matches.length > 1 && (
              <p className="text-center text-xs text-muted-foreground">
                {matches.length} records matched that value.
              </p>
            )}
          </>
        )}

        <p className="pb-6 text-center text-xs text-muted-foreground">
          © {new Date().getFullYear()} {ORG}
        </p>
      </div>
    </main>
  );
}
