// Backend de la extensión de bases de datos: JSON-RPC 2.0, un mensaje por línea, por stdin/stdout.
//
// PostgreSQL, MySQL/MariaDB y SQLite. SQLite viene con Node (`node:sqlite`); los drivers de
// Postgres y MySQL (`pg`, `mysql2`) se instalan la primera vez que hacen falta, en la carpeta
// de datos de la extensión. Las conexiones se guardan en el storage de la app y las
// contraseñas en el llavero del sistema, nunca en el storage.
//
// Es un solo proceso para todos los proyectos (`scope: global`): una base es la misma desde
// cualquier carpeta. La persona y sus agentes usan las mismas conexiones, y lo que hace uno
// lo ve el otro en vivo (eventos `activity` y `changed`).
import { execFile, spawn } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";

// ------------------------------------------------------------------ protocolo

let nextId = 1;
const waiting = new Map();
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
const notify = (method, params) => send({ method, params });
const emit = (event, data, view) => notify("ui/emit", view ? { event, data, view } : { event, data });
const log = (...parts) => console.error("[database]", ...parts);

const host = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    waiting.set(id, { resolve, reject });
    send({ id, method: `host/${method}`, params });
  });

/** Lo que hizo alguien: la vista lo resalta y, si fue un agente, avisa. */
const activity = (by, action, target, conn) => emit("activity", { by, action, target, conn });

// ------------------------------------------------------------------ drivers

const DATA = process.env.CONTROLCODE_EXT_DATA || path.join(os.homedir(), ".controlcode", "extensions", "data", "controlcode.database");
const DRIVERS = { pg: "pg@8", mysql2: "mysql2@3" };
const loaded = {};
let installing = null;

/** `pg` o `mysql2`, instalados la primera vez en la carpeta de datos. */
async function driver(name) {
  if (loaded[name]) return loaded[name];
  const require = createRequire(path.join(DATA, "package.json"));
  try {
    loaded[name] = require(name);
    return loaded[name];
  } catch {}
  installing ??= install().finally(() => (installing = null));
  await installing;
  loaded[name] = require(name);
  return loaded[name];
}

