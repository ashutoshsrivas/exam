'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import {
  ArrowLeft, Check, ChevronLeft, ChevronRight, Copy, Crosshair, Download, ExternalLink,
  Eye, EyeOff, History, KeyRound, Loader2, Lock, MapPin, Pencil, Plus, Printer,
  RefreshCw, Save, Search, Smartphone, Trash2, Upload, Users,
} from 'lucide-react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import {
  formatDistance, getPosition, parseSheet, publicQrUrl, uploadRows,
  type QrDataset, type QrScan, type QrScanSummary, type SheetRow,
} from '@/lib/qr';

type Row = { id: number; data: Record<string, string> };
type Detail = { dataset: QrDataset; rows: Row[]; matching?: number };
/** A sheet parsed and waiting for the admin to confirm it replaces the old data. */
type Incoming = { name: string; columns: string[]; rows: SheetRow[]; keys: string[]; hidden: string[] };

const PAGE = 50;
type ScanLog = { summary: QrScanSummary; scans: QrScan[] };

/** A lat/lng as the form holds it: text, so a half-typed value is not a number yet. */
const asText = (n: number | null) => (n === null || n === undefined ? '' : String(n));
const asNum = (t: string) => { const v = Number(t.trim()); return t.trim() === '' || !Number.isFinite(v) ? null : v; };

