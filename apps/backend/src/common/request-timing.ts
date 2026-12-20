import { AsyncLocalStorage } from "async_hooks";
import { Logger } from "@nestjs/common";
import type { NextFunction, Request, Response } from "express";

/**
 * Per-request timing (2026-12-20, performance work): how long the request took, how much of it was spent in SQL, how
 * many queries ran and how many new database connections had to be opened. Sent back as a `Server-Timing` header (shown
 * in the browser's DevTools → Network → Timing) and written as one log line per request:
 *
 *   HTTP GET /orders/:id 200 48ms db=12ms q=3 conn=0
 *
 * Only the route pattern is logged — never the query string, ids, tokens, emails or bodies. Queries slower than
 * SLOW_QUERY_MS (default 100) are logged with their string values replaced by '?'.
 */
interface RequestStats {
  dbMs: number;
  queries: number;
  connects: number;
  connectMs: number;
  connectStarts: number[];
}

const storage = new AsyncLocalStorage<RequestStats>();
const httpLogger = new Logger("HTTP");
const sqlLogger = new Logger("SQL");

const SLOW_QUERY_MS = Number(process.env.SLOW_QUERY_MS ?? 100) || 100;
/** LOG_SQL=true logs every query (local debugging only). */
const LOG_ALL_SQL = process.env.LOG_SQL === "true";

const now = () => performance.now();

/** Strings, numbers in quotes and long lists never reach the log. */
function redactSql(sql: string): string {
  return sql
    .replace(/^Executed \([^)]*\): /, "")
    .replace(/'(?:[^']|'')*'/g, "?")
    .replace(/\s+/g, " ")
    .slice(0, 600);
}

/** Sequelize `logging` (with `benchmark: true`): counts every query against the current request. */
export function recordQuery(sql: string, timingMs?: number): void {
  const ms = typeof timingMs === "number" ? timingMs : 0;
  const stats = storage.getStore();
  if (stats) {
    stats.dbMs += ms;
    stats.queries += 1;
  }
  if (LOG_ALL_SQL) sqlLogger.log(`${ms}ms ${redactSql(sql)}`);
  else if (ms >= SLOW_QUERY_MS) sqlLogger.warn(`slow query ${ms}ms: ${redactSql(sql)}`);
}

/** Sequelize beforeConnect / afterConnect hooks: time spent opening new connections (TLS + auth). */
export function connectStarted(): void {
  storage.getStore()?.connectStarts.push(now());
}

export function connectFinished(): void {
  const stats = storage.getStore();
  const started = stats?.connectStarts.shift();
  if (!stats || started === undefined) return;
  stats.connects += 1;
  stats.connectMs += now() - started;
}

/** The route as declared (e.g. /orders/:id), else the path with ids masked. */
function routeOf(req: Request): string {
  const declared = (req.route as { path?: string } | undefined)?.path;
  if (declared) return `${req.baseUrl ?? ""}${declared}`;
  return req.path
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ":id")
    .replace(/\/\d+(?=\/|$)/g, "/:n")
    .slice(0, 120);
}

const fmt = (ms: number) => ms.toFixed(1);

/** Express middleware: register first in main.ts so it covers guards, the token check and the handler. */
export function requestTiming(req: Request, res: Response, next: NextFunction): void {
  if (req.method === "OPTIONS") return next();
  const started = now();
  const stats: RequestStats = { dbMs: 0, queries: 0, connects: 0, connectMs: 0, connectStarts: [] };

  // Node writes the headers through writeHead (also implicitly, from res.end), so this is the last moment to add one.
  const writeHead = res.writeHead;
  res.writeHead = function (this: Response, ...args: unknown[]) {
    if (!this.headersSent) {
      const parts = [
        `db;dur=${fmt(stats.dbMs)};desc="${stats.queries} queries, summed"`,
        ...(stats.connects ? [`conn;dur=${fmt(stats.connectMs)};desc="${stats.connects} new DB connections"`] : []),
        `app;dur=${fmt(now() - started)}`,
      ];
      this.setHeader("Server-Timing", parts.join(", "));
    }
    return (writeHead as (...a: unknown[]) => Response).apply(this, args);
  } as typeof res.writeHead;

  res.on("finish", () => {
    const total = now() - started;
    httpLogger.log(
      `${req.method} ${routeOf(req)} ${res.statusCode} ${Math.round(total)}ms db=${Math.round(stats.dbMs)}ms q=${stats.queries} conn=${stats.connects}${
        stats.connects ? `/${Math.round(stats.connectMs)}ms` : ""
      }`,
    );
  });

  storage.run(stats, next);
}