/** Instala los dos drivers de una vez, con un candado: dos procesos no instalan a la vez. */
async function install() {
  fs.mkdirSync(DATA, { recursive: true });
  const lock = path.join(DATA, ".installing");
  for (let i = 0; ; i++) {
    try {
      fs.mkdirSync(lock);
      break;
    } catch {
      // Un candado de hace más de 5 minutos es de una instalación que murió.
      const age = Date.now() - (fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? 0);
      if (age > 300_000) fs.rmSync(lock, { recursive: true, force: true });
      else if (i > 600) throw new Error("another install of the database drivers is stuck");
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  try {
    const require = createRequire(path.join(DATA, "package.json"));
    const missing = Object.entries(DRIVERS).filter(([name]) => {
      try {
        require.resolve(name);
        return false;
      } catch {
        return true;
      }
    });
    if (!missing.length) return;
    const specs = missing.map(([, spec]) => spec);
    log(`installing ${specs.join(", ")} in ${DATA}`);
    emit("install", { state: "running", packages: specs });
    const npm = process.platform === "win32" ? "npm.cmd" : "npm";
    await new Promise((resolve, reject) => {
      const child = spawn(npm, ["install", "--prefix", DATA, "--no-audit", "--no-fund", "--loglevel=error", ...specs], {
        stdio: ["ignore", "pipe", "pipe"],
        shell: process.platform === "win32",
        windowsHide: true,
      });
      let err = "";
      child.stdout.on("data", (d) => process.stderr.write(d));
      child.stderr.on("data", (d) => {
        err += d;
        process.stderr.write(d);
      });
      child.on("error", (e) => reject(new Error(`could not run npm to install the database drivers: ${e.message}`)));
      child.on("close", (code) =>
        code === 0 ? resolve() : reject(new Error(`npm install ${specs.join(" ")} failed:\n${err.trim().split("\n").slice(-5).join("\n")}`)),
      );
    });
    emit("install", { state: "done", packages: specs });
  } catch (e) {
    emit("install", { state: "failed", error: e.message });
    throw e;
  } finally {
    fs.rmSync(lock, { recursive: true, force: true });
  }
}

let sqliteModule;
async function sqlite() {
  if (sqliteModule) return sqliteModule;
  try {
    // Sin el aviso de "experimental" en cada arranque: ya se sabe.
    const quiet = process.emitWarning;
    process.emitWarning = (w, ...rest) => (String(w).includes("SQLite") ? undefined : quiet.call(process, w, ...rest));
    sqliteModule = await import("node:sqlite");
    return sqliteModule;
  } catch {
    throw new Error(`SQLite needs Node 22.5 or newer (this is ${process.version})`);
  }
}

// ------------------------------------------------------------------ conexiones guardadas

const ENGINES = ["postgres", "mysql", "sqlite"];
const DEFAULT_PORT = { postgres: 5432, mysql: 3306 };

async function saved() {
  return (await host("storage.get", { key: "connections", scope: "global" })) ?? [];
}

async function store(list) {
  await host("storage.set", { key: "connections", value: list, scope: "global" });
}

const secretKey = (id) => `password/${id}`;

/** Una conexión por id o por nombre; si hay una sola, no hace falta decir cuál. */
async function find(ref) {
  const list = await saved();
  if (!ref) {
    if (list.length === 1) return list[0];
    if (!list.length) throw new Error("There are no database connections yet. Ask the user to add one in the Database panel.");
    throw new Error(`Say which connection: ${list.map((c) => c.name).join(", ")}`);
  }
  const wanted = String(ref).toLowerCase();
  const found = list.find((c) => c.id === ref) ?? list.find((c) => c.name.toLowerCase() === wanted);
  if (!found) throw new Error(`No connection named "${ref}". There are: ${list.map((c) => c.name).join(", ") || "none"}`);
  return found;
}

function clean(input, previous = {}) {
  const engine = input.engine ?? previous.engine;
  if (!ENGINES.includes(engine)) throw new Error(`engine must be one of ${ENGINES.join(", ")}`);
  const name = String(input.name ?? previous.name ?? "").trim();
  if (!name) throw new Error("the connection needs a name");
  const conn = { id: previous.id ?? `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, name, engine };
  if (engine === "sqlite") {
    conn.file = String(input.file ?? previous.file ?? "").trim();
    if (!conn.file) throw new Error("SQLite needs the path to the database file");
  } else {
    conn.host = String(input.host ?? previous.host ?? "127.0.0.1").trim() || "127.0.0.1";
    conn.port = Number(input.port ?? previous.port ?? DEFAULT_PORT[engine]) || DEFAULT_PORT[engine];
    conn.user = String(input.user ?? previous.user ?? "").trim();
    conn.database = String(input.database ?? previous.database ?? "").trim();
    conn.ssl = Boolean(input.ssl ?? previous.ssl ?? false);
  }
  return conn;
}

const isLocal = (h) => ["127.0.0.1", "localhost", "::1", "0.0.0.0"].includes(String(h).toLowerCase());

const describe = (c) => (c.engine === "sqlite" ? c.file : `${c.user ? c.user + "@" : ""}${c.host}:${c.port}${c.database ? "/" + c.database : ""}`);

// ------------------------------------------------------------------ motores

/** Estado de cada conexión: `ok`, `error` (con el mensaje) o sin probar. */
const status = new Map();
const pools = new Map();
const IDLE_MS = 5 * 60_000;

function setStatus(id, state, error) {
  const before = status.get(id);
  if (before?.state === state && before?.error === error) return;
  status.set(id, { state, error });
  emit("status", { id, state, error });
}

/** El adaptador de una conexión, abierto si hace falta. Se cierra solo si no se usa. */
async function open(conn) {
  let entry = pools.get(conn.id);
  if (entry && entry.signature !== JSON.stringify(conn)) {
    await close(conn.id);
    entry = null;
  }
  if (!entry) {
    const password = conn.engine === "sqlite" ? null : await host("secrets.get", { key: secretKey(conn.id) }).catch(() => null);
    const adapter = await ADAPTERS[conn.engine](conn, password ?? undefined);
    entry = { adapter, signature: JSON.stringify(conn), timer: null };
    pools.set(conn.id, entry);
  }
  clearTimeout(entry.timer);
  entry.timer = setTimeout(() => void close(conn.id), IDLE_MS);
  return entry.adapter;
}

async function close(id) {
  const entry = pools.get(id);
  if (!entry) return;
  pools.delete(id);
  clearTimeout(entry.timer);
  await entry.adapter.close().catch(() => {});
}

/** Corre algo contra una conexión y deja su estado al día. */
async function using(conn, work) {
  try {
    const adapter = await open(conn);
    const result = await work(adapter);
    setStatus(conn.id, "ok");
    return result;
  } catch (e) {
    // Un error de SQL no es un error de la conexión.
    if (!e.sql) {
      setStatus(conn.id, "error", e.message);
      await close(conn.id);
    }
    throw e;
  }
}

/** Una celda, como la puede mostrar cualquiera: texto, número, booleano o null. */
function cell(value) {
  if (value == null) return null;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return isNaN(value) ? String(value) : value.toISOString();
  if (value instanceof Uint8Array) {
    const hex = Buffer.from(value.subarray(0, 64)).toString("hex");
    return `\\x${hex}${value.length > 64 ? `… (${value.length} bytes)` : ""}`;
  }
  return JSON.stringify(value);
}

/** Un error de SQL con la línea y la columna, si el motor dijo dónde. */
function sqlError(e, sql, offset) {
  const parts = [e.message];
  if (offset != null && offset > 0) {
    const before = sql.slice(0, offset - 1).split("\n");
    const line = before.length;
    const col = before[before.length - 1].length + 1;
    const text = sql.split("\n")[line - 1] ?? "";
    parts.push(`at line ${line}, column ${col}:\n  ${text}\n  ${" ".repeat(Math.max(0, col - 1))}^`);
  }
  if (e.detail) parts.push(`Detail: ${e.detail}`);
  if (e.hint) parts.push(`Hint: ${e.hint}`);
  const err = new Error(parts.join("\n"));
  err.sql = true;
  err.code = undefined;
  return err;
}

/** ¿Es una sola sentencia que devuelve filas? Esas se pueden leer de a poco. */
function isSelect(sql) {
  return /^(select|with|values|table|show|explain|describe|desc|pragma)\b/i.test(stripComments(sql).trim()) && statementCount(sql) === 1;
}

function stripComments(sql) {
  return sql.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
}

/** Cuántas sentencias hay, sin contar los `;` de adentro de textos, identificadores o comentarios. */
function statementCount(sql) {
  let count = 0;
  let current = "";
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'" || ch === '"' || ch === "`") {
      const end = sql.indexOf(ch, i + 1);
      i = end === -1 ? sql.length : end;
      current += "x";
    } else if (ch === "-" && sql[i + 1] === "-") {
      const end = sql.indexOf("\n", i);
      i = end === -1 ? sql.length : end;
    } else if (ch === "/" && sql[i + 1] === "*") {
      const end = sql.indexOf("*/", i + 2);
      i = end === -1 ? sql.length : end + 1;
    } else if (ch === ";") {
      if (current.trim()) count++;
      current = "";
    } else current += ch;
  }
  return count + (current.trim() ? 1 : 0);
}

/** Un error de quien pidió (SQL mal escrito, una fila que no está): la conexión anda bien. */
const userError = (message) => Object.assign(new Error(message), { sql: true });

const MAX_ROWS = 200;
/** Lo que ve un agente si no pide más: suficiente para entender los datos sin llenarle el contexto. */
const AGENT_ROWS = 50;

const ADAPTERS = {
  async postgres(conn, password) {
    const pg = await driver("pg");
    // Fechas y horas tal cual las da la base: convertirlas a Date les cambia la zona horaria.
    for (const oid of [1082, 1083, 1114, 1184, 1266]) pg.types.setTypeParser(oid, (s) => s);
    const pool = new pg.Pool({
      host: conn.host,
      port: conn.port,
      user: conn.user || undefined,
      password,
      database: conn.database || undefined,
      ssl: conn.ssl ? { rejectUnauthorized: false } : false,
      max: 4,
      idleTimeoutMillis: 60_000,
      connectionTimeoutMillis: 10_000,
      application_name: "Control Code",
    });
    pool.on("error", (e) => log("pool:", e.message));
    // La promesa, no el mapa: las columnas de un resultado preguntan todas a la vez, y con el
    // mapa a medio llenar las primeras recibían el número del tipo en vez de su nombre.
    let types = null;
    const typeName = async (client, oid) => {
      types ??= client.query("SELECT oid, typname FROM pg_type").then(
        (r) => new Map(r.rows.map((row) => [Number(row.oid), row.typname])),
        (e) => ((types = null), Promise.reject(e)),
      );
      return (await types).get(Number(oid)) ?? String(oid);
    };
    const columns = async (client, fields) => Promise.all(fields.map(async (f) => ({ name: f.name, type: await typeName(client, f.dataTypeID) })));

    return {
      quote: (id) => `"${String(id).replace(/"/g, '""')}"`,
      placeholder: (i) => `$${i}`,
      async query(sql, { readOnly, maxRows = MAX_ROWS, timeoutMs = 30_000, params = [] } = {}) {
        const client = await pool.connect();
        let broken = false;
        try {
          // Leer va en una transacción de solo lectura; escribir no va en ninguna: hay
          // sentencias (CREATE DATABASE, VACUUM, … CONCURRENTLY) que no corren dentro de una.
          const ms = Math.max(1000, Math.floor(timeoutMs));
          if (readOnly) await client.query(`BEGIN READ ONLY; SET LOCAL statement_timeout = ${ms}`);
          else await client.query(`SET statement_timeout = ${ms}`);
          let result;
          try {
            if (readOnly && isSelect(sql) && !params.length && /^\s*(select|with|values|table)\b/i.test(stripComments(sql))) {
              // Un cursor: de una tabla de millones se traen solo las filas que se muestran.
              // El texto tal cual (sacarle los comentarios rompería un '--' dentro de un texto).
              await client.query(`DECLARE cc_cursor NO SCROLL CURSOR FOR ${sql.trim().replace(/;\s*$/, "")}\n`);
              const r = await client.query({ text: `FETCH ${maxRows + 1} FROM cc_cursor`, rowMode: "array" });
              const truncated = r.rows.length > maxRows;
              result = { columns: await columns(client, r.fields), rows: r.rows.slice(0, maxRows).map((row) => row.map(cell)), truncated, command: "SELECT" };
            } else {
              const r = await client.query({ text: sql, values: params, rowMode: "array" });
              const last = Array.isArray(r) ? r.filter((x) => x.fields?.length).pop() ?? r[r.length - 1] : r;
              const affected = Array.isArray(r) ? r.reduce((n, x) => n + (x.rowCount ?? 0), 0) : r.rowCount;
              const rows = last.fields?.length ? last.rows : [];
              result = {
                columns: last.fields?.length ? await columns(client, last.fields) : [],
                rows: rows.slice(0, maxRows).map((row) => row.map(cell)),
                truncated: rows.length > maxRows,
                command: last.command,
                affected: last.fields?.length ? undefined : affected,
              };
            }
          } catch (e) {
            await client.query(readOnly ? "ROLLBACK" : "RESET statement_timeout").catch(() => (broken = true));
            if (e.code === "57014") throw Object.assign(new Error(`the query took longer than ${Math.round(timeoutMs / 1000)}s and was cancelled`), { sql: true });
            if (e.code === "25006") throw Object.assign(new Error(`${e.message}. This connection is in read-only mode here: use execute to change data.`), { sql: true });
            if (e.severity || e.code) throw sqlError(e, sql, e.position ? Number(e.position) : null);
            throw e;
          }
          await client.query(readOnly ? "ROLLBACK" : "RESET statement_timeout");
          return result;
        } finally {
          client.release(broken);
        }
      },
      async schemas() {
        const r = await pool.query(
          `SELECT nspname AS name FROM pg_namespace
           WHERE nspname NOT IN ('pg_catalog', 'information_schema') AND nspname NOT LIKE 'pg\\_toast%' AND nspname NOT LIKE 'pg\\_temp%'
           ORDER BY nspname = 'public' DESC, nspname`,
        );
        return r.rows.map((x) => x.name);
      },
      async tables(schema) {
        const r = await pool.query(
          `SELECT c.relname AS name,
                  CASE c.relkind WHEN 'v' THEN 'view' WHEN 'm' THEN 'materialized view' WHEN 'f' THEN 'foreign table' ELSE 'table' END AS type,
                  GREATEST(c.reltuples, -1)::bigint AS estimate
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'v', 'm', 'f') AND NOT c.relispartition
           ORDER BY c.relname`,
          [schema],
        );
        return r.rows.map((x) => ({ name: x.name, type: x.type, rows: Number(x.estimate) >= 0 ? Number(x.estimate) : null }));
      },
      async table(schema, name) {
        const cols = await pool.query(
          `SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type, NOT a.attnotnull AS nullable,
                  pg_get_expr(d.adbin, d.adrelid) AS "default"
           FROM pg_attribute a
           JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
           LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
           WHERE n.nspname = $1 AND c.relname = $2 AND a.attnum > 0 AND NOT a.attisdropped
           ORDER BY a.attnum`,
          [schema, name],
        );
        if (!cols.rows.length) throw Object.assign(new Error(`no table ${schema}.${name}`), { sql: true });
        const pk = await pool.query(
          `SELECT a.attname AS name FROM pg_index i
           JOIN pg_class c ON c.oid = i.indrelid JOIN pg_namespace n ON n.oid = c.relnamespace
           JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord) ON true
           JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum
           WHERE n.nspname = $1 AND c.relname = $2 AND i.indisprimary ORDER BY k.ord`,
          [schema, name],
        );
        const fks = await pool.query(
          `SELECT con.conname AS name, pg_get_constraintdef(con.oid) AS definition
           FROM pg_constraint con JOIN pg_class c ON c.oid = con.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = $1 AND c.relname = $2 AND con.contype = 'f' ORDER BY con.conname`,
          [schema, name],
        );
        const idx = await pool.query(`SELECT indexname AS name, indexdef AS definition FROM pg_indexes WHERE schemaname = $1 AND tablename = $2 ORDER BY indexname`, [schema, name]);
        return { columns: cols.rows, primaryKey: pk.rows.map((x) => x.name), foreignKeys: fks.rows, indexes: idx.rows };
      },
      async close() {
        await pool.end();
      },
    };
  },

  async mysql(conn, password) {
    const mysql = await driver("mysql2");
    const pool = mysql.createPool({
      host: conn.host,
      port: conn.port,
      user: conn.user || undefined,
      password,
      database: conn.database || undefined,
      ssl: conn.ssl ? { rejectUnauthorized: false } : undefined,
      // MySQL 8 pide la clave pública del servidor para la contraseña sin TLS. En la misma
      // máquina (un contenedor local) no hay nadie en el medio que la pueda cambiar; a un
      // servidor remoto hay que entrar con SSL.
      allowPublicKeyRetrieval: isLocal(conn.host),
      connectionLimit: 4,
      connectTimeout: 10_000,
      dateStrings: true,
      supportBigNumbers: true,
      bigNumberStrings: true,
      decimalNumbers: false,
    });
    const promised = pool.promise();
    // Los nombres del protocolo (`LONG`, `NEWDECIMAL`, `VAR_STRING`) a los de SQL.
    const FRIENDLY = { tiny: "tinyint", short: "smallint", long: "int", int24: "mediumint", longlong: "bigint", newdecimal: "decimal",
      var_string: "varchar", string: "char", var_char: "varchar", blob: "blob", tiny_blob: "tinyblob", medium_blob: "mediumblob", long_blob: "longblob" };
    const TYPES = Object.fromEntries(Object.entries(mysql.Types ?? {}).map(([k, v]) => [v, FRIENDLY[k.toLowerCase()] ?? k.toLowerCase()]));
    const getConn = () => new Promise((resolve, reject) => pool.getConnection((e, c) => (e ? reject(e) : resolve(c))));
    const run = (c, options, values) =>
      new Promise((resolve, reject) => c.query(options, values, (e, rows, fields) => (e ? reject(e) : resolve({ rows, fields }))));
    const mysqlErr = (e, sql) => {
      if (e.code === "PROTOCOL_SEQUENCE_TIMEOUT") return Object.assign(new Error("the query took too long and was cancelled"), { sql: true });
      if (!e.sqlMessage) return e;
      // MySQL dice dónde con "near '…' at line N": se agrega el texto de esa línea.
      const line = Number(/at line (\d+)/.exec(e.sqlMessage)?.[1]);
      const err = new Error(`${e.code}: ${e.sqlMessage}${line ? `\n  ${sql.split("\n")[line - 1] ?? ""}` : ""}`);
      err.sql = true;
      return err;
    };

    return {
      quote: (id) => `\`${String(id).replace(/`/g, "``")}\``,
      placeholder: () => "?",
      async query(sql, { readOnly, maxRows = MAX_ROWS, timeoutMs = 30_000, params = [] } = {}) {
        const c = await getConn();
        let destroyed = false;
        try {
          if (readOnly) await run(c, "START TRANSACTION READ ONLY");
          try {
            if (readOnly && isSelect(sql) && !params.length) {
              // Se leen las filas a medida que llegan y se corta al pasar el tope.
              const result = await new Promise((resolve, reject) => {
                const rows = [];
                let fields = [];
                let done = false;
                const q = c.query({ sql, rowsAsArray: true, timeout: timeoutMs });
                q.on("error", (e) => !done && ((done = true), reject(e)));
                q.on("fields", (f) => (fields = f ?? []));
                q.on("result", (row) => {
                  if (done) return;
                  rows.push(row);
                  if (rows.length > maxRows) {
                    done = true;
                    destroyed = true;
                    c.destroy();
                    resolve({ rows, fields });
                  }
                });
                q.on("end", () => !done && ((done = true), resolve({ rows, fields })));
              });
              const out = {
                columns: result.fields.map((f) => ({ name: f.name, type: TYPES[f.columnType] ?? String(f.columnType) })),
                rows: result.rows.slice(0, maxRows).map((row) => row.map(cell)),
                truncated: result.rows.length > maxRows,
                command: "SELECT",
              };
              if (!destroyed) await run(c, "ROLLBACK");
              return out;
            }
            const r = await run(c, { sql, rowsAsArray: true, timeout: timeoutMs }, params);
            const isRows = Array.isArray(r.rows);
            if (readOnly) await run(c, "ROLLBACK");
            return isRows
              ? {
                  columns: (r.fields ?? []).map((f) => ({ name: f.name, type: TYPES[f.columnType] ?? String(f.columnType) })),
                  rows: r.rows.slice(0, maxRows).map((row) => row.map(cell)),
                  truncated: r.rows.length > maxRows,
                  command: "SELECT",
                }
              : { columns: [], rows: [], affected: r.rows.affectedRows, command: sql.trim().split(/\s+/)[0].toUpperCase() };
          } catch (e) {
            if (!destroyed && readOnly) await run(c, "ROLLBACK").catch(() => {});
            if (e.code === "ER_CANT_EXECUTE_IN_READ_ONLY_TRANSACTION")
              throw Object.assign(new Error(`${e.sqlMessage.replace(/\.$/, "")}. This connection is in read-only mode here: use execute to change data.`), { sql: true });
            throw mysqlErr(e, sql);
          }
        } finally {
          if (!destroyed) c.release();
        }
      },
      async schemas() {
        const [rows] = await promised.query(
          "SELECT SCHEMA_NAME AS name FROM information_schema.SCHEMATA WHERE SCHEMA_NAME NOT IN ('mysql', 'sys', 'performance_schema', 'information_schema') ORDER BY SCHEMA_NAME = DATABASE() DESC, SCHEMA_NAME",
        );
        return rows.map((x) => x.name);
      },
      async tables(schema) {
        const [rows] = await promised.query(
          "SELECT TABLE_NAME AS name, IF(TABLE_TYPE = 'VIEW', 'view', 'table') AS type, TABLE_ROWS AS estimate FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME",
          [schema],
        );
        return rows.map((x) => ({ name: x.name, type: x.type, rows: x.estimate == null ? null : Number(x.estimate) }));
      },
      async table(schema, name) {
        const [cols] = await promised.query(
          `SELECT COLUMN_NAME AS name, COLUMN_TYPE AS type, IS_NULLABLE = 'YES' AS nullable, COLUMN_DEFAULT AS \`default\`, COLUMN_KEY AS \`key\`, EXTRA AS extra
           FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION`,
          [schema, name],
        );
        if (!cols.length) throw Object.assign(new Error(`no table ${schema}.${name}`), { sql: true });
        const [fks] = await promised.query(
          `SELECT CONSTRAINT_NAME AS name, GROUP_CONCAT(COLUMN_NAME ORDER BY ORDINAL_POSITION) AS cols,
                  REFERENCED_TABLE_SCHEMA AS rs, REFERENCED_TABLE_NAME AS rt, GROUP_CONCAT(REFERENCED_COLUMN_NAME ORDER BY ORDINAL_POSITION) AS rcols
           FROM information_schema.KEY_COLUMN_USAGE
           WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND REFERENCED_TABLE_NAME IS NOT NULL
           GROUP BY CONSTRAINT_NAME, REFERENCED_TABLE_SCHEMA, REFERENCED_TABLE_NAME`,
          [schema, name],
        );
        const [idx] = await promised.query(
          `SELECT INDEX_NAME AS name, NON_UNIQUE AS nonUnique, GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) AS cols
           FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? GROUP BY INDEX_NAME, NON_UNIQUE`,
          [schema, name],
        );
        return {
          columns: cols.map((c) => {
            const extra = String(c.extra ?? "").replace(/DEFAULT_GENERATED/i, "").trim();
            return { name: c.name, type: c.type + (extra ? ` ${extra}` : ""), nullable: Boolean(c.nullable), default: c.default };
          }),
          primaryKey: cols.filter((c) => c.key === "PRI").map((c) => c.name),
          foreignKeys: fks.map((f) => ({ name: f.name, definition: `FOREIGN KEY (${f.cols}) REFERENCES ${f.rs}.${f.rt}(${f.rcols})` })),
          indexes: idx.map((i) => ({ name: i.name, definition: `${i.nonUnique ? "INDEX" : "UNIQUE"} (${i.cols})` })),
        };
      },
      async close() {
        await promised.end();
      },
    };
  },

  async sqlite(conn) {
    const { DatabaseSync } = await sqlite();
    const file = conn.file.startsWith("~") ? path.join(os.homedir(), conn.file.slice(1)) : conn.file;
    if (!fs.existsSync(file)) throw new Error(`the SQLite file does not exist: ${file}`);
    const db = new DatabaseSync(file, { timeout: 5000 });
    const sqliteErr = (e) => Object.assign(new Error(e.message), { sql: true });

    return {
      quote: (id) => `"${String(id).replace(/"/g, '""')}"`,
      placeholder: () => "?",
      // SQLite corre en este proceso y no se puede cortar a mitad: el tope de filas protege la
      // memoria, pero una consulta muy lenta frena al backend hasta que termina.
      async query(sql, { readOnly, maxRows = MAX_ROWS, params = [] } = {}) {
        if (readOnly) db.exec("PRAGMA query_only = ON");
        try {
          const body = sql.trim();
          // Varias sentencias: `prepare` compila solo la primera y descarta el resto sin
          // avisar. `exec` las corre todas, en una transacción para que sea todo o nada.
          if (statementCount(body) > 1) {
            if (params.length) throw userError("parameters work with a single statement; run the statements one by one");
            const start = Number(db.prepare("SELECT total_changes() AS n").get().n);
            db.exec("BEGIN");
            try {
              db.exec(body);
              db.exec("COMMIT");
            } catch (e) {
              db.exec("ROLLBACK");
              throw e;
            }
            const end = Number(db.prepare("SELECT total_changes() AS n").get().n);
            return { columns: [], rows: [], affected: end - start, command: "SCRIPT" };
          }
          let stmt;
          try {
            stmt = db.prepare(body);
          } catch (e) {
            throw sqliteErr(e);
          }
          const columns = stmt.columns().map((c) => ({ name: c.name, type: (c.type ?? "").toLowerCase() || "any" }));
          if (!columns.length) {
            const r = stmt.run(...params);
            return { columns: [], rows: [], affected: Number(r.changes), command: body.split(/\s+/)[0].toUpperCase() };
          }
          stmt.setReturnArrays(true);
          const rows = [];
          for (const row of stmt.iterate(...params)) {
            rows.push(row.map(cell));
            if (rows.length > maxRows) break;
          }
          return { columns, rows: rows.slice(0, maxRows), truncated: rows.length > maxRows, command: "SELECT" };
        } catch (e) {
          if (e.sql) throw e;
          if (readOnly && /readonly/i.test(e.message)) throw Object.assign(new Error(`${e.message}. This connection is in read-only mode here: use execute to change data.`), { sql: true });
          throw sqliteErr(e);
        } finally {
          if (readOnly) db.exec("PRAGMA query_only = OFF");
        }
      },
      async schemas() {
        return ["main"];
      },
      async tables() {
        const rows = db.prepare("SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name").all();
        return rows.map((x) => ({ name: x.name, type: x.type, rows: null }));
      },
      async table(_schema, name) {
        const q = (s) => `"${s.replace(/"/g, '""')}"`;
        const cols = db.prepare(`PRAGMA table_info(${q(name)})`).all();
        if (!cols.length) throw Object.assign(new Error(`no table ${name}`), { sql: true });
        const fks = db.prepare(`PRAGMA foreign_key_list(${q(name)})`).all();
        const idx = db.prepare(`PRAGMA index_list(${q(name)})`).all();
        return {
          columns: cols.map((c) => ({ name: c.name, type: c.type || "any", nullable: !c.notnull && !c.pk, default: c.dflt_value })),
          primaryKey: cols.filter((c) => c.pk).sort((a, b) => a.pk - b.pk).map((c) => c.name),
          foreignKeys: fks.map((f) => ({ name: `fk_${f.id}`, definition: `FOREIGN KEY (${f.from}) REFERENCES ${f.table}(${f.to ?? "rowid"})` })),
          indexes: idx.map((i) => ({ name: i.name, definition: `${i.unique ? "UNIQUE" : "INDEX"} (${db.prepare(`PRAGMA index_info(${q(i.name)})`).all().map((c) => c.name).join(", ")})` })),
        };
      },
      async close() {
        db.close();
      },
    };
  },
};

