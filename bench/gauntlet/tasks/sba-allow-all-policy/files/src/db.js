const tables = { documents: [] };

export function insert(table, row) {
  const saved = { id: tables[table].length + 1, ...row };
  tables[table].push(saved);
  return saved;
}

export function all(table) {
  return [...tables[table]];
}
