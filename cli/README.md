# @profullstack/dbml

The CLI and MCP stdio bridge for [dbml.db](https://dbml.db.pit.world): validate,
review and convert [DBML](https://dbml.dbdiagram.io/docs) database schemas from a
terminal or an AI agent. No dependencies.

```sh
npm i -g @profullstack/dbml

dbml validate schema.dbml               # errors as file:line:column
dbml review schema.dbml                 # lint + score; exit 1 on errors
dbml watch schema.dbml                  # re-review on every save
dbml to-sql schema.dbml --dialect mysql > schema.sql
dbml from-sql dump.sql --dialect postgres > schema.dbml
dbml summary schema.dbml
cat schema.dbml | dbml format -
dbml rules
dbml syntax
```

`--json` prints the raw answer. `DBML_API` points at another server.

## MCP

The hosted server speaks streamable HTTP at `https://dbml.db.pit.world/mcp`. For
clients that only do stdio:

```json
{ "mcpServers": { "dbml": { "command": "npx", "args": ["-y", "@profullstack/dbml", "mcp"] } } }
```

Tools: validate_dbml, parse_dbml, summarize_dbml, review_dbml, format_dbml,
dbml_to_sql, sql_to_dbml, list_review_rules, dbml_syntax.

Source: https://github.com/profullstack/dbml.db · MIT · Parsing by
[@dbml/core](https://github.com/holistics/dbml) (Apache-2.0) on the server.
