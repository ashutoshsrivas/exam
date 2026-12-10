import { Router } from 'express';
import crypto from 'node:crypto';
import { pool } from '../db.js';
import { requireAuth, requireAdmin, asyncHandler } from '../middleware.js';
import { verifyToken } from '../auth.js';

// A QR dataset is a spreadsheet an admin uploaded plus three decisions about it:
// which columns can be typed in to find a row (key_cols), which columns are never
// shown to whoever scans the code (hidden_cols), and whether scanning requires a
// portal login. Everything a scanner receives is assembled here, so a hidden
// column cannot leak by the client forgetting to filter it.

export const adminRouter = Router();
export const publicRouter = Router();

const MAX_ROWS = 20000;
const MAX_COLS = 60;
const CHUNK_LIMIT = 500;

// Lookup is forgiving about how a key is typed: case, surrounding space and
// repeated inner spaces are all ignored. The same function normalises on write
// and on read, so the two can never drift apart.
function normalizeKey(v) {
  return String(v ?? '').trim().replace(/\s+/g, ' ').toLowerCase().slice(0, 190);
}

const cleanList = (v) => (Array.isArray(v) ? v.map((s) => String(s ?? '').trim()).filter(Boolean) : []);
// mysql2 hands back a JSON column already parsed, but the same values arrive as
// strings from some drivers/queries — accept either, and never throw on a row.
const parseJson = (v, fallback) => {
  if (v == null) return fallback;
  if (typeof v === 'object') return v;
  try { return JSON.parse(v) ?? fallback; } catch { return fallback; }
};
const newToken = () => crypto.randomBytes(12).toString('base64url'); // 16 chars, unguessable

// Great-circle distance in metres. The reference point is the admin's saved
// location for the QR; the other is what the scanning phone reported.
function distanceMetres(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

// A coordinate is only usable if it is a real number in range; anything else
// (missing, NaN, a string, out of bounds) counts as "no location given".
function coord(v, limit) {
  // null / '' / true must not become 0: Number() would turn "clear this" into a
  // real point off the coast of Africa, and a radius around it refuses everyone.
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) && Math.abs(n) <= limit ? n : null;
}

// Which columns exist, which are keys, which are hidden: the same rules on
// create and on a re-upload that brings a differently shaped sheet.
function readShape(body) {
  const columns = cleanList(body?.col_names);
  if (!columns.length) return { error: 'The sheet has no columns.' };
  if (columns.length > MAX_COLS) return { error: `Too many columns (limit ${MAX_COLS}).` };
  if (new Set(columns).size !== columns.length) {
    return { error: 'Column names must be unique — rename the duplicates in the sheet.' };
  }
  // Keys and hidden columns must name real columns, and a key cannot be hidden:
  // people have to be able to type it, and it is echoed back on a match.
  const known = new Set(columns);
  const keyCols = cleanList(body?.key_cols).filter((c) => known.has(c));
  const hiddenCols = cleanList(body?.hidden_cols).filter((c) => known.has(c) && !keyCols.includes(c));
  if (!keyCols.length) return { error: 'Choose at least one column to use as a key.' };
  return { columns, keyCols, hiddenCols };
}

// One row's entries in the lookup index. A row whose key cells are all blank
// gets none, and is simply never found — that is checked where rows are edited.
function keyRowsFor(datasetId, rowId, keyCols, data) {
  const out = [];
  for (const col of keyCols) {
    const key = normalizeKey(data[col]);
    if (key) out.push([datasetId, rowId, col, key]);
  }
  return out;
}

// Keep only the declared columns, in the declared order, as trimmed strings.
function shapeRow(columns, raw) {
  const data = {};
  for (const col of columns) data[col] = String(raw?.[col] ?? '').trim();
  return data;
}

function shapeDataset(row) {
  return {
    id: row.id,
    token: row.token,
    title: row.title,
    description: row.description,
    col_names: parseJson(row.col_names, []),
    key_cols: parseJson(row.key_cols, []),
    hidden_cols: parseJson(row.hidden_cols, []),
    requires_login: Number(row.requires_login),
    published: Number(row.published),
    track_location: Number(row.track_location || 0),
    track_device: Number(row.track_device || 0),
    require_location: Number(row.require_location || 0),
    ref_lat: row.ref_lat === null || row.ref_lat === undefined ? null : Number(row.ref_lat),
    ref_lng: row.ref_lng === null || row.ref_lng === undefined ? null : Number(row.ref_lng),
    ref_label: row.ref_label ?? null,
    radius_m: row.radius_m === null || row.radius_m === undefined ? null : Number(row.radius_m),
    createdat: row.createdat,
    row_count: row.row_count ?? undefined,
  };
}

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------
adminRouter.use(requireAuth, requireAdmin);

