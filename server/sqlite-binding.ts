import type { DatabaseSync } from "node:sqlite";
import type { Database, SqlValue, Statement } from "./match-database.ts";

type Write = {meta:{changes:number}};
type Intercept = (sql:string, write:()=>Write) => Write | Promise<Write>;

// Run the production queries and transactions on SQLite for a local game or a repeatable demo.
export function sqliteBinding(sqlite: DatabaseSync, aroundWrite?: Intercept): Database {
  const writes = new WeakMap<Statement,()=>Write>();
  return {
    prepare(sql) {
      const statement = sqlite.prepare(sql);
      return {bind(...args: SqlValue[]) {
        const values = args.map(arg => arg instanceof ArrayBuffer ? new Uint8Array(arg) : arg);
        const write = () => ({meta:{changes:Number(statement.run(...values).changes)}});
        const bound: Statement = {
          async first<T>() { return (statement.get(...values) as T|undefined) ?? null; },
          async all<T>() { return {results:statement.all(...values) as T[]}; },
          async run() { return aroundWrite ? aroundWrite(sql,write) : write(); },
        };
        writes.set(bound,write);
        return bound;
      }};
    },
    async batch(statements) {
      sqlite.exec("BEGIN IMMEDIATE");
      try {
        const results = statements.map(stmt => writes.get(stmt)!());
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
}
