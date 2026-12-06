/**
 * The store the tests use: an in-memory mock, so it has no roles and no policies. Anything the
 * migration says about row level security is invisible from here, which is how this bug ships.
 */
const tables = { tickets: [] };

export function insert(table, row) {
  const saved = { id: tables[table].length + 1, ...row };
  tables[table].push(saved);
  return saved;
}

export function all(table) {
  return [...tables[table]];
}