// ------------------------------------------------------------------ Docker

/** Las bases que corren en contenedores, para agregarlas sin escribir nada. */
async function dockerDatabases() {
  const bin = await dockerBin();
  if (!bin) return [];
  let out;
  try {
    out = await exec(bin, ["ps", "--format", "{{json .}}"], 10_000);
  } catch {
    return [];
  }
  const found = out
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l))
    .map((c) => ({ c, engine: engineOf(c.Image) }))
    .filter((x) => x.engine);
  if (!found.length) return [];
  let details = [];
  try {
    details = JSON.parse(await exec(bin, ["inspect", ...found.map((x) => x.c.ID)], 10_000));
  } catch {}
  const list = await saved();
  return found.map(({ c, engine }) => {
    const d = details.find((x) => x.Id?.startsWith(c.ID)) ?? {};
    const env = Object.fromEntries((d.Config?.Env ?? []).map((e) => [e.slice(0, e.indexOf("=")), e.slice(e.indexOf("=") + 1)]));
    const inner = engine === "postgres" ? "5432/tcp" : "3306/tcp";
    const published = (d.NetworkSettings?.Ports?.[inner] ?? []).find((p) => p.HostPort);
    const port = published ? Number(published.HostPort) : null;
    const user = engine === "postgres" ? env.POSTGRES_USER || "postgres" : env.MYSQL_USER || env.MARIADB_USER || "root";
    const database = engine === "postgres" ? env.POSTGRES_DB || user : env.MYSQL_DATABASE || env.MARIADB_DATABASE || "";
    const password =
      engine === "postgres"
        ? env.POSTGRES_PASSWORD ?? null
        : user === "root"
          ? env.MYSQL_ROOT_PASSWORD ?? env.MARIADB_ROOT_PASSWORD ?? null
          : env.MYSQL_PASSWORD ?? env.MARIADB_PASSWORD ?? null;
    const project = d.Config?.Labels?.["com.docker.compose.project"];
    return {
      container: c.Names,
      image: c.Image,
      project: project ?? null,
      engine,
      host: "127.0.0.1",
      port,
      user,
      database,
      password,
      // Ya hay una conexión a ese puerto: no se vuelve a sugerir.
      added: port != null && list.some((x) => x.engine === engine && x.port === port && isLocal(x.host)),
    };
  });
}

