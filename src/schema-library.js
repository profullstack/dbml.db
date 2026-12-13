import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { parse } from './dbml.js';
import { renderSvg } from './diagram.js';
import { EXAMPLES } from './examples.js';
import sources from './schema-library/sources.json' with { type: 'json' };

const snapshot = (filename) => readFileSync(new URL(`./schema-library/${filename}`, import.meta.url), 'utf8');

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
  {
    id: 'transit-gis',
    name: 'Transit routes and stops',
    description: 'PostGIS route lines and stop points with GiST indexes and ordered stops on each route.',
    topic: 'Geospatial', engine: 'PostgreSQL',
    tags: ['gis', 'postgis', 'map', 'transit', 'transport', 'geometry', 'spatial'],
    filename: EXAMPLES.gis.filename, dbml: EXAMPLES.gis.dbml,
  },
  {
    id: 'document-publishing',
    name: 'Document publishing and comments',
    description: 'MongoDB articles with embedded content blocks, tags, and references to authors and comments.',
    topic: 'Publishing', engine: 'MongoDB',
    tags: ['document', 'collection', 'nosql', 'cms', 'json', 'arrays'],
    filename: 'document-publishing.dbml', dbml: snapshot('document-publishing.dbml'),
  },
  {
    id: 'product-vectors',
    name: 'Product similarity with vectors',
    description: 'Qdrant product embeddings with HNSW and filters for category, brand, and stock.',
    topic: 'Search and AI', engine: 'Qdrant',
    tags: ['vector', 'embedding', 'semantic search', 'recommendations', 'e-commerce', 'hnsw'],
    filename: 'product-vectors.dbml', dbml: snapshot('product-vectors.dbml'),
  },
  {
    id: 'delivery-gis',
    name: 'Delivery hubs and service areas',
    description: 'PostGIS hub locations and coverage polygons for distance and point-in-area queries.',
    topic: 'Geospatial', engine: 'PostgreSQL',
    tags: ['gis', 'postgis', 'geography', 'polygon', 'logistics', 'spatial', 'map'],
    filename: 'delivery-gis.dbml', dbml: snapshot('delivery-gis.dbml'),
  },
];

const sampleDesigns = [
  ['e-commerce-platform-database', 'E-commerce platform', 'Commerce', 'Catalog, customers, orders, payments, and promotions.'],
  ['accounting-ledger-database', 'Accounting ledger', 'Finance', 'Accounts, journal entries, invoices, and payment records.'],
  ['hotel-reservation-system-database', 'Hotel reservations', 'Hospitality', 'Guests, reservations, rooms, staff, and hotel services.'],
  ['hospital-management', 'Hospital management', 'Healthcare', 'Patients, departments, appointments, treatments, and billing.'],
  ['inventory-control-management-system-database', 'Inventory control', 'Logistics', 'Products, suppliers, warehouses, and stock movements.'],
  ['real-estate-database', 'Real estate', 'Real estate', 'Properties, agents, clients, listings, and transactions.'],
  ['social-network-database', 'Social network', 'Community', 'Profiles, posts, comments, groups, and activity.'],
];

function sampleSchema([slug, name, topic, description]) {
  const id = `sample-${slug}`;
  const filename = `${id}.dbml`;
  return {
    id, name, topic, description, engine: 'SQL', tags: [], filename, dbml: snapshot(filename),
    source: {
      name: 'Database Sample',
      url: `https://databasesample.com/database/${slug}`,
      license: 'CC0 1.0',
      licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    },
  };
}

function publicSchema(source) {
  const base = `https://github.com/${source.repo}/blob/${source.revision}`;
  const filename = `${source.id}.dbml`;
  return {
    id: source.id, name: source.name, description: source.description,
    topic: source.topic, engine: source.engine, tags: source.tags, filename,
    dbml: snapshot(filename),
    source: {
      name: source.repo,
      url: `${base}/${source.file}`,
      license: source.license,
      licenseUrl: `${base}/${source.licenseFile}`,
    },
  };
}

const wikiMetadata = {
  topic: 'Wikidata',
  engine: 'SQL',
  description: 'Relational schema derived from Wikidata.',
  source: {
    name: 'WikiDBs 10k by Liane Vogel and Carsten Binnig',
    url: 'https://zenodo.org/records/8227452',
    license: 'CC BY 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
  },
};

