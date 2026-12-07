'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Eye, EyeOff, FileSpreadsheet, KeyRound, Loader2, Lock, UploadCloud, Users } from 'lucide-react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { cn } from '@/lib/utils';
import { parseSheet, uploadRows, type QrDataset, type SheetRow } from '@/lib/qr';

const PREVIEW_ROWS = 8;

export default function NewQrPage() {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement | null>(null);

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [requiresLogin, setRequiresLogin] = useState(false);

  const [fileName, setFileName] = useState('');
  const [columns, setColumns] = useState<string[]>([]);
  const [rows, setRows] = useState<SheetRow[]>([]);
  const [keyCols, setKeyCols] = useState<string[]>([]);
  const [hiddenCols, setHiddenCols] = useState<string[]>([]);

  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [message, setMessage] = useState<{ text: string; type: 'error' | 'info' } | null>(null);

  async function onFile(file?: File | null) {
    if (!file) return;
    setMessage(null);
    try {
      const { columns: cols, rows: parsed } = await parseSheet(file);
      setFileName(file.name);
      setColumns(cols);
      setRows(parsed);
      // A first guess the admin can override: the left-most column is usually the
      // roll number / ID people will type.
      setKeyCols(cols.length ? [cols[0]] : []);
      setHiddenCols([]);
      if (!title) setTitle(file.name.replace(/\.(xlsx|xls|csv)$/i, ''));
    } catch (e) {
      setMessage({ text: (e as Error).message, type: 'error' });
    }
  }

  function toggleKey(col: string) {
    setKeyCols((cur) => (cur.includes(col) ? cur.filter((c) => c !== col) : [...cur, col]));
    // A key is typed in and echoed back on a match, so it can never be hidden.
    setHiddenCols((cur) => cur.filter((c) => c !== col));
  }
  function toggleHidden(col: string) {
    if (keyCols.includes(col)) return;
    setHiddenCols((cur) => (cur.includes(col) ? cur.filter((c) => c !== col) : [...cur, col]));
  }

  async function create() {
    setBusy(true);
    setMessage(null);
    try {
      const { dataset } = await api<{ dataset: QrDataset }>('/api/qr', {
        method: 'POST',
        body: JSON.stringify({
          title: title.trim(),
          description: description.trim() || null,
          col_names: columns,
          key_cols: keyCols,
          hidden_cols: hiddenCols,
          requires_login: requiresLogin,
        }),
      });
      setProgress({ done: 0, total: rows.length });
      await uploadRows(dataset.id, rows, (done, total) => setProgress({ done, total }));
      router.push(`/admin/qr/${dataset.id}?created=1`);
    } catch (e) {
      setMessage({ text: (e as Error).message, type: 'error' });
      setBusy(false);
      setProgress(null);
    }
  }

  const canCreate = !!title.trim() && columns.length > 0 && rows.length > 0 && keyCols.length > 0 && !busy;
  const visibleCount = columns.length - hiddenCols.length;

  return (
    <>
      <header>
        <Button asChild variant="ghost" size="sm" className="-ml-3 mb-1 text-muted-foreground">
          <Link href="/admin/qr"><ArrowLeft className="h-4 w-4" /> All QR lookups</Link>
        </Button>
        <h1 className="font-display text-2xl font-semibold tracking-tight">New QR lookup</h1>
        <p className="text-sm text-muted-foreground">
          Upload a sheet, choose what people can search by, and what they should not see.
        </p>
      </header>

      {message && <Alert variant={message.type === 'error' ? 'destructive' : 'info'}>{message.text}</Alert>}

      {/* Step 1 — the sheet */}
      <Card>
        <CardContent className="p-5">
          <div className="mb-3 flex items-center gap-2">
            <span className="grid h-6 w-6 place-items-center rounded-full bg-primary/10 text-xs font-semibold text-primary">1</span>
            <h2 className="font-display font-semibold">Upload the data</h2>
          </div>
          <input
            ref={fileRef}
            type="file"
            accept=".xlsx,.xls,.csv"
            className="hidden"
            onChange={(e) => onFile(e.target.files?.[0])}
          />
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="flex w-full flex-col items-center gap-2 rounded-xl border border-dashed p-8 text-center transition-colors hover:border-primary/40 hover:bg-accent"
          >
            <UploadCloud className="h-7 w-7 text-muted-foreground" />
            <span className="text-sm font-medium">{fileName || 'Choose an Excel or CSV file'}</span>
            <span className="text-xs text-muted-foreground">
              {rows.length
                ? `${rows.length} rows · ${columns.length} columns detected`
                : 'The first row is used as the column headings'}
            </span>
          </button>
        </CardContent>
      </Card>

      {columns.length > 0 && (
        <>
          {/* Step 2 — columns */}
          <Card>
            <CardContent className="p-5">
              <div className="mb-1 flex items-center gap-2">
                <span className="grid h-6 w-6 place-items-center rounded-full bg-primary/10 text-xs font-semibold text-primary">2</span>
                <h2 className="font-display font-semibold">Choose the columns</h2>
              </div>
              <p className="mb-4 text-sm text-muted-foreground">
                <KeyRound className="mr-1 inline h-3.5 w-3.5" /> <strong>Key</strong> columns are what someone can type in to find their row.{' '}
                <EyeOff className="ml-2 mr-1 inline h-3.5 w-3.5" /> <strong>Hidden</strong> columns are never shown after a scan.
              </p>

              <div className="overflow-x-auto rounded-lg border">
                <Table>
                  <TableHeader>
                    <TableRow className="bg-secondary/50 hover:bg-secondary/50">
                      <TableHead className="w-[40%]">Column</TableHead>
                      <TableHead>Sample value</TableHead>
                      <TableHead className="w-44 text-right">Use as</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {columns.map((col) => {
                      const isKey = keyCols.includes(col);
                      const isHidden = hiddenCols.includes(col);
                      return (
                        <TableRow key={col} className={cn(isHidden && 'opacity-60')}>
                          <TableCell className="font-medium">{col}</TableCell>
                          <TableCell className="max-w-[220px] truncate text-muted-foreground">
                            {rows.find((r) => r[col])?.[col] || <span className="italic">empty</span>}
                          </TableCell>
                          <TableCell>
                            <div className="flex justify-end gap-1.5">
                              <Button
                                type="button"
                                size="sm"
                                variant={isKey ? 'default' : 'outline'}
                                onClick={() => toggleKey(col)}
                                title="People can type this value to find the row"
                              >
                                <KeyRound className="h-3.5 w-3.5" /> Key
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant={isHidden ? 'default' : 'outline'}
                                onClick={() => toggleHidden(col)}
                                disabled={isKey}
                                title={isKey ? 'A key column is always shown' : 'Never show this after a scan'}
                              >
                                {isHidden ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />} Hide
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>

              <div className="mt-3 flex flex-wrap gap-1.5 text-xs">
                <Badge variant="secondary"><KeyRound className="h-3 w-3" /> {keyCols.length || 'no'} key column{keyCols.length === 1 ? '' : 's'}</Badge>
                <Badge variant="secondary"><Eye className="h-3 w-3" /> {visibleCount} shown on scan</Badge>
                {hiddenCols.length > 0 && <Badge variant="secondary"><EyeOff className="h-3 w-3" /> {hiddenCols.length} hidden</Badge>}
              </div>
              {keyCols.length === 0 && (
                <p className="mt-2 text-xs text-destructive">Pick at least one key column — that is what people type in.</p>
              )}
            </CardContent>
          </Card>

          {/* Preview */}
          <Card>
            <CardContent className="p-5">
              <h2 className="mb-3 font-display font-semibold">
                Detected rows <span className="text-sm font-normal text-muted-foreground">· first {Math.min(PREVIEW_ROWS, rows.length)} of {rows.length}</span>
              </h2>
              <div className="overflow-x-auto rounded-lg border">
                <Table>
                  <TableHeader>
                    <TableRow className="bg-secondary/50 hover:bg-secondary/50">
                      {columns.map((c) => (
                        <TableHead key={c} className="whitespace-nowrap">
                          <span className={cn(hiddenCols.includes(c) && 'line-through opacity-60')}>{c}</span>
                          {keyCols.includes(c) && <KeyRound className="ml-1 inline h-3 w-3 text-primary" />}
                        </TableHead>
                      ))}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.slice(0, PREVIEW_ROWS).map((r, i) => (
                      <TableRow key={i}>
                        {columns.map((c) => (
                          <TableCell key={c} className={cn('whitespace-nowrap', hiddenCols.includes(c) && 'opacity-50')}>
                            {r[c]}
                          </TableCell>
                        ))}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>

          {/* Step 3 — details + access */}
          <Card>
            <CardContent className="space-y-4 p-5">
              <div className="flex items-center gap-2">
                <span className="grid h-6 w-6 place-items-center rounded-full bg-primary/10 text-xs font-semibold text-primary">3</span>
                <h2 className="font-display font-semibold">Name it and set access</h2>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="qr-title">Title *</Label>
                  <Input id="qr-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Mid term seating plan" />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="qr-desc">Note shown on the scan page</Label>
                  <Input id="qr-desc" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Enter your roll number" />
                </div>
              </div>

              <div className="grid gap-2 sm:grid-cols-2">
                {[
                  { v: false, icon: Users, label: 'Anyone who scans', hint: 'No login. Best for printed notices.' },
                  { v: true, icon: Lock, label: 'Portal users only', hint: 'Scanner must sign in first.' },
                ].map(({ v, icon: Icon, label, hint }) => (
                  <button
                    key={String(v)}
                    type="button"
                    onClick={() => setRequiresLogin(v)}
                    className={cn(
                      'flex items-start gap-3 rounded-xl border p-4 text-left transition-colors',
                      requiresLogin === v ? 'border-primary bg-primary/5 ring-1 ring-primary' : 'hover:bg-accent',
                    )}
                  >
                    <Icon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                    <span>
                      <span className="block text-sm font-medium">{label}</span>
                      <span className="block text-xs text-muted-foreground">{hint}</span>
                    </span>
                  </button>
                ))}
              </div>
            </CardContent>
          </Card>

          <div className="flex items-center justify-end gap-3">
            {progress && (
              <span className="text-sm text-muted-foreground">
                Uploading {progress.done} / {progress.total} rows…
              </span>
            )}
            <Button onClick={create} disabled={!canCreate}>
              {busy ? <><Loader2 className="h-4 w-4 animate-spin" /> Creating…</> : <><FileSpreadsheet className="h-4 w-4" /> Create QR</>}
            </Button>
          </div>
        </>
      )}
    </>
  );
}