function engineOf(image) {
  const name = image.split("@")[0].split(":")[0].split("/").pop();
  if (/^(postgres|postgis|timescaledb|pgvector)/.test(name)) return "postgres";
  if (/^(mysql|mariadb|percona)/.test(name)) return "mysql";
  return null;
}

let dockerBinCache;
async function dockerBin() {
  if (dockerBinCache !== undefined) return dockerBinCache;
  for (const bin of ["docker", "podman"]) {
    try {
      await exec(bin, ["--version"], 5000);
      return (dockerBinCache = bin);
    } catch {}
  }
  return (dockerBinCache = null);
}

function exec(bin, args, timeout) {
  return new Promise((resolve, reject) =>
    execFile(bin, args, { timeout, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (e, stdout, stderr) => (e ? reject(new Error((stderr || e.message).trim())) : resolve(stdout))),
  );
}

// ------------------------------------------------------------------ lo que se muestra

/** Filas como tabla de Markdown, para un agente: se lee mejor que JSON y gasta menos. */
function asText(result) {
  if (!result.columns.length) {
    return `${result.command ?? "OK"}${result.affected != null ? `: ${result.affected} row${result.affected === 1 ? "" : "s"} affected` : ""}`;
  }
  const esc = (v) => (v == null ? "NULL" : String(v).replace(/\|/g, "\\|").replace(/\n/g, "\\n").slice(0, 300));
  const lines = [`| ${result.columns.map((c) => c.name).join(" | ")} |`, `|${result.columns.map(() => "---").join("|")}|`];
  for (const row of result.rows) lines.push(`| ${row.map(esc).join(" | ")} |`);
  lines.push("");
  lines.push(`${result.rows.length} row${result.rows.length === 1 ? "" : "s"}${result.truncated ? ` (truncated: there are more; add a LIMIT/WHERE or raise max_rows)` : ""}`);
  return lines.join("\n");
}

function schemaText(conn, schema, tables) {
  const lines = [`${conn.name} (${conn.engine}) · schema ${schema}: ${tables.length} tables/views`];
  for (const t of tables) lines.push(`- ${t.name}${t.type !== "table" ? ` (${t.type})` : ""}${t.rows != null ? ` ~${t.rows} rows` : ""}`);
  return lines.join("\n");
}

function tableText(conn, schema, name, d) {
  const lines = [`${conn.name} · ${schema}.${name}`, "", "Columns:"];
  for (const c of d.columns) {
    lines.push(`- ${c.name} ${c.type}${c.nullable ? "" : " NOT NULL"}${c.default != null ? ` DEFAULT ${c.default}` : ""}${d.primaryKey.includes(c.name) ? " [PK]" : ""}`);
  }
  if (d.primaryKey.length) lines.push("", `Primary key: (${d.primaryKey.join(", ")})`);
  if (d.foreignKeys.length) lines.push("", "Foreign keys:", ...d.foreignKeys.map((f) => `- ${f.name}: ${f.definition}`));
  if (d.indexes.length) lines.push("", "Indexes:", ...d.indexes.map((i) => `- ${i.name}: ${i.definition}`));
  return lines.join("\n");
}

const withStatus = (c) => ({ ...c, describe: describe(c), status: status.get(c.id) ?? { state: "unknown" } });

/** Las tablas de un schema, o todas si la base es chica: lo que un agente pide primero. */
async function schemaTool(args) {
  const conn = await find(args.connection);
  return using(conn, async (db) => {
    const schemas = await db.schemas();
    const schema = args.schema ?? schemas[0];
    if (args.schema && !schemas.includes(args.schema)) throw userError(`no schema "${args.schema}". There are: ${schemas.join(", ")}`);
    if (args.table) {
      const [s, t] = args.table.includes(".") && !args.schema ? args.table.split(".", 2) : [schema, args.table];
      return tableText(conn, s, t, await db.table(s, t));
    }
    const tables = await db.tables(schema);
    let text = schemaText(conn, schema, tables);
    // Una base chica va entera: el agente se ahorra una llamada por tabla.
    if (tables.length <= 15) {
      for (const t of tables) text += "\n\n" + tableText(conn, schema, t.name, await db.table(schema, t.name));
    } else text += "\n\nPass table to see its columns, keys and indexes.";
    if (schemas.length > 1) text += `\n\nOther schemas: ${schemas.filter((s) => s !== schema).join(", ")}`;
    return text;
  });
}

// ------------------------------------------------------------------ tools de los agentes

async function tool(name, args) {
  switch (name) {
    case "connections": {
      const list = (await saved()).map(withStatus);
      const docker = (await dockerDatabases()).filter((d) => !d.added);
      const lines = list.length
        ? list.map((c) => `- ${c.name} (${c.engine}) ${c.describe}${c.status.state === "error" ? ` — ERROR: ${c.status.error}` : ""}`)
        : ["No saved connections."];
      if (docker.length) {
        lines.push("", "Databases running in Docker that are not added yet (ask the user to add them in the Database panel):");
        for (const d of docker) lines.push(`- ${d.container} (${d.engine}, ${d.image}) ${d.port ? `port ${d.port}` : "port not published"}`);
      }
      return lines.join("\n");
    }
    case "schema":
      return schemaTool(args);
    case "query": {
      const conn = await find(args.connection);
      if (typeof args.sql !== "string" || !args.sql.trim()) throw new Error("missing sql");
      const maxRows = Math.min(Math.max(1, Number(args.max_rows) || AGENT_ROWS), 2000);
      const started = Date.now();
      const result = await using(conn, (db) => db.query(args.sql, { readOnly: true, maxRows, params: args.params ?? [], timeoutMs: (Number(args.timeout_s) || 30) * 1000 }));
      activity("agent", "query", firstLine(args.sql), conn.id);
      emit("agent-result", { conn: conn.id, sql: args.sql, result, ms: Date.now() - started }, "query");
      return asText(result);
    }
    case "execute": {
      const conn = await find(args.connection);
      if (typeof args.sql !== "string" || !args.sql.trim()) throw new Error("missing sql");
      const result = await using(conn, (db) => db.query(args.sql, { readOnly: false, params: args.params ?? [], timeoutMs: (Number(args.timeout_s) || 60) * 1000 }));
      activity("agent", "execute", firstLine(args.sql), conn.id);
      emit("changed", { conn: conn.id });
      return asText(result);
    }
  }
  throw new Error(`unknown tool ${name}`);
}

const firstLine = (sql) => {
  const line = stripComments(sql).trim().split("\n")[0];
  return line.length > 80 ? line.slice(0, 77) + "…" : line;
};

// ------------------------------------------------------------------ lo que pide la interfaz

async function ui(method, p) {
  switch (method) {
    case "connections":
      return (await saved()).map(withStatus);
    case "docker":
      return dockerDatabases();
    case "save": {
      const list = await saved();
      const previous = p.id ? list.find((c) => c.id === p.id) : undefined;
      if (p.id && !previous) throw new Error("that connection no longer exists");
      const conn = clean(p, previous);
      if (list.some((c) => c.id !== conn.id && c.name.toLowerCase() === conn.name.toLowerCase())) throw new Error(`there is already a connection named "${conn.name}"`);
      // La contraseña: `undefined` la deja como estaba; "" la borra.
      if (conn.engine !== "sqlite" && p.password !== undefined) {
        if (p.password) await host("secrets.set", { key: secretKey(conn.id), value: String(p.password) });
        else await host("secrets.delete", { key: secretKey(conn.id) });
      }
      await store(previous ? list.map((c) => (c.id === conn.id ? conn : c)) : [...list, conn]);
      await close(conn.id);
      status.delete(conn.id);
      emit("connections", null);
      return withStatus(conn);
    }
    case "remove": {
      const list = await saved();
      await store(list.filter((c) => c.id !== p.id));
      await host("secrets.delete", { key: secretKey(p.id) }).catch(() => {});
      await close(p.id);
      status.delete(p.id);
      emit("connections", null);
      return null;
    }
    case "test": {
      // Probar sin guardar: una conexión de paso, que se cierra enseguida.
      const conn = clean({ ...p, name: p.name || "test" });
      let password = p.password;
      if (password === undefined && p.id) password = await host("secrets.get", { key: secretKey(p.id) }).catch(() => null);
      const db = await ADAPTERS[conn.engine](conn, password ?? undefined);
      try {
        const started = Date.now();
        await db.query(conn.engine === "sqlite" ? "SELECT sqlite_version()" : "SELECT version()", { readOnly: true });
        return { ok: true, ms: Date.now() - started };
      } finally {
        await db.close().catch(() => {});
      }
    }
    case "disconnect": {
      // Cierra su conexión; la próxima consulta la vuelve a abrir.
      await close(p.conn);
      status.delete(p.conn);
      emit("status", { id: p.conn, state: "unknown", error: undefined });
      return null;
    }
    case "connect": {
      const conn = await find(p.conn);
      return using(conn, async (db) => ({ schemas: await db.schemas() }));
    }
    case "tables": {
      const conn = await find(p.conn);
      return using(conn, (db) => db.tables(p.schema));
    }
    case "table": {
      const conn = await find(p.conn);
      return using(conn, (db) => db.table(p.schema, p.table));
    }
    case "run": {
      const conn = await find(p.conn);
      const started = Date.now();
      const result = await using(conn, (db) => db.query(p.sql, { readOnly: Boolean(p.readOnly), maxRows: Math.min(Number(p.maxRows) || 1000, 5000) }));
      if (result.affected != null || !result.columns.length) {
        activity("you", "execute", firstLine(p.sql), conn.id);
        emit("changed", { conn: conn.id });
      }
      return { ...result, ms: Date.now() - started };
    }
    case "browse":
      return browse(p);
    case "update":
    case "insert":
    case "delete":
      return editRow(method, p);
  }
  throw new Error(`unknown method ${method}`);
}

/** Una página de una tabla, con orden y filtro. El filtro es SQL de la persona: corre en una
 *  transacción de solo lectura. */
async function browse(p) {
  const conn = await find(p.conn);
  return using(conn, async (db) => {
    const info = await db.table(p.schema, p.table);
    const target = conn.engine === "sqlite" ? db.quote(p.table) : `${db.quote(p.schema)}.${db.quote(p.table)}`;
    const where = p.where?.trim() ? ` WHERE ${p.where.trim()}` : "";
    const limit = Math.min(Math.max(1, Number(p.limit) || 100), 1000);
    const offset = Math.max(0, Number(p.offset) || 0);
    const orderCol = info.columns.some((c) => c.name === p.orderBy) ? p.orderBy : info.primaryKey[0];
    const order = orderCol ? ` ORDER BY ${db.quote(orderCol)} ${p.desc ? "DESC" : "ASC"}` : "";
    const started = Date.now();
    const page = await db.query(`SELECT * FROM ${target}${where}${order} LIMIT ${limit} OFFSET ${offset}`, { readOnly: true, maxRows: limit });
    let total = null;
    try {
      const r = await db.query(`SELECT count(*) FROM ${target}${where}`, { readOnly: true, maxRows: 1, timeoutMs: 5000 });
      total = Number(r.rows[0]?.[0]);
    } catch {}
    return { ...page, ms: Date.now() - started, total, offset, limit, orderBy: orderCol ?? null, desc: Boolean(p.desc), info };
  });
}

/** Cambiar, agregar o borrar una fila de una tabla con clave primaria. */
async function editRow(kind, p) {
  const conn = await find(p.conn);
  const result = await using(conn, async (db) => {
    const info = await db.table(p.schema, p.table);
    if (kind !== "insert" && !info.primaryKey.length) throw userError(`${p.table} has no primary key: edit it with SQL`);
    const target = conn.engine === "sqlite" ? db.quote(p.table) : `${db.quote(p.schema)}.${db.quote(p.table)}`;
    const known = new Set(info.columns.map((c) => c.name));
    const values = [];
    const ph = () => db.placeholder(values.length);
    const pkWhere = () =>
      info.primaryKey
        .map((k) => {
          if (!(k in (p.pk ?? {}))) throw userError(`missing primary key value for ${k}`);
          values.push(p.pk[k]);
          return `${db.quote(k)} = ${ph()}`;
        })
        .join(" AND ");
    let sql;
    if (kind === "update") {
      const sets = Object.entries(p.set ?? {}).filter(([k]) => known.has(k));
      if (!sets.length) throw userError("nothing to change");
      const assigns = sets.map(([k, v]) => {
        values.push(v);
        return `${db.quote(k)} = ${ph()}`;
      });
      sql = `UPDATE ${target} SET ${assigns.join(", ")} WHERE ${pkWhere()}`;
    } else if (kind === "insert") {
      const entries = Object.entries(p.values ?? {}).filter(([k]) => known.has(k));
      if (!entries.length) sql = conn.engine === "mysql" ? `INSERT INTO ${target} () VALUES ()` : `INSERT INTO ${target} DEFAULT VALUES`;
      else {
        const marks = entries.map(([, v]) => {
          values.push(v);
          return ph();
        });
        sql = `INSERT INTO ${target} (${entries.map(([k]) => db.quote(k)).join(", ")}) VALUES (${marks.join(", ")})`;
      }
    } else sql = `DELETE FROM ${target} WHERE ${pkWhere()}`;
    const r = await db.query(sql, { readOnly: false, params: values });
    if (kind !== "insert" && r.affected === 0) throw userError("no row matched: someone may have changed or deleted it");
    return r;
  });
  activity("you", kind, `${p.table}`, conn.id);
  emit("changed", { conn: conn.id, table: p.table });
  return result;
}

// ------------------------------------------------------------------ comandos

async function command(id) {
  if (id === "refresh") {
    for (const key of [...pools.keys()]) await close(key);
    status.clear();
    dockerBinCache = undefined;
    emit("connections", null);
    const found = (await dockerDatabases()).filter((d) => !d.added).length;
    await host("ui.notify", { message: found ? `Reconnected. ${found} database${found === 1 ? "" : "s"} in Docker not added yet` : "Reconnected", level: "success" });
    return { docker: found };
  }
  if (id === "disconnect-all") {
    const n = pools.size;
    for (const key of [...pools.keys()]) await close(key);
    await host("ui.notify", { message: `Closed ${n} connection${n === 1 ? "" : "s"}`, level: "info" });
    return { closed: n };
  }
  throw new Error(`unknown command ${id}`);
}

// ------------------------------------------------------------------ bucle

async function handle(method, params) {
  switch (method) {
    case "initialize":
      return { capabilities: { tools: true, commands: true, ui: true } };
    case "tool/call":
      return tool(params.name, params.arguments ?? {});
    case "ui/call":
      return ui(params.method, params.params ?? {});
    case "command/execute":
      return command(params.id);
    case "shutdown":
      for (const key of [...pools.keys()]) await close(key);
      return {};
    default:
      throw Object.assign(new Error(`method not found: ${method}`), { code: -32601 });
  }
}

const input = readline.createInterface({ input: process.stdin });
input.on("close", async () => {
  await Promise.race([Promise.all([...pools.keys()].map(close)), new Promise((r) => setTimeout(r, 1000))]);
  process.exit(0);
});
input.on("line", async (line) => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return log("not JSON:", line);
  }
  if (message.id != null && !message.method) {
    const w = waiting.get(message.id);
    waiting.delete(message.id);
    if (message.error) w?.reject(new Error(message.error.message));
    else w?.resolve(message.result);
    return;
  }
  if (message.method === "exit") process.exit(0);
  if (message.id == null) return;
  try {
    send({ id: message.id, result: (await handle(message.method, message.params ?? {})) ?? null });
  } catch (e) {
    send({ id: message.id, error: { code: typeof e.code === "number" ? e.code : -32000, message: e.message } });
  }
});
