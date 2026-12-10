import { api } from '@/lib/api';

export type QrDataset = {
  id: number;
  token: string;
  title: string;
  description: string | null;
  col_names: string[];
  key_cols: string[];
  hidden_cols: string[];
  requires_login: number;
  published: number;
  track_location: number;
  track_device: number;
  require_location: number;
  ref_lat: number | null;
  ref_lng: number | null;
  ref_label: string | null;
  radius_m: number | null;
  createdat?: string;
  row_count?: number;
};

export type QrScan = {
  id: number;
  key_value: string | null;
  device_id: string | null;
  lat: number | null;
  lng: number | null;
  accuracy_m: number | null;
  distance_m: number | null;
  outside_radius: number | null;
  result: string;
  scannedat: string;
  user_name: string | null;
};

export type QrScanSummary = {
  scans: number;
  devices: number;
  outside: number;
  found: number;
  nearest_m: number | null;
  farthest_m: number | null;
  average_m: number | null;
};

/** Metres as something a human reads at a glance. */
export function formatDistance(m: number | null | undefined) {
  if (m === null || m === undefined) return '—';
  return m >= 1000 ? `${(m / 1000).toFixed(m >= 10000 ? 0 : 1)} km` : `${Math.round(m)} m`;
}

/** A per-browser id so repeat scans from one phone can be recognised. It is a
 *  random value in localStorage, not a fingerprint: clearing site data or using
 *  another browser makes a new one, and it identifies the browser, not a person. */
export function deviceId(): string {
  const KEY = 'exam_qr_device';
  try {
    let id = window.localStorage.getItem(KEY);
    if (!id) {
      id = (crypto.randomUUID?.() ?? Math.random().toString(36).slice(2) + Date.now().toString(36)).replace(/-/g, '');
      window.localStorage.setItem(KEY, id);
    }
    return id;
  } catch {
    return '';   // private window / storage blocked — the scan just goes unattributed
  }
}

/** Asks the browser for a position. Resolves to null when the visitor declines
 *  or the fix times out; the caller decides whether that blocks the lookup. */
export function getPosition(timeout = 10000): Promise<GeolocationPosition | null> {
  if (typeof navigator === 'undefined' || !navigator.geolocation) return Promise.resolve(null);
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve(pos),
      () => resolve(null),
      { enableHighAccuracy: true, timeout, maximumAge: 30000 },
    );
  });
}

export type SheetRow = Record<string, string>;

/** The address a scanner lands on. Same origin as the portal, so the QR keeps
 *  working if the API host ever changes. */
export function publicQrUrl(token: string) {
  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  return `${origin}/q/${token}`;
}

/** The columns a re-upload brings with it, when the new sheet is not shaped like
 *  the old one. Only accepted alongside a replace. */
export type SheetShape = { col_names: string[]; key_cols: string[]; hidden_cols: string[] };

/** Rows go up in chunks — a few thousand rows do not fit in one request body.
 *  By default the first chunk replaces whatever the dataset held before; pass
 *  `replace: false` to append. A `shape` re-declares the columns, which the
 *  server only honours on a replace. The QR token is never touched, so a code
 *  that is already printed and stuck on a wall keeps working. */
export async function uploadRows(
  datasetId: number,
  rows: SheetRow[],
  onProgress?: (done: number, total: number) => void,
  opts: { chunkSize?: number; replace?: boolean; shape?: SheetShape } = {},
) {
  const { chunkSize = 300, replace = true, shape } = opts;
  let done = 0;
  for (let i = 0; i < rows.length; i += chunkSize) {
    const chunk = rows.slice(i, i + chunkSize);
    const first = i === 0;
    await api(`/api/qr/${datasetId}/rows`, {
      method: 'POST',
      // The shape rides along with the replacing chunk only: later chunks read
      // the columns the server has just stored.
      body: JSON.stringify({ rows: chunk, replace: first && replace, ...(first && shape ? shape : {}) }),
    });
    done += chunk.length;
    onProgress?.(done, rows.length);
  }
  return done;
}

/** Parses the first sheet of an .xlsx/.csv file into ordered columns + string
 *  rows. `xlsx` is imported lazily: it is a large dependency and only the two
 *  admin pages that touch spreadsheets should pay for it. */
export async function parseSheet(file: File): Promise<{ columns: string[]; rows: SheetRow[] }> {
  const XLSX = await import('xlsx');
  const buf = await file.arrayBuffer();
  const wb = XLSX.read(buf, { type: 'array' });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  if (!sheet) throw new Error('That file has no sheets.');

  const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '', blankrows: false });
  if (!matrix.length) throw new Error('That sheet is empty.');

  // Header row: first non-empty row. Unnamed columns get a positional name so
  // they can still be shown, hidden or used as a key.
  const header = (matrix[0] as unknown[]).map((h, i) => String(h ?? '').trim() || `Column ${i + 1}`);
  const seen = new Map<string, number>();
  const columns = header.map((name) => {
    const n = (seen.get(name) ?? 0) + 1;
    seen.set(name, n);
    return n === 1 ? name : `${name} (${n})`;   // duplicate headers must not collide
  });

  const rows: SheetRow[] = [];
  for (const raw of matrix.slice(1)) {
    const cells = raw as unknown[];
    const row: SheetRow = {};
    columns.forEach((col, i) => { row[col] = String(cells[i] ?? '').trim(); });
    if (Object.values(row).some(Boolean)) rows.push(row);
  }
  if (!rows.length) throw new Error('That sheet has a header but no data rows.');
  return { columns, rows };
}
