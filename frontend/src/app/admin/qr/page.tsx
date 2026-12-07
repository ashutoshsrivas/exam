'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ExternalLink, Eye, EyeOff, KeyRound, Loader2, Plus, QrCode, Rows3, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import type { QrDataset } from '@/lib/qr';
import { publicQrUrl } from '@/lib/qr';

export default function QrListPage() {
  const [datasets, setDatasets] = useState<QrDataset[] | null>(null);
  const [message, setMessage] = useState<{ text: string; type: 'success' | 'error' } | null>(null);

  async function load() {
    try {
      const d = await api<{ datasets: QrDataset[] }>('/api/qr');
      setDatasets(d.datasets);
    } catch (e) {
      setMessage({ text: (e as Error).message, type: 'error' });
      setDatasets([]);
    }
  }
  useEffect(() => { load(); }, []);

  async function remove(d: QrDataset) {
    if (!confirm(`Delete "${d.title}"? The QR code will stop working and its ${d.row_count ?? 0} rows are removed. This cannot be undone.`)) return;
    try {
      await api(`/api/qr/${d.id}`, { method: 'DELETE' });
      setMessage({ text: 'QR deleted.', type: 'success' });
      await load();
    } catch (e) { setMessage({ text: (e as Error).message, type: 'error' }); }
  }

  return (
    <>
      {message && <Alert variant={message.type === 'success' ? 'success' : 'destructive'}>{message.text}</Alert>}

      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-3xl font-semibold tracking-tight">QR lookups</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Upload a sheet, pick the columns people can search by, and print the code.
          </p>
        </div>
        <Button asChild><Link href="/admin/qr/new"><Plus className="h-4 w-4" /> New QR</Link></Button>
      </header>

      {datasets === null ? (
        <div className="grid place-items-center py-16 text-muted-foreground">
          <Loader2 className="h-5 w-5 animate-spin" />
        </div>
      ) : datasets.length === 0 ? (
        <Card>
          <CardContent className="grid place-items-center gap-3 p-12 text-center">
            <div className="grid h-12 w-12 place-items-center rounded-xl bg-secondary text-muted-foreground">
              <QrCode className="h-6 w-6" />
            </div>
            <div>
              <p className="font-medium">No QR lookups yet</p>
              <p className="text-sm text-muted-foreground">
                Create one from any Excel or CSV sheet — seating lists, room allotments, roll numbers.
              </p>
            </div>
            <Button asChild className="mt-1"><Link href="/admin/qr/new"><Plus className="h-4 w-4" /> New QR</Link></Button>
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {datasets.map((d) => (
            <Card key={d.id} className="surface surface-hover">
              <CardContent className="p-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <Link href={`/admin/qr/${d.id}`} className="font-display text-lg font-semibold hover:text-primary">
                      {d.title}
                    </Link>
                    {d.description && <p className="truncate text-sm text-muted-foreground">{d.description}</p>}
                  </div>
                  <div className="flex shrink-0 gap-1.5">
                    {d.published
                      ? <Badge variant="success">Active</Badge>
                      : <Badge variant="destructive">Paused</Badge>}
                  </div>
                </div>

                <div className="mt-4 flex flex-wrap gap-1.5 text-xs">
                  <Badge variant="secondary"><Rows3 className="h-3 w-3" /> {d.row_count ?? 0} rows</Badge>
                  <Badge variant="secondary"><KeyRound className="h-3 w-3" /> {d.key_cols.join(', ')}</Badge>
                  {d.hidden_cols.length > 0 && (
                    <Badge variant="secondary"><EyeOff className="h-3 w-3" /> {d.hidden_cols.length} hidden</Badge>
                  )}
                  <Badge variant="secondary">
                    {d.requires_login ? <><Eye className="h-3 w-3" /> Login required</> : <><Eye className="h-3 w-3" /> Open to anyone</>}
                  </Badge>
                </div>

                <div className="mt-5 flex items-center justify-between gap-2">
                  <a
                    href={publicQrUrl(d.token)}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 text-xs text-muted-foreground underline-offset-2 hover:text-primary hover:underline"
                  >
                    <ExternalLink className="h-3.5 w-3.5" /> Open scan page
                  </a>
                  <div className="flex gap-1.5">
                    <Button asChild variant="outline" size="sm"><Link href={`/admin/qr/${d.id}`}>Manage</Link></Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => remove(d)}
                      className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                      title="Delete"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </>
  );
}
