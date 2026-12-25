'use strict';

/**
 * Minimal in-memory PostgREST-style fake for game coupon tests.
 * Supports the exact chain used by api/_game.js and api/admin/_game-coupons.js:
 * select/eq/like/in/order/limit/insert/update/delete/maybeSingle/single/await.
 * Enforces a unique code constraint and re-evaluates all filters on update,
 * which lets tests verify compare-and-swap claiming under concurrency.
 */

function likeToRegExp(pattern) {
  const escaped = String(pattern).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${escaped.replace(/%/g, '.*')}$`);
}

class Query {
  constructor(db, table, op, payload) {
    this.db = db;
    this.table = table;
    this.op = op;
    this.payload = payload;
    this.filters = [];
    this.cols = null;
    this.limitN = null;
    this.orderBy = null;
    this.wantsRows = false;
    this.one = false;
  }

  select(cols) { this.cols = cols; this.wantsRows = true; return this; }
  eq(k, v) {
    this.filters.push((row) => {
      const cell = row[k];
      if (cell === v) return true;
      // PostgREST casts numeric string filters to bigint/int columns.
      if (typeof cell === 'number' && typeof v === 'string' && /^\d+$/.test(v)) return cell === Number(v);
      return false;
    });
    return this;
  }
  like(k, pattern) {
    const re = likeToRegExp(pattern);
    this.filters.push((row) => typeof row[k] === 'string' && re.test(row[k]));
    return this;
  }
  in(k, values) {
    const set = new Set(values);
    this.filters.push((row) => set.has(row[k]));
    return this;
  }
  order(k, opts) { this.orderBy = { k, ascending: opts && opts.ascending !== false }; return this; }
  limit(n) { this.limitN = n; return this; }
  maybeSingle() { this.one = 'maybe'; return this.run(); }
  single() { this.one = 'single'; return this.run(); }
  then(onFulfilled, onRejected) { return Promise.resolve(this.run()).then(onFulfilled, onRejected); }

  matches(row) { return this.filters.every((fn) => fn(row)); }

  project(row) {
    if (!this.cols || this.cols === '*') return { ...row };
    if (typeof this.cols !== 'string') return { ...row };
    const out = {};
    for (const raw of this.cols.split(',')) {
      const col = raw.trim().replace(/"/g, '');
      if (col in row) out[col] = row[col];
    }
    return out;
  }

  run() {
    const rows = this.db.tables[this.table] || (this.db.tables[this.table] = []);
    if (this.db.failNext) {
      const err = this.db.failNext;
      this.db.failNext = null;
      return { data: null, error: err };
    }
    if (this.op === 'insert') {
      const inserts = Array.isArray(this.payload) ? this.payload : [this.payload];
      for (const item of inserts) {
        if (rows.some((r) => r.code !== undefined && r.code === item.code)) {
          return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } };
        }
      }
      for (const item of inserts) rows.unshift({ ...item });
      if (this.orderBy) rows.sort((a, b) => (a[this.orderBy.k] - b[this.orderBy.k]) * (this.orderBy.ascending ? 1 : -1));
      const projected = inserts.map((i) => this.project(rows.find((r) => r.code === i.code)));
      return this.one
        ? { data: projected[0] || null, error: null }
        : { data: this.wantsRows ? projected : null, error: null };
    }
    let matched = rows.filter((row) => this.matches(row));
    if (this.orderBy) {
      matched = matched.slice().sort((a, b) =>
        (a[this.orderBy.k] > b[this.orderBy.k] ? 1 : a[this.orderBy.k] < b[this.orderBy.k] ? -1 : 0) *
        (this.orderBy.ascending ? 1 : -1)
      );
    }
    if (this.limitN !== null) matched = matched.slice(0, this.limitN);
    if (this.op === 'delete') {
      for (const row of matched) {
        const idx = rows.indexOf(row);
        if (idx >= 0) rows.splice(idx, 1);
      }
      return { data: this.wantsRows ? matched.map((r) => this.project(r)) : null, error: null };
    }
    if (this.op === 'update') {
      const updated = [];
      for (const row of matched) {
        Object.assign(row, this.payload);
        updated.push(this.project(row));
      }
      if (this.one) {
        if (this.one === 'single' && updated.length !== 1) return { data: null, error: { code: 'PGRST116' } };
        return { data: updated[0] || null, error: null };
      }
      return { data: this.wantsRows ? updated : null, error: null };
    }
    if (this.one) {
      if (this.one === 'single' && matched.length !== 1) return { data: null, error: { code: 'PGRST116' } };
      return { data: matched[0] ? this.project(matched[0]) : null, error: null };
    }
    return { data: matched.map((r) => this.project(r)), error: null };
  }
}

function createFakeDb() {
  return {
    tables: { coupons: [], orders: [] },
    failNext: null,
    from(table) {
      return {
        select: (cols) => new Query(this, table, 'select').select(cols),
        insert: (payload) => new Query(this, table, 'insert', payload),
        update: (payload) => new Query(this, table, 'update', payload),
        delete: () => new Query(this, table, 'delete'),
      };
    },
  };
}

module.exports = { createFakeDb };
