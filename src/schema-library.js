import { readFileSync } from 'node:fs';
import { parse } from './dbml.js';
import { renderSvg } from './diagram.js';
import { EXAMPLES } from './examples.js';
import sources from './schema-library/sources.json' with { type: 'json' };

const starters = [
  {
    id: 'starter-store',
    name: 'Small storefront',
    description: 'A compact relational starting point with customers, products, orders and line items.',
    topic: 'Commerce', engine: 'PostgreSQL',
    tags: ['starter', 'shop', 'e-commerce'],
    filename: 'storefront.dbml', dbml: EXAMPLES.sql.dbml,
  },
  {
    id: 'starter-documents',
    name: 'Document store',
    description: 'MongoDB customer and order collections with nested addresses, arrays and document references.',
    topic: 'Commerce', engine: 'MongoDB',
    tags: ['starter', 'nosql', 'e-commerce', 'json'],
    filename: EXAMPLES.document.filename, dbml: EXAMPLES.document.dbml,
  },
  {
    id: 'starter-vectors',
    name: 'Document search with vectors',
    description: 'A document and chunk model that stores embeddings for similarity search and retrieval.',
    topic: 'Search and AI', engine: 'PostgreSQL',
    tags: ['starter', 'pgvector', 'rag', 'embeddings', 'semantic search'],
    filename: EXAMPLES.vector.filename, dbml: EXAMPLES.vector.dbml,
  },
];

function publicSchema(source) {
  const base = `https://github.com/${source.repo}/blob/${source.revision}`;
  const filename = `${source.id}.dbml`;
  return {
    id: source.id, name: source.name, description: source.description,
    topic: source.topic, engine: source.engine, tags: source.tags, filename,
    dbml: readFileSync(new URL(`./schema-library/${filename}`, import.meta.url), 'utf8'),
    source: {
      name: source.repo,
      url: `${base}/${source.file}`,
      license: source.license,
      licenseUrl: `${base}/${source.licenseFile}`,
    },
  };
}

let library;
function entries() {
  if (library) return library;
  const parsed = [...sources.map(publicSchema), ...starters].map(({ dbml, ...schema }) => {
    const result = parse(dbml);
    if (!result.valid) throw new Error(`Invalid schema library entry ${schema.id}: ${result.errors[0]?.message}`);
    const { model } = result;
    return [schema.id, {
      schema: {
        ...schema,
        tableCount: model.tables.length,
        relationshipCount: model.refs.length,
        tableNames: model.tables.map((table) => table.name),
      },
      dbml,
      model,
    }];
  });
  library = new Map(parsed);
  return library;
}

export function listLibrarySchemas() {
  return [...entries().values()].map(({ schema }) => schema);
}

export function librarySchema(id) {
  const entry = entries().get(id);
  if (!entry) return null;
  const { schema, dbml, model } = entry;
  return {
    ...schema,
    dbml,
    svg: renderSvg(model),
    tables: model.tables.map(({ name, columns, indexes }) => {
      const indexedKeys = new Set(indexes.filter((index) => index.pk).flatMap((index) => index.columns));
      return {
        name,
        columns: columns.map(({ name, type, pk }) => ({ name, type, pk: pk || indexedKeys.has(name) })),
      };
    }),
  };
}
