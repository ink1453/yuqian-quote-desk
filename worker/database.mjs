export function database(query) {
  return {
    prepare(sql) {
      let index = 0;
      const statement = sql.replaceAll("?", () => "$" + ++index);
      return { bind(...args) {
        return {
          async first() { return (await query(statement, args))[0] ?? null; },
          async all() { return { results: await query(statement, args) }; },
        };
      } };
    },
  };
}