export default function QrDetailPage() {
  const params = useParams<{ id: string }>();
  const id = Number(params?.id);
  const justCreated = useSearchParams()?.get('created') === '1';

  const [data, setData] = useState<Detail | null>(null);
  const [message, setMessage] = useState<{ text: string; type: 'success' | 'error' | 'info' } | null>(
    justCreated ? { text: 'QR created. Download the code below and put it where people will scan it.', type: 'success' } : null,
  );
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [qrPng, setQrPng] = useState('');

  // local, unsaved edits
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [keyCols, setKeyCols] = useState<string[]>([]);
  const [hiddenCols, setHiddenCols] = useState<string[]>([]);
  const [requiresLogin, setRequiresLogin] = useState(false);
  const [published, setPublished] = useState(true);
  const [trackLocation, setTrackLocation] = useState(false);
  const [trackDevice, setTrackDevice] = useState(false);
  const [requireLocation, setRequireLocation] = useState(false);
  const [refLat, setRefLat] = useState('');
  const [refLng, setRefLng] = useState('');
  const [refLabel, setRefLabel] = useState('');
  const [radius, setRadius] = useState('');
  const [locating, setLocating] = useState(false);

  const [log, setLog] = useState<ScanLog | null>(null);
  const [logBusy, setLogBusy] = useState(false);

  // The data table is paged and searched on the server: a QR can hold 20,000
  // rows, which is far too many to filter in the browser.
  const [rows, setRows] = useState<Row[]>([]);
  const [matching, setMatching] = useState(0);
  const [rowCount, setRowCount] = useState(0);
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const [rowsBusy, setRowsBusy] = useState(false);

  // One row being added or edited. id === null means "new".
  const [draft, setDraft] = useState<{ id: number | null; data: Record<string, string> } | null>(null);
  const [draftBusy, setDraftBusy] = useState(false);

  // A replacement sheet, parsed and awaiting confirmation.
  const [incoming, setIncoming] = useState<Incoming | null>(null);
  const [uploading, setUploading] = useState<{ done: number; total: number } | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const printRef = useRef<HTMLDivElement | null>(null);

  const applyDataset = useCallback((d: QrDataset) => {
    setTitle(d.title);
    setDescription(d.description || '');
    setKeyCols(d.key_cols);
    setHiddenCols(d.hidden_cols);
    setRequiresLogin(!!d.requires_login);
    setPublished(!!d.published);
    setTrackLocation(!!d.track_location);
    setTrackDevice(!!d.track_device);
    setRequireLocation(!!d.require_location);
    setRefLat(asText(d.ref_lat));
    setRefLng(asText(d.ref_lng));
    setRefLabel(d.ref_label || '');
    setRadius(d.radius_m === null ? '' : String(d.radius_m));
  }, []);

  const loadLog = useCallback(async () => {
    setLogBusy(true);
    try {
      setLog(await api<ScanLog>(`/api/qr/${id}/scans?limit=200`));
    } catch (e) {
      setMessage({ text: (e as Error).message, type: 'error' });
    } finally { setLogBusy(false); }
  }, [id]);

  const loadRows = useCallback(async (q: string, off: number) => {
    setRowsBusy(true);
    try {
      const d = await api<Detail>(
        `/api/qr/${id}?limit=${PAGE}&offset=${off}&q=${encodeURIComponent(q)}`);
      setRows(d.rows);
      setMatching(d.matching ?? d.rows.length);
      setRowCount(d.dataset.row_count ?? d.rows.length);
    } catch (e) {
      setMessage({ text: (e as Error).message, type: 'error' });
    } finally { setRowsBusy(false); }
  }, [id]);

  const load = useCallback(async () => {
    try {
      // Rows come from loadRows, which owns the search and the paging — this
      // call only needs the dataset, so it asks for the smallest page.
      const d = await api<Detail>(`/api/qr/${id}?limit=1`);
      setData(d);
      applyDataset(d.dataset);
      setRowCount(d.dataset.row_count ?? 0);
      if (d.dataset.track_location || d.dataset.track_device) loadLog();
    } catch (e) {
      setMessage({ text: (e as Error).message, type: 'error' });
    }
  }, [id, applyDataset, loadLog]);

  useEffect(() => { if (id) load(); }, [id, load]);

  // Typing in the search box re-queries after a pause, and always from page one.
  useEffect(() => {
    if (!id) return;
    const t = setTimeout(() => { setOffset(0); loadRows(search, 0); }, 250);
    return () => clearTimeout(t);
  }, [id, search, loadRows]);

  const scanUrl = data ? publicQrUrl(data.dataset.token) : '';

  // Render the code client-side: it encodes nothing but the scan URL.
  useEffect(() => {
    if (!scanUrl) return;
    let cancelled = false;
    import('qrcode')
      .then((QR) => QR.toDataURL(scanUrl, { width: 1024, margin: 2, errorCorrectionLevel: 'M' }))
      .then((url) => { if (!cancelled) setQrPng(url); })
      .catch(() => setMessage({ text: 'Could not render the QR image.', type: 'error' }));
    return () => { cancelled = true; };
  }, [scanUrl]);

  const dirty = useMemo(() => {
    if (!data) return false;
    const d = data.dataset;
    return title !== d.title
      || description !== (d.description || '')
      || JSON.stringify(keyCols) !== JSON.stringify(d.key_cols)
      || JSON.stringify(hiddenCols) !== JSON.stringify(d.hidden_cols)
      || requiresLogin !== !!d.requires_login
      || published !== !!d.published
      || trackLocation !== !!d.track_location
      || trackDevice !== !!d.track_device
      || requireLocation !== !!d.require_location
      || refLat !== asText(d.ref_lat)
      || refLng !== asText(d.ref_lng)
      || refLabel !== (d.ref_label || '')
      || radius !== (d.radius_m === null ? '' : String(d.radius_m));
  }, [
    data, title, description, keyCols, hiddenCols, requiresLogin, published,
    trackLocation, trackDevice, requireLocation, refLat, refLng, refLabel, radius,
  ]);

  function toggleKey(col: string) {
    setKeyCols((cur) => (cur.includes(col) ? cur.filter((c) => c !== col) : [...cur, col]));
    setHiddenCols((cur) => cur.filter((c) => c !== col));
  }
  function toggleHidden(col: string) {
    if (keyCols.includes(col)) return;
    setHiddenCols((cur) => (cur.includes(col) ? cur.filter((c) => c !== col) : [...cur, col]));
  }

  async function save() {
    setSaving(true);
    setMessage(null);
    try {
      await api(`/api/qr/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          title: title.trim(),
          description: description.trim() || null,
          key_cols: keyCols,
          hidden_cols: hiddenCols,
          requires_login: requiresLogin,
          published,
          track_location: trackLocation,
          track_device: trackDevice,
          require_location: requireLocation,
          ref_lat: asNum(refLat),
          ref_lng: asNum(refLng),
          ref_label: refLabel.trim(),
          radius_m: asNum(radius),
        }),
      });
      setMessage({ text: 'Saved. The printed code keeps working — only what it shows has changed.', type: 'success' });
      await load();
    } catch (e) {
      setMessage({ text: (e as Error).message, type: 'error' });
    } finally { setSaving(false); }
  }

  function downloadPng() {
    const a = document.createElement('a');
    a.href = qrPng;
    a.download = `${(data?.dataset.title || 'qr').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '_')}_qr.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function printPoster() {
    const html = printRef.current?.innerHTML;
    if (!html) return;
    const w = window.open('', '_blank', 'width=820,height=1000');
    if (!w) return;
    w.document.write(`<!doctype html><html><head><title>${title}</title><style>
      body{font-family:system-ui,-apple-system,Segoe UI,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;text-align:center;color:#0f172a}
      .card{padding:48px}img{width:360px;height:360px}
      h1{font-size:28px;margin:24px 0 8px}p{color:#475569;margin:0 0 4px}
      .hint{margin-top:16px;font-size:14px}
    </style></head><body><div class="card">${html}</div></body></html>`);
    w.document.close();
    w.focus();
    setTimeout(() => w.print(), 250);
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(scanUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch { setMessage({ text: 'Could not copy — select the link and copy it manually.', type: 'info' }); }
  }

  // The reference point is usually "where I am standing right now" — the exam
  // hall — so capturing it from this browser beats typing coordinates.
  async function useHere() {
    setLocating(true);
    const pos = await getPosition();
    setLocating(false);
    if (!pos) {
      setMessage({ text: 'Could not read this device’s location. Allow location for this site, or type the coordinates.', type: 'error' });
      return;
    }
    setRefLat(pos.coords.latitude.toFixed(6));
    setRefLng(pos.coords.longitude.toFixed(6));
    setMessage({ text: `Picked up this device’s location (±${Math.round(pos.coords.accuracy)} m). Save to apply.`, type: 'info' });
  }

  async function clearLog() {
    if (!window.confirm('Delete every recorded scan for this QR? The data cannot be recovered.')) return;
    setLogBusy(true);
    try {
      const r = await api<{ deleted: number }>(`/api/qr/${id}/scans`, { method: 'DELETE' });
      setMessage({ text: `Cleared ${r.deleted} recorded scan${r.deleted === 1 ? '' : 's'}.`, type: 'success' });
      await loadLog();
    } catch (e) {
      setMessage({ text: (e as Error).message, type: 'error' });
    } finally { setLogBusy(false); }
  }

  // --- row editing ---------------------------------------------------------
  const blankRow = () => Object.fromEntries((data?.dataset.col_names || []).map((c) => [c, '']));

  async function saveDraft() {
    if (!draft) return;
    setDraftBusy(true);
    setMessage(null);
    try {
      if (draft.id === null) {
        // Appending reuses the bulk endpoint: same validation, same indexing.
        await api(`/api/qr/${id}/rows`, { method: 'POST', body: JSON.stringify({ rows: [draft.data] }) });
        setMessage({ text: 'Row added.', type: 'success' });
      } else {
        await api(`/api/qr/${id}/rows/${draft.id}`, { method: 'PATCH', body: JSON.stringify({ data: draft.data }) });
        setMessage({ text: 'Row updated. A scan finds the new values straight away.', type: 'success' });
      }
      setDraft(null);
      await Promise.all([load(), loadRows(search, offset)]);
    } catch (e) {
      setMessage({ text: (e as Error).message, type: 'error' });
    } finally { setDraftBusy(false); }
  }

  async function deleteRow(row: Row) {
    const first = data?.dataset.key_cols.map((c) => row.data[c]).filter(Boolean).join(' / ') || 'this row';
    if (!window.confirm(`Delete ${first}? It will no longer be found by a scan.`)) return;
    try {
      await api(`/api/qr/${id}/rows/${row.id}`, { method: 'DELETE' });
      setMessage({ text: 'Row deleted.', type: 'success' });
      await Promise.all([load(), loadRows(search, offset)]);
    } catch (e) {
      setMessage({ text: (e as Error).message, type: 'error' });
    }
  }

  async function deleteAllRows() {
    if (!window.confirm(
      `Delete all ${rowCount} rows from “${data?.dataset.title}”?\n\n`
      + 'The QR code, its link and all its settings stay exactly as they are, so you can upload a new sheet into it. '
      + 'The rows themselves cannot be recovered.',
    )) return;
    try {
      const r = await api<{ deleted: number }>(`/api/qr/${id}/rows`, { method: 'DELETE' });
      setMessage({ text: `Removed ${r.deleted} rows. The QR code still works — upload a sheet to fill it again.`, type: 'success' });
      setSearch('');
      setOffset(0);
      await Promise.all([load(), loadRows('', 0)]);
    } catch (e) {
      setMessage({ text: (e as Error).message, type: 'error' });
    }
  }

  // --- replacing the data wholesale ----------------------------------------
  async function pickFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';                       // so the same file can be picked twice
    if (!file || !data) return;
    setMessage(null);
    try {
      const { columns, rows: parsed } = await parseSheet(file);
      // Carry the old decisions across wherever the column still exists; a
      // column the new sheet does not have simply cannot stay a key.
      const keys = data.dataset.key_cols.filter((c) => columns.includes(c));
      const hidden = data.dataset.hidden_cols.filter((c) => columns.includes(c));
      setIncoming({ name: file.name, columns, rows: parsed, keys, hidden });
    } catch (err) {
      setMessage({ text: (err as Error).message, type: 'error' });
    }
  }

  function toggleIncomingKey(col: string) {
    setIncoming((cur) => cur && ({
      ...cur,
      keys: cur.keys.includes(col) ? cur.keys.filter((c) => c !== col) : [...cur.keys, col],
      hidden: cur.hidden.filter((c) => c !== col),
    }));
  }
  function toggleIncomingHidden(col: string) {
    setIncoming((cur) => cur && (cur.keys.includes(col) ? cur : {
      ...cur,
      hidden: cur.hidden.includes(col) ? cur.hidden.filter((c) => c !== col) : [...cur.hidden, col],
    }));
  }

  async function confirmReplace() {
    if (!incoming) return;
    setUploading({ done: 0, total: incoming.rows.length });
    setMessage(null);
    try {
      await uploadRows(id, incoming.rows, (done, total) => setUploading({ done, total }), {
        replace: true,
        shape: { col_names: incoming.columns, key_cols: incoming.keys, hidden_cols: incoming.hidden },
      });
      setIncoming(null);
      setSearch('');
      setOffset(0);
      setMessage({ text: `Replaced the data with ${incoming.rows.length} rows from ${incoming.name}. The QR code is unchanged — no need to reprint it.`, type: 'success' });
      await Promise.all([load(), loadRows('', 0)]);
    } catch (e) {
      setMessage({ text: (e as Error).message, type: 'error' });
    } finally { setUploading(null); }
  }

  if (!data) {
    return <div className="grid place-items-center py-20 text-muted-foreground"><Loader2 className="h-5 w-5 animate-spin" /></div>;
  }

  const { dataset } = data;
  const visibleCols = dataset.col_names.filter((c) => !hiddenCols.includes(c));

  return (
    <>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Button asChild variant="ghost" size="sm" className="-ml-3 mb-1 text-muted-foreground">
            <Link href="/admin/qr"><ArrowLeft className="h-4 w-4" /> All QR lookups</Link>
          </Button>
          <h1 className="font-display text-2xl font-semibold tracking-tight">{dataset.title}</h1>
          <p className="text-sm text-muted-foreground">
            {rowCount} rows · {dataset.col_names.length} columns
          </p>
        </div>
        <Button onClick={save} disabled={!dirty || saving}>
          {saving ? <><Loader2 className="h-4 w-4 animate-spin" /> Saving…</> : <><Save className="h-4 w-4" /> Save changes</>}
        </Button>
      </header>

      {message && (
        <Alert variant={message.type === 'success' ? 'success' : message.type === 'error' ? 'destructive' : 'info'}>
          {message.text}
        </Alert>
      )}

      <div className="grid gap-5 lg:grid-cols-3">
        {/* QR */}
        <Card className="lg:col-span-1">
          <CardContent className="flex flex-col items-center gap-4 p-6 text-center">
            <div ref={printRef}>
              {qrPng ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={qrPng} alt={`QR code for ${dataset.title}`} className="h-52 w-52 rounded-lg border bg-white p-2" />
              ) : (
                <div className="grid h-52 w-52 place-items-center rounded-lg border"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
              )}
              <h1 className="mt-3 font-display text-lg font-semibold">{dataset.title}</h1>
              {dataset.description && <p className="text-sm text-muted-foreground">{dataset.description}</p>}
              <p className="hint mt-1 text-xs text-muted-foreground">Scan and enter your {dataset.key_cols.join(' or ')}</p>
            </div>

            <div className="flex w-full flex-col gap-2">
              <Button onClick={downloadPng} disabled={!qrPng}><Download className="h-4 w-4" /> Download PNG</Button>
              <div className="grid grid-cols-2 gap-2">
                <Button variant="outline" onClick={printPoster} disabled={!qrPng}><Printer className="h-4 w-4" /> Print</Button>
                <Button variant="outline" onClick={copyLink}>
                  {copied ? <><Check className="h-4 w-4" /> Copied</> : <><Copy className="h-4 w-4" /> Copy link</>}
                </Button>
              </div>
              <a
                href={scanUrl}
                target="_blank"
                rel="noreferrer"
                className="mt-1 inline-flex items-center justify-center gap-1.5 break-all text-xs text-muted-foreground underline-offset-2 hover:text-primary hover:underline"
              >
                <ExternalLink className="h-3.5 w-3.5 shrink-0" /> {scanUrl}
              </a>
            </div>
          </CardContent>
        </Card>

        {/* Settings */}
        <Card className="lg:col-span-2">
          <CardContent className="space-y-5 p-6">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="t">Title</Label>
                <Input id="t" value={title} onChange={(e) => setTitle(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="d">Note shown on the scan page</Label>
                <Input id="d" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Enter your roll number" />
              </div>
            </div>

            <div className="grid gap-2 sm:grid-cols-2">
              {[
                { v: false, icon: Users, label: 'Anyone who scans', hint: 'No login required.' },
                { v: true, icon: Lock, label: 'Portal users only', hint: 'Scanner must sign in first.' },
              ].map(({ v, icon: Icon, label, hint }) => (
                <button
                  key={String(v)}
                  type="button"
                  onClick={() => setRequiresLogin(v)}
                  className={cn(
                    'flex items-start gap-3 rounded-xl border p-3 text-left transition-colors',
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

            <label className="flex cursor-pointer items-start gap-3 rounded-xl border p-3">
              <input
                type="checkbox"
                checked={published}
                onChange={(e) => setPublished(e.target.checked)}
                className="mt-1 h-4 w-4 accent-[hsl(var(--primary))]"
              />
              <span>
                <span className="block text-sm font-medium">QR code is active</span>
                <span className="block text-xs text-muted-foreground">
                  Turn this off to retire the code without deleting the data — scans then show “no longer active”.
                </span>
              </span>
            </label>

            <div>
              <h2 className="font-display text-sm font-semibold">Columns</h2>
              <p className="mb-3 text-xs text-muted-foreground">
                Keys are what people type in; hidden columns never leave the server on a scan.
              </p>
              <div className="flex flex-wrap gap-2">
                {dataset.col_names.map((col) => {
                  const isKey = keyCols.includes(col);
                  const isHidden = hiddenCols.includes(col);
                  return (
                    <span key={col} className={cn('inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-xs', isHidden && 'opacity-60')}>
                      <span className={cn('font-medium', isHidden && 'line-through')}>{col}</span>
                      <button
                        type="button"
                        onClick={() => toggleKey(col)}
                        title="Use as key"
                        className={cn('rounded p-0.5 hover:bg-accent', isKey && 'text-primary')}
                      >
                        <KeyRound className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleHidden(col)}
                        disabled={isKey}
                        title={isKey ? 'A key column is always shown' : 'Hide after a scan'}
                        className={cn('rounded p-0.5 hover:bg-accent disabled:opacity-40', isHidden && 'text-destructive')}
                      >
                        {isHidden ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                      </button>
                    </span>
                  );
                })}
              </div>
              <div className="mt-3 flex flex-wrap gap-1.5 text-xs">
                <Badge variant="secondary"><KeyRound className="h-3 w-3" /> {keyCols.join(', ') || 'none'}</Badge>
                <Badge variant="secondary"><Eye className="h-3 w-3" /> {visibleCols.length} shown</Badge>
                {hiddenCols.length > 0 && <Badge variant="secondary"><EyeOff className="h-3 w-3" /> {hiddenCols.join(', ')}</Badge>}
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Tracking */}
      <Card>
        <CardContent className="space-y-5 p-6">
          <div>
            <h2 className="font-display text-sm font-semibold">Location &amp; device tracking</h2>
            <p className="text-xs text-muted-foreground">
              Off by default. When on, the scan page tells the visitor plainly what is being recorded before the browser asks.
            </p>
          </div>

          <div className="grid gap-2 sm:grid-cols-2">
            <label className="flex cursor-pointer items-start gap-3 rounded-xl border p-3">
              <input
                type="checkbox"
                checked={trackLocation}
                onChange={(e) => setTrackLocation(e.target.checked)}
                className="mt-1 h-4 w-4 accent-[hsl(var(--primary))]"
              />
              <span>
                <span className="flex items-center gap-1.5 text-sm font-medium"><MapPin className="h-3.5 w-3.5" /> Record location</span>
                <span className="block text-xs text-muted-foreground">
                  Each lookup stores where the scanner was, and how far that is from the reference point below.
                </span>
              </span>
            </label>
            <label className="flex cursor-pointer items-start gap-3 rounded-xl border p-3">
              <input
                type="checkbox"
                checked={trackDevice}
                onChange={(e) => setTrackDevice(e.target.checked)}
                className="mt-1 h-4 w-4 accent-[hsl(var(--primary))]"
              />
              <span>
                <span className="flex items-center gap-1.5 text-sm font-medium"><Smartphone className="h-3.5 w-3.5" /> Count unique devices</span>
                <span className="block text-xs text-muted-foreground">
                  A random id kept in the scanner’s browser. It identifies a browser, not a person.
                </span>
              </span>
            </label>
          </div>

          {trackLocation && (
            <div className="space-y-4 rounded-xl border bg-secondary/30 p-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="rlabel">Reference point name</Label>
                  <Input id="rlabel" value={refLabel} onChange={(e) => setRefLabel(e.target.value)} placeholder="Exam hall, Block C" />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="rrad">Allowed distance (metres)</Label>
                  <Input
                    id="rrad"
                    type="number"
                    min={0}
                    value={radius}
                    onChange={(e) => setRadius(e.target.value)}
                    placeholder="Leave empty to only measure"
                  />
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
                <div className="space-y-1.5">
                  <Label htmlFor="rlat">Latitude</Label>
                  <Input id="rlat" value={refLat} onChange={(e) => setRefLat(e.target.value)} placeholder="30.274600" inputMode="decimal" />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="rlng">Longitude</Label>
                  <Input id="rlng" value={refLng} onChange={(e) => setRefLng(e.target.value)} placeholder="78.049300" inputMode="decimal" />
                </div>
                <Button type="button" variant="outline" onClick={useHere} disabled={locating}>
                  {locating
                    ? <><Loader2 className="h-4 w-4 animate-spin" /> Locating…</>
                    : <><Crosshair className="h-4 w-4" /> Use my location</>}
                </Button>
              </div>

              <label className="flex cursor-pointer items-start gap-3">
                <input
                  type="checkbox"
                  checked={requireLocation}
                  onChange={(e) => setRequireLocation(e.target.checked)}
                  className="mt-1 h-4 w-4 accent-[hsl(var(--primary))]"
                />
                <span>
                  <span className="block text-sm font-medium">Location is required</span>
                  <span className="block text-xs text-muted-foreground">
                    Someone who blocks location gets nothing back. With this off they still see their row, logged without a position.
                  </span>
                </span>
              </label>

              <p className="text-xs text-muted-foreground">
                {asNum(refLat) === null || asNum(refLng) === null
                  ? 'No reference point set yet — scans are logged with their position, but no distance is worked out.'
                  : asNum(radius) === null
                    ? 'Distance from the reference point is measured and logged, and nobody is turned away.'
                    : `Anyone further than ${formatDistance(asNum(radius))} from the reference point is refused.`}
              </p>
            </div>
          )}

          {(trackLocation || trackDevice) && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 font-display text-sm font-semibold">
                  <History className="h-4 w-4" /> Scan log
                </h3>
                <div className="flex gap-2">
                  <Button type="button" variant="outline" size="sm" onClick={loadLog} disabled={logBusy}>
                    {logBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />} Refresh
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={clearLog}
                    disabled={logBusy || !log?.scans.length}
                    className="text-destructive hover:text-destructive"
                  >
                    <Trash2 className="h-3.5 w-3.5" /> Clear log
                  </Button>
                </div>
              </div>

              {!log ? (
                <p className="text-sm text-muted-foreground">Loading…</p>
              ) : log.scans.length === 0 ? (
                <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
                  Nothing recorded yet. Scans show up here as they happen.
                </p>
              ) : (
                <>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {[
                      { label: 'Scans', value: String(log.summary.scans) },
                      { label: 'Found a row', value: String(log.summary.found) },
                      ...(trackDevice ? [{ label: 'Unique devices', value: String(log.summary.devices) }] : []),
                      ...(trackLocation ? [
                        { label: 'Out of range', value: String(log.summary.outside) },
                        { label: 'Nearest', value: formatDistance(log.summary.nearest_m) },
                        { label: 'Average', value: formatDistance(log.summary.average_m) },
                        { label: 'Farthest', value: formatDistance(log.summary.farthest_m) },
                      ] : []),
                    ].map((t) => (
                      <div key={t.label} className="rounded-xl border bg-card p-3">
                        <p className="text-[11px] uppercase tracking-wide text-muted-foreground">{t.label}</p>
                        <p className="font-display text-lg font-semibold">{t.value}</p>
                      </div>
                    ))}
                  </div>

                  <div className="overflow-x-auto rounded-xl border">
                    <Table>
                      <TableHeader>
                        <TableRow className="hover:bg-transparent">
                          <TableHead className="whitespace-nowrap">When</TableHead>
                          <TableHead className="whitespace-nowrap">Searched for</TableHead>
                          <TableHead className="whitespace-nowrap">Result</TableHead>
                          {trackLocation && <TableHead className="whitespace-nowrap">Distance</TableHead>}
                          {trackLocation && <TableHead className="whitespace-nowrap">Position</TableHead>}
                          {trackDevice && <TableHead className="whitespace-nowrap">Device</TableHead>}
                          <TableHead className="whitespace-nowrap">Signed in as</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {log.scans.map((sc) => (
                          <TableRow key={sc.id}>
                            <TableCell className="whitespace-nowrap text-xs">
                              {new Date(sc.scannedat).toLocaleString()}
                            </TableCell>
                            <TableCell className="whitespace-nowrap font-medium">{sc.key_value || '—'}</TableCell>
                            <TableCell className="whitespace-nowrap">
                              <Badge
                                variant={
                                  sc.result === 'found' ? 'success'
                                    : sc.result === 'outside' ? 'destructive'
                                      : 'secondary'
                                }
                              >
                                {sc.result === 'found' ? 'Found'
                                  : sc.result === 'not_found' ? 'No match'
                                    : sc.result === 'outside' ? 'Out of range'
                                      : 'No location'}
                              </Badge>
                            </TableCell>
                            {trackLocation && (
                              <TableCell className={cn('whitespace-nowrap', sc.outside_radius === 1 && 'text-destructive')}>
                                {formatDistance(sc.distance_m)}
                                {sc.accuracy_m !== null && (
                                  <span className="ml-1 text-xs text-muted-foreground">±{Math.round(sc.accuracy_m)} m</span>
                                )}
                              </TableCell>
                            )}
                            {trackLocation && (
                              <TableCell className="whitespace-nowrap text-xs">
                                {sc.lat === null || sc.lng === null ? (
                                  <span className="text-muted-foreground">—</span>
                                ) : (
                                  <a
                                    href={`https://www.google.com/maps?q=${sc.lat},${sc.lng}`}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="text-primary underline-offset-2 hover:underline"
                                  >
                                    {sc.lat.toFixed(5)}, {sc.lng.toFixed(5)}
                                  </a>
                                )}
                              </TableCell>
                            )}
                            {trackDevice && (
                              <TableCell className="whitespace-nowrap font-mono text-xs text-muted-foreground">
                                {sc.device_id ? sc.device_id.slice(0, 8) : '—'}
                              </TableCell>
                            )}
                            <TableCell className="whitespace-nowrap text-xs">
                              {sc.user_name || <span className="text-muted-foreground">—</span>}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                  <p className="text-xs text-muted-foreground">Showing the {log.scans.length} most recent scans.</p>
                </>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Data */}
      <Card className="overflow-hidden p-0">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b bg-secondary/40 px-5 py-3">
          <div className="flex items-center gap-2">
            <h2 className="font-display text-sm font-semibold">Data</h2>
            {rowsBusy && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
          </div>
          <div className="flex flex-1 flex-wrap items-center justify-end gap-2">
            <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search any cell"
                className="h-9 pl-8"
                autoComplete="off"
              />
            </div>
            <Button size="sm" variant="outline" onClick={() => setDraft({ id: null, data: blankRow() })}>
              <Plus className="h-3.5 w-3.5" /> Add row
            </Button>
            <Button size="sm" variant="outline" onClick={() => fileRef.current?.click()}>
              <Upload className="h-3.5 w-3.5" /> Replace data
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={deleteAllRows}
              disabled={!rowCount}
              className="text-destructive hover:text-destructive"
            >
              <Trash2 className="h-3.5 w-3.5" /> Delete all
            </Button>
            <input
              ref={fileRef}
              type="file"
              accept=".xlsx,.xls,.csv"
              onChange={pickFile}
              className="hidden"
            />
          </div>
        </div>

        {rowCount === 0 && !search ? (
          <div className="p-10 text-center">
            <p className="text-sm font-medium">This QR has no data in it.</p>
            <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
              The code itself still works — anyone scanning it is told there is no record. Upload a sheet or add rows by hand,
              and it starts answering again without being reprinted.
            </p>
            <Button className="mt-4" onClick={() => fileRef.current?.click()}><Upload className="h-4 w-4" /> Upload a sheet</Button>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    {dataset.col_names.map((c) => (
                      <TableHead key={c} className="whitespace-nowrap">
                        <span className={cn(hiddenCols.includes(c) && 'line-through opacity-60')}>{c}</span>
                        {keyCols.includes(c) && <KeyRound className="ml-1 inline h-3 w-3 text-primary" />}
                      </TableHead>
                    ))}
                    <TableHead className="w-0" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.length === 0 ? (
                    <TableRow className="hover:bg-transparent">
                      <TableCell colSpan={dataset.col_names.length + 1} className="py-10 text-center text-sm text-muted-foreground">
                        Nothing matches “{search}”.
                      </TableCell>
                    </TableRow>
                  ) : rows.map((r) => (
                    <TableRow key={r.id}>
                      {dataset.col_names.map((c) => (
                        <TableCell key={c} className={cn('whitespace-nowrap', hiddenCols.includes(c) && 'opacity-50')}>
                          {r.data[c]}
                        </TableCell>
                      ))}
                      <TableCell className="whitespace-nowrap text-right">
                        <div className="flex justify-end gap-1">
                          <Button
                            size="icon"
                            variant="ghost"
                            className="h-8 w-8"
                            title="Edit this row"
                            onClick={() => setDraft({ id: r.id, data: { ...blankRow(), ...r.data } })}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            size="icon"
                            variant="ghost"
                            className="h-8 w-8 text-destructive hover:text-destructive"
                            title="Delete this row"
                            onClick={() => deleteRow(r)}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t px-5 py-3 text-xs text-muted-foreground">
              <span>
                {matching === 0
                  ? 'No rows'
                  : `${offset + 1}–${Math.min(offset + rows.length, matching)} of ${matching}`}
                {search ? ` matching · ${rowCount} in total` : ' rows'}
              </span>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={offset === 0 || rowsBusy}
                  onClick={() => { const o = Math.max(0, offset - PAGE); setOffset(o); loadRows(search, o); }}
                >
                  <ChevronLeft className="h-3.5 w-3.5" /> Previous
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={offset + rows.length >= matching || rowsBusy}
                  onClick={() => { const o = offset + PAGE; setOffset(o); loadRows(search, o); }}
                >
                  Next <ChevronRight className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          </>
        )}
      </Card>

      {/* Add / edit one row */}
      <Dialog open={!!draft} onOpenChange={(o) => { if (!o) setDraft(null); }}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{draft?.id === null ? 'Add a row' : 'Edit row'}</DialogTitle>
            <DialogDescription>
              Key columns are marked — at least one of them has to hold a value, or a scan can never find this row.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3 sm:grid-cols-2">
            {dataset.col_names.map((c) => (
              <div key={c} className="space-y-1.5">
                <Label htmlFor={`f-${c}`} className="flex items-center gap-1.5">
                  {c}
                  {keyCols.includes(c) && <KeyRound className="h-3 w-3 text-primary" />}
                  {hiddenCols.includes(c) && <EyeOff className="h-3 w-3 text-muted-foreground" />}
                </Label>
                <Input
                  id={`f-${c}`}
                  value={draft?.data[c] ?? ''}
                  onChange={(e) => setDraft((cur) => cur && { ...cur, data: { ...cur.data, [c]: e.target.value } })}
                />
              </div>
            ))}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDraft(null)} disabled={draftBusy}>Cancel</Button>
            <Button onClick={saveDraft} disabled={draftBusy}>
              {draftBusy
                ? <><Loader2 className="h-4 w-4 animate-spin" /> Saving…</>
                : draft?.id === null ? <><Plus className="h-4 w-4" /> Add row</> : <><Save className="h-4 w-4" /> Save row</>}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Replace every row from a new sheet */}
      <Dialog open={!!incoming} onOpenChange={(o) => { if (!o && !uploading) setIncoming(null); }}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Replace the data in this QR</DialogTitle>
            <DialogDescription>
              {incoming?.rows.length} rows from {incoming?.name} will replace all {rowCount} rows currently in it.
              The QR code, its link and its settings do not change, so a code already printed keeps working.
            </DialogDescription>
          </DialogHeader>

          {incoming && (
            <div className="space-y-4">
              {JSON.stringify(incoming.columns) !== JSON.stringify(dataset.col_names) && (
                <Alert variant="warning">
                  This sheet has different columns from the one in the QR now. Check the keys below before replacing.
                </Alert>
              )}

              <div>
                <p className="mb-2 text-xs text-muted-foreground">
                  Keys are what people type in; hidden columns never leave the server on a scan.
                </p>
                <div className="flex flex-wrap gap-2">
                  {incoming.columns.map((col) => {
                    const isKey = incoming.keys.includes(col);
                    const isHidden = incoming.hidden.includes(col);
                    return (
                      <span key={col} className={cn('inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-xs', isHidden && 'opacity-60')}>
                        <span className={cn('font-medium', isHidden && 'line-through')}>{col}</span>
                        <button
                          type="button"
                          onClick={() => toggleIncomingKey(col)}
                          title="Use as key"
                          className={cn('rounded p-0.5 hover:bg-accent', isKey && 'text-primary')}
                        >
                          <KeyRound className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleIncomingHidden(col)}
                          disabled={isKey}
                          title={isKey ? 'A key column is always shown' : 'Hide after a scan'}
                          className={cn('rounded p-0.5 hover:bg-accent disabled:opacity-40', isHidden && 'text-destructive')}
                        >
                          {isHidden ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                        </button>
                      </span>
                    );
                  })}
                </div>
              </div>

              <div className="overflow-x-auto rounded-xl border">
                <Table>
                  <TableHeader>
                    <TableRow className="hover:bg-transparent">
                      {incoming.columns.map((c) => <TableHead key={c} className="whitespace-nowrap">{c}</TableHead>)}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {incoming.rows.slice(0, 5).map((r, i) => (
                      <TableRow key={i}>
                        {incoming.columns.map((c) => <TableCell key={c} className="whitespace-nowrap">{r[c]}</TableCell>)}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>

              {uploading && (
                <p className="text-sm text-muted-foreground">
                  Uploading {uploading.done} of {uploading.total} rows…
                </p>
              )}
            </div>
          )}

          <DialogFooter>
            <Button variant="outline" onClick={() => setIncoming(null)} disabled={!!uploading}>Cancel</Button>
            <Button onClick={confirmReplace} disabled={!!uploading || !incoming?.keys.length}>
              {uploading
                ? <><Loader2 className="h-4 w-4 animate-spin" /> Replacing…</>
                : !incoming?.keys.length ? 'Choose at least one key'
                  : <><Upload className="h-4 w-4" /> Replace {incoming?.rows.length} rows</>}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

    </>
  );
}