adminRouter.get('/', asyncHandler(async (_req, res) => {
  const [rows] = await pool.query(
    `SELECT d.*, (SELECT COUNT(*) FROM qr_rows r WHERE r.dataset_id = d.id) AS row_count
     FROM qr_datasets d ORDER BY d.createdat DESC`
  );
  res.json({ datasets: rows.map(shapeDataset) });
}));

adminRouter.post('/', asyncHandler(async (req, res) => {
  const title = String(req.body?.title || '').trim();
  const description = String(req.body?.description || '').trim() || null;
  if (!title) return res.status(400).json({ error: 'Title is required.' });
  const shape = readShape(req.body);
  if (shape.error) return res.status(400).json({ error: shape.error });
  const { columns, keyCols, hiddenCols } = shape;

  const [r] = await pool.query(
    `INSERT INTO qr_datasets (token, title, description, col_names, key_cols, hidden_cols, requires_login, published, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`,
    [newToken(), title, description, JSON.stringify(columns), JSON.stringify(keyCols),
     JSON.stringify(hiddenCols), req.body?.requires_login ? 1 : 0, req.user.id]
  );
  const [[row]] = await pool.query('SELECT * FROM qr_datasets WHERE id = ?', [r.insertId]);
  res.status(201).json({ dataset: shapeDataset(row) });
}));

