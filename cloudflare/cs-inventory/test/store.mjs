// D1 prepare/bind/batch subset. No disk databases, remote connections or external packages.
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
export function localDB() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(new URL('../migrations/0001_inventory.sql',import.meta.url),'utf8'));
  sqlite.exec(readFileSync(new URL('../migrations/0002_operations.sql',import.meta.url),'utf8'));
  sqlite.exec(readFileSync(new URL('../migrations/0003_lookup.sql',import.meta.url),'utf8'));
  return {
    sqlite,
    prepare(sql) {
      const statement = sqlite.prepare(sql);
      let params=[];
      return {
        bind(...args){params=args;return this;},
        all(){return {results:statement.all(...params)};}
      };
    },
    async batch(statements) {
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        const results=statements.map(s=>s.all());
        sqlite.exec('COMMIT');
        return results;
      } catch (err) {
        sqlite.exec('ROLLBACK'); throw err;
      }
    },
    close(){sqlite.close();}
  };
}