function searchWords(text) {
  return text.normalize('NFKD').replace(/\p{M}/gu, '')
    .toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

const wikiSearchWords = searchWords(`${wikiMetadata.topic} ${wikiMetadata.engine} ${wikiMetadata.description} ${wikiMetadata.source.name}`);
const wikiColumns = 'id, name, tags, tableNames, relationshipCount';
let wikiDb;
function wikiCatalog() {
  if (!wikiDb) {
    const path = fileURLToPath(new URL('./schema-library/wikidbs.sqlite', import.meta.url));
    const db = new DatabaseSync(path, { readOnly: true });
    wikiDb = { db, size: db.prepare('SELECT count(*) AS size FROM schemas').get().size };
  }
  return wikiDb;
}

function wikiSchema({ tableNames, tags, ...record }) {
  const tables = JSON.parse(tableNames);
  return {
    ...record, ...wikiMetadata, tags: JSON.parse(tags),
    filename: `${record.id}.dbml`, tableNames: tables, tableCount: tables.length,
  };
}

let library;
function catalog() {
  if (library) return library;
  const curated = [...sources.map(publicSchema), ...starters, ...sampleDesigns.map(sampleSchema)].map(({ dbml, ...schema }) => {
    const result = parse(dbml);
    if (!result.valid) throw new Error(`Invalid schema library entry ${schema.id}: ${result.errors[0]?.message}`);
    const { model } = result;
    return {
      schema: {
        ...schema,
        tableCount: model.tables.length,
        relationshipCount: model.refs.length,
        tableNames: model.tables.map((table) => table.name),
      },
      dbml,
      model,
    };
  });
  const byId = new Map();
  const topics = new Set([wikiMetadata.topic]);
  const engines = new Set([wikiMetadata.engine]);
  for (const entry of curated) {
    const { schema } = entry;
    byId.set(schema.id, entry);
    topics.add(schema.topic);
    engines.add(schema.engine);
    const text = [
      schema.name, schema.description, schema.topic, schema.engine, schema.source?.name,
      ...schema.tags, ...schema.tableNames,
    ].join(' ');
    entry.searchable = searchWords(`${text} ${text.replace(/([a-z0-9])([A-Z])/g, '$1 $2')}`);
  }
  library = { entries: curated, byId, topics: [...topics].sort(), engines: [...engines].sort() };
  return library;
}

export function listLibrarySchemas({ q = '', topic = '', engine = '', page = '1' } = {}) {
  const { entries, topics, engines } = catalog();
  const terms = searchWords(q.slice(0, 160)).split(' ').filter(Boolean);
  const matches = entries.filter(({ schema, searchable }) => {
    return (!topic || schema.topic === topic) && (!engine || schema.engine === engine) &&
      terms.every((term) => searchable.includes(term));
  });
  const { db, size } = wikiCatalog();
  const includeWiki = (!topic || topic === wikiMetadata.topic) && (!engine || engine === wikiMetadata.engine);
  const wikiTerms = terms.filter((term) => !wikiSearchWords.includes(term));
  const where = wikiTerms.length ? `WHERE ${wikiTerms.map(() => 'instr(searchable, ?) > 0').join(' AND ')}` : '';
  const wikiTotal = includeWiki ? (where ? db.prepare(`SELECT count(*) AS size FROM schemas ${where}`).get(...wikiTerms).size : size) : 0;
  const total = matches.length + wikiTotal;
  const pageSize = 24;
  const requestedPage = Number(page);
  const lastPage = Math.max(1, Math.ceil(total / pageSize));
  const currentPage = Number.isSafeInteger(requestedPage) ? Math.min(Math.max(1, requestedPage), lastPage) : 1;
  const offset = (currentPage - 1) * pageSize;
  const schemas = matches.slice(offset, offset + pageSize).map(({ schema }) => schema);
  if (wikiTotal && schemas.length < pageSize) {
    const rows = db.prepare(`SELECT ${wikiColumns} FROM schemas ${where} ORDER BY rowid LIMIT ? OFFSET ?`)
      .all(...wikiTerms, pageSize - schemas.length, Math.max(0, offset - matches.length));
    schemas.push(...rows.map(wikiSchema));
  }
  return {
    schemas, total, catalogSize: entries.length + size, page: currentPage, pageSize, topics, engines,
  };
}

function wikiEntry(id) {
  const { db } = wikiCatalog();
  const row = db.prepare(`SELECT ${wikiColumns}, dbml FROM schemas JOIN documents USING (id) WHERE id = ?`).get(id);
  if (!row) return null;
  const { dbml, ...metadata } = row;
  return { schema: wikiSchema(metadata), dbml: gunzipSync(dbml).toString('utf8') };
}

export function librarySchema(id) {
  const entry = id.startsWith('wikidbs-') ? wikiEntry(id) : catalog().byId.get(id);
  if (!entry) return null;
  const { schema, dbml } = entry;
  const model = entry.model ?? parse(dbml).model;
  if (!model) throw new Error(`Invalid schema library entry ${id}`);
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