adminRouter.get('/:id', asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  const [[row]] = await pool.query(
    `SELECT d.*, (SELECT COUNT(*) FROM qr_rows r WHERE r.dataset_id = d.id) AS row_count
     FROM qr_datasets d WHERE d.id = ? LIMIT 1`, [id]
  );
  if (!row) return res.status(404).json({ error: 'QR not found.' });
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
  const offset = Math.max(0, Number(req.query.offset) || 0);

  // Search matches cell values only. The column names sit in the same JSON
  // object, so matching those would return every row for a search like "room".
  const q = String(req.query.q || '').trim().toLowerCase();
  const like = `%${q.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
  const where = q
    ? "dataset_id = ? AND LOWER(CAST(JSON_EXTRACT(data, '$.*') AS CHAR)) LIKE ?"
    : 'dataset_id = ?';
  const args = q ? [id, like] : [id];

  const [[{ n: matching }]] = await pool.query(`SELECT COUNT(*) AS n FROM qr_rows WHERE ${where}`, args);
  const [rows] = await pool.query(
    `SELECT id, row_index, data FROM qr_rows WHERE ${where} ORDER BY row_index LIMIT ? OFFSET ?`,
    [...args, limit, offset]
  );
  // Admins see every column, hidden ones included — hiding is about scanners.
  res.json({
    dataset: shapeDataset(row),
    rows: rows.map((r) => ({ id: r.id, data: parseJson(r.data, {}) })),
    matching,
    limit,
    offset,
  });
}));

adminRouter.patch('/:id', asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  const [[row]] = await pool.query('SELECT * FROM qr_datasets WHERE id = ? LIMIT 1', [id]);
  if (!row) return res.status(404).json({ error: 'QR not found.' });

  const columns = parseJson(row.col_names, []);
  const known = new Set(columns);
  const body = req.body || {};
  const title = body.title === undefined ? row.title : String(body.title).trim();
  if (!title) return res.status(400).json({ error: 'Title is required.' });

  const keyCols = body.key_cols === undefined
    ? parseJson(row.key_cols, [])
    : cleanList(body.key_cols).filter((c) => known.has(c));
  if (!keyCols.length) return res.status(400).json({ error: 'Choose at least one column to use as a key.' });
  const hiddenCols = body.hidden_cols === undefined
    ? parseJson(row.hidden_cols, []).filter((c) => !keyCols.includes(c))
    : cleanList(body.hidden_cols).filter((c) => known.has(c) && !keyCols.includes(c));

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    // Tracking settings. A reference point is only stored when both halves are
    // valid, and clearing it (ref_lat: null) also clears the radius, so a QR can
    // never be left demanding "within 50 m" of nowhere.
    const refLat = body.ref_lat === undefined ? (row.ref_lat === null ? null : Number(row.ref_lat)) : coord(body.ref_lat, 90);
    const refLng = body.ref_lng === undefined ? (row.ref_lng === null ? null : Number(row.ref_lng)) : coord(body.ref_lng, 180);
    const hasRef = refLat !== null && refLng !== null;
    const radius = !hasRef ? null
      : body.radius_m === undefined ? (row.radius_m === null ? null : Number(row.radius_m))
      : (Number.isFinite(Number(body.radius_m)) && Number(body.radius_m) > 0 ? Math.min(100000, Math.round(Number(body.radius_m))) : null);

    await conn.query(
      `UPDATE qr_datasets SET title = ?, description = ?, key_cols = ?, hidden_cols = ?,
         requires_login = ?, published = ?, track_location = ?, track_device = ?,
         require_location = ?, ref_lat = ?, ref_lng = ?, ref_label = ?, radius_m = ? WHERE id = ?`,
      [title,
       body.description === undefined ? row.description : (String(body.description).trim() || null),
       JSON.stringify(keyCols), JSON.stringify(hiddenCols),
       body.requires_login === undefined ? row.requires_login : (body.requires_login ? 1 : 0),
       body.published === undefined ? row.published : (body.published ? 1 : 0),
       body.track_location === undefined ? row.track_location : (body.track_location ? 1 : 0),
       body.track_device === undefined ? row.track_device : (body.track_device ? 1 : 0),
       body.require_location === undefined ? row.require_location : (body.require_location ? 1 : 0),
       hasRef ? refLat : null,
       hasRef ? refLng : null,
       body.ref_label === undefined ? row.ref_label : (String(body.ref_label).trim().slice(0, 190) || null),
       radius,
       id]
    );
    // Changing which columns are keys means the lookup index describes the wrong
    // columns, so rebuild it from the stored rows in the same transaction.
    if (body.key_cols !== undefined && JSON.stringify(keyCols) !== JSON.stringify(parseJson(row.key_cols, []))) {
      await conn.query('DELETE FROM qr_row_keys WHERE dataset_id = ?', [id]);
      const [allRows] = await conn.query('SELECT id, data FROM qr_rows WHERE dataset_id = ?', [id]);
      const values = [];
      for (const r of allRows) {
        const data = parseJson(r.data, {});
        for (const col of keyCols) {
          const key = normalizeKey(data[col]);
          if (key) values.push([id, r.id, col, key]);
        }
      }
      for (let i = 0; i < values.length; i += 1000) {
        const chunk = values.slice(i, i + 1000);
        if (chunk.length) {
          await conn.query('INSERT INTO qr_row_keys (dataset_id, row_id, col_name, key_value) VALUES ?', [chunk]);
        }
      }
    }
    await conn.commit();
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
  const [[fresh]] = await pool.query('SELECT * FROM qr_datasets WHERE id = ?', [id]);
  res.json({ dataset: shapeDataset(fresh) });
}));

// Rows arrive in chunks: a sheet of thousands of rows does not fit in one 1 MB
// body. `replace` on the first chunk clears whatever was there before.
adminRouter.post('/:id/rows', asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  const [[ds]] = await pool.query('SELECT * FROM qr_datasets WHERE id = ? LIMIT 1', [id]);
  if (!ds) return res.status(404).json({ error: 'QR not found.' });

  const incoming = Array.isArray(req.body?.rows) ? req.body.rows : [];
  if (incoming.length > CHUNK_LIMIT) {
    return res.status(400).json({ error: `Send at most ${CHUNK_LIMIT} rows per request.` });
  }
  // A re-upload can bring a differently shaped sheet — different columns, or
  // different keys. That is only accepted together with `replace`, because the
  // stored rows would otherwise describe columns that no longer exist. The
  // token is untouched either way, so a printed code keeps working.
  let columns = parseJson(ds.col_names, []);
  let keyCols = parseJson(ds.key_cols, []);
  const reshape = !!req.body?.replace && req.body?.col_names !== undefined;
  let shape = null;
  if (reshape) {
    shape = readShape(req.body);
    if (shape.error) return res.status(400).json({ error: shape.error });
    columns = shape.columns;
    keyCols = shape.keyCols;
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    if (req.body?.replace) {
      await conn.query('DELETE FROM qr_row_keys WHERE dataset_id = ?', [id]);
      // The scan log outlives the rows it points at: keep the attempts, drop
      // the dangling row reference.
      await conn.query('UPDATE qr_scans SET row_id = NULL WHERE dataset_id = ?', [id]);
      await conn.query('DELETE FROM qr_rows WHERE dataset_id = ?', [id]);
    }
    if (shape) {
      await conn.query(
        'UPDATE qr_datasets SET col_names = ?, key_cols = ?, hidden_cols = ? WHERE id = ?',
        [JSON.stringify(shape.columns), JSON.stringify(shape.keyCols), JSON.stringify(shape.hiddenCols), id]
      );
    }
    const [[{ n: existing }]] = await conn.query('SELECT COUNT(*) AS n FROM qr_rows WHERE dataset_id = ?', [id]);
    if (existing + incoming.length > MAX_ROWS) {
      await conn.rollback();
      return res.status(400).json({ error: `That would exceed the ${MAX_ROWS}-row limit for one QR.` });
    }

    let index = existing;
    let stored = 0;
    for (const raw of incoming) {
      const data = shapeRow(columns, raw);
      if (!Object.values(data).some(Boolean)) continue;   // skip blank rows
      const [ins] = await conn.query(
        'INSERT INTO qr_rows (dataset_id, row_index, data) VALUES (?, ?, ?)',
        [id, index++, JSON.stringify(data)]
      );
      const keys = keyRowsFor(id, ins.insertId, keyCols, data);
      if (keys.length) {
        await conn.query('INSERT INTO qr_row_keys (dataset_id, row_id, col_name, key_value) VALUES ?', [keys]);
      }
      stored++;
    }
    await conn.commit();
    res.json({ stored, total: index });
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}));

// Editing one row. The lookup index is rebuilt for that row alone, in the same
// transaction, so a changed key can never point at the old value.
adminRouter.patch('/:id/rows/:rowId', asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  const rowId = Number(req.params.rowId);
  const [[ds]] = await pool.query('SELECT * FROM qr_datasets WHERE id = ? LIMIT 1', [id]);
  if (!ds) return res.status(404).json({ error: 'QR not found.' });
  const [[existing]] = await pool.query(
    'SELECT id FROM qr_rows WHERE id = ? AND dataset_id = ? LIMIT 1', [rowId, id]);
  if (!existing) return res.status(404).json({ error: 'That row is no longer there.' });

  const columns = parseJson(ds.col_names, []);
  const keyCols = parseJson(ds.key_cols, []);
  const data = shapeRow(columns, req.body?.data);
  if (!Object.values(data).some(Boolean)) {
    return res.status(400).json({ error: 'A row cannot be entirely empty — delete it instead.' });
  }
  const keys = keyRowsFor(id, rowId, keyCols, data);
  if (!keys.length) {
    return res.status(400).json({
      error: `Fill in at least one key column (${keyCols.join(' or ')}) — nobody could look this row up otherwise.`,
    });
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query('UPDATE qr_rows SET data = ? WHERE id = ?', [JSON.stringify(data), rowId]);
    await conn.query('DELETE FROM qr_row_keys WHERE row_id = ?', [rowId]);
    await conn.query('INSERT INTO qr_row_keys (dataset_id, row_id, col_name, key_value) VALUES ?', [keys]);
    await conn.commit();
    res.json({ row: { id: rowId, data } });
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}));

// Deleting one row. row_index is left with a gap rather than renumbered: the
// order is what matters, and renumbering would rewrite every later row.
adminRouter.delete('/:id/rows/:rowId', asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  const rowId = Number(req.params.rowId);
  const [[existing]] = await pool.query(
    'SELECT id FROM qr_rows WHERE id = ? AND dataset_id = ? LIMIT 1', [rowId, id]);
  if (!existing) return res.status(404).json({ error: 'That row is no longer there.' });

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query('DELETE FROM qr_row_keys WHERE row_id = ?', [rowId]);
    await conn.query('UPDATE qr_scans SET row_id = NULL WHERE row_id = ?', [rowId]);
    await conn.query('DELETE FROM qr_rows WHERE id = ?', [rowId]);
    await conn.commit();
    res.json({ deleted: 1 });
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}));

// Emptying a QR without deleting it: the token, the title and every setting
// stay, so the printed code still works and new data can be uploaded into it.
adminRouter.delete('/:id/rows', asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  const [[ds]] = await pool.query('SELECT id FROM qr_datasets WHERE id = ? LIMIT 1', [id]);
  if (!ds) return res.status(404).json({ error: 'QR not found.' });

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query('DELETE FROM qr_row_keys WHERE dataset_id = ?', [id]);
    await conn.query('UPDATE qr_scans SET row_id = NULL WHERE dataset_id = ?', [id]);
    const [r] = await conn.query('DELETE FROM qr_rows WHERE dataset_id = ?', [id]);
    await conn.commit();
    res.json({ deleted: r.affectedRows });
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}));

// The scan log for one QR: recent attempts plus the totals an admin actually
// looks at (how many scans, how many distinct devices, how many out of range).
adminRouter.get('/:id/scans', asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  const [[ds]] = await pool.query('SELECT id FROM qr_datasets WHERE id = ? LIMIT 1', [id]);
  if (!ds) return res.status(404).json({ error: 'QR not found.' });

  const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 100));
  const [[summary]] = await pool.query(
    `SELECT COUNT(*) AS scans,
            COUNT(DISTINCT device_id) AS devices,
            SUM(outside_radius = 1) AS outside,
            SUM(result = 'found') AS found,
            MIN(distance_m) AS nearest_m,
            MAX(distance_m) AS farthest_m,
            ROUND(AVG(distance_m)) AS average_m
     FROM qr_scans WHERE dataset_id = ?`, [id]
  );
  const [rows] = await pool.query(
    `SELECT s.id, s.key_value, s.device_id, s.lat, s.lng, s.accuracy_m, s.distance_m,
            s.outside_radius, s.result, s.scannedat, u.name AS user_name
     FROM qr_scans s LEFT JOIN users u ON u.id = s.user_id
     WHERE s.dataset_id = ? ORDER BY s.scannedat DESC, s.id DESC LIMIT ?`, [id, limit]
  );
  res.json({
    summary: {
      scans: Number(summary.scans || 0),
      devices: Number(summary.devices || 0),
      outside: Number(summary.outside || 0),
      found: Number(summary.found || 0),
      nearest_m: summary.nearest_m === null ? null : Number(summary.nearest_m),
      farthest_m: summary.farthest_m === null ? null : Number(summary.farthest_m),
      average_m: summary.average_m === null ? null : Number(summary.average_m),
    },
    scans: rows.map((r) => ({
      ...r,
      lat: r.lat === null ? null : Number(r.lat),
      lng: r.lng === null ? null : Number(r.lng),
    })),
  });
}));

// Clearing the log is a separate, explicit act — tracking data should not need
// a dataset delete to get rid of.
adminRouter.delete('/:id/scans', asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  const [r] = await pool.query('DELETE FROM qr_scans WHERE dataset_id = ?', [id]);
  res.json({ deleted: r.affectedRows });
}));

// No foreign keys in this schema, so the dependents go first, in one transaction.
adminRouter.delete('/:id', asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query('DELETE FROM qr_scans WHERE dataset_id = ?', [id]);
    await conn.query('DELETE FROM qr_row_keys WHERE dataset_id = ?', [id]);
    await conn.query('DELETE FROM qr_rows WHERE dataset_id = ?', [id]);
    const [r] = await conn.query('DELETE FROM qr_datasets WHERE id = ?', [id]);
    await conn.commit();
    if (!r.affectedRows) return res.status(404).json({ error: 'QR not found.' });
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
  res.json({ message: 'QR deleted.' });
}));

// ---------------------------------------------------------------------------
// Public (scanner) — no auth unless the dataset itself asks for it
// ---------------------------------------------------------------------------

// A dataset marked requires_login is only served to a valid portal token. The
// check lives here rather than in router.use because the same routes serve open
// datasets to anonymous phones.
function gate(ds, req, res) {
  if (!Number(ds.published)) {
    res.status(404).json({ error: 'This QR code is no longer active.' });
    return false;
  }
  if (!Number(ds.requires_login)) return true;
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  try {
    if (!token) throw new Error('missing');
    verifyToken(token);
    return true;
  } catch {
    res.status(401).json({ error: 'Sign in to view this information.' });
    return false;
  }
}

publicRouter.get('/:token', asyncHandler(async (req, res) => {
  const [[ds]] = await pool.query('SELECT * FROM qr_datasets WHERE token = ? LIMIT 1', [String(req.params.token)]);
  if (!ds) return res.status(404).json({ error: 'This QR code is not recognised.' });
  if (!Number(ds.published)) return res.status(404).json({ error: 'This QR code is no longer active.' });
  // Deliberately thin: a scanner learns the title and what to type, nothing about
  // the data itself, and a dataset that needs a login says so without revealing
  // its columns.
  res.json({
    title: ds.title,
    description: ds.description,
    key_cols: parseJson(ds.key_cols, []),
    requires_login: Number(ds.requires_login),
    // The scan page needs to know what to ask the phone for, and must tell the
    // visitor plainly before it asks for their location.
    track_location: Number(ds.track_location || 0),
    track_device: Number(ds.track_device || 0),
    require_location: Number(ds.require_location || 0),
    ref_label: ds.ref_label ?? null,
    radius_m: ds.radius_m === null ? null : Number(ds.radius_m),
  });
}));

publicRouter.post('/:token/lookup', asyncHandler(async (req, res) => {
  const [[ds]] = await pool.query('SELECT * FROM qr_datasets WHERE token = ? LIMIT 1', [String(req.params.token)]);
  if (!ds) return res.status(404).json({ error: 'This QR code is not recognised.' });
  if (!gate(ds, req, res)) return;

  const key = normalizeKey(req.body?.value);
  if (!key) return res.status(400).json({ error: 'Enter a value to look up.' });

  // --- tracking ------------------------------------------------------------
  const tracking = Number(ds.track_location) || Number(ds.track_device);
  const lat = Number(ds.track_location) ? coord(req.body?.lat, 90) : null;
  const lng = Number(ds.track_location) ? coord(req.body?.lng, 180) : null;
  const hasFix = lat !== null && lng !== null;
  const refLat = ds.ref_lat === null ? null : Number(ds.ref_lat);
  const refLng = ds.ref_lng === null ? null : Number(ds.ref_lng);
  const distance = hasFix && refLat !== null && refLng !== null ? distanceMetres(refLat, refLng, lat, lng) : null;
  const radius = ds.radius_m === null ? null : Number(ds.radius_m);
  const outside = distance !== null && radius ? (distance > radius ? 1 : 0) : null;

  const deviceId = Number(ds.track_device)
    ? String(req.body?.device_id || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || null
    : null;
  let userId = null;
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    try { userId = verifyToken(authHeader.slice(7)).sub ?? null; } catch { userId = null; }
  }

  // Log the attempt whatever its outcome, so a refused one is visible too.
  const record = async (result, rowId = null) => {
    if (!tracking) return;
    try {
      await pool.query(
        `INSERT INTO qr_scans (dataset_id, row_id, key_value, device_id, user_id, lat, lng, accuracy_m, distance_m, outside_radius, result)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [ds.id, rowId, key.slice(0, 190), deviceId, userId, lat, lng,
         Number.isFinite(Number(req.body?.accuracy)) ? Math.min(100000, Math.round(Number(req.body.accuracy))) : null,
         distance, outside, result]
      );
    } catch (e) {
      // A tracking write must never cost someone their lookup.
      console.error('qr scan log failed:', e.message);
    }
  };

  if (Number(ds.track_location) && Number(ds.require_location) && !hasFix) {
    await record('no_location');
    return res.status(400).json({
      error: 'Location is required for this QR. Allow location access and try again.',
      need_location: true,
    });
  }
  if (outside === 1) {
    await record('outside');
    return res.status(403).json({
      error: `You appear to be about ${distance >= 1000 ? (distance / 1000).toFixed(1) + ' km' : distance + ' m'} away from ${ds.ref_label || 'the location'}. Come closer and try again.`,
      distance_m: distance,
      radius_m: radius,
    });
  }

  const [hits] = await pool.query(
    `SELECT r.id, r.data, k.col_name FROM qr_row_keys k
     JOIN qr_rows r ON r.id = k.row_id
     WHERE k.dataset_id = ? AND k.key_value = ?
     ORDER BY r.row_index LIMIT 10`,
    [ds.id, key]
  );
  if (!hits.length) {
    await record('not_found');
    return res.status(404).json({ error: 'No record found for that value.' });
  }
  await record('found', hits[0].id);

  const hidden = new Set(parseJson(ds.hidden_cols, []));
  const columns = parseJson(ds.col_names, []).filter((c) => !hidden.has(c));
  // One row can match on two different key columns; show it once.
  const seen = new Set();
  const matches = [];
  for (const hit of hits) {
    if (seen.has(hit.id)) continue;
    seen.add(hit.id);
    const data = parseJson(hit.data, {});
    matches.push({
      matched_on: hit.col_name,
      fields: columns.map((c) => ({ label: c, value: data[c] ?? '' })),
    });
  }
  res.json({
    title: ds.title,
    matches,
    // Echoed so the scan page can show "you are 40 m from Gate 2" after a hit.
    distance_m: distance,
    ref_label: distance !== null ? ds.ref_label : undefined,
  });
}));

export default adminRouter;
