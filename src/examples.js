/**
 * Starter schemas for each kind DBML-X covers. Served at GET /api/v1/examples
 * and used by the editor's "New from template" menu.
 */
import { SAMPLE } from './pages.js';

export const DOCUMENT_EXAMPLE = `// DBML-X: a document database (MongoDB). Every collection is a Table whose
// Metadata says kind: 'collection'. Nested fields are quoted dotted paths,
// arrays end in [] and refs are references between documents.
Project shop {
  database_type: 'MongoDB'
}

Table customers {
  _id objectId [pk]
  email string [unique, not null]
  name string [not null]
  address object
  "address.city" string
  "address.country" string
  created_at date [not null]
}

Table orders {
  _id objectId [pk]
  customer_id objectId [not null, ref: > customers._id]
  status string [not null, note: 'pending | paid | shipped']
  items "object[]" [not null]
  "items[].sku" string [not null]
  "items[].qty" int [not null]
  "items[].price" decimal [not null]
  tags "string[]"
  total decimal [not null]
  created_at date [not null]

  indexes {
    customer_id
    (status, created_at)
  }
}

Metadata Table customers {
  kind: 'collection'
}

Metadata Table orders {
  kind: 'collection'
  validation: 'strict'
}
`;

export const VECTOR_EXAMPLE = `// DBML-X: a vector index for retrieval (RAG). A Table whose Metadata says
// kind: 'vector' has one vector(n) column; the other columns are payload you
// can filter on. Export to pgvector, Qdrant, Pinecone or MongoDB Atlas.
Project docs_search {
  database_type: 'PostgreSQL'
}

Table documents {
  id uuid [pk]
  title text [not null]
  url text [unique]
  created_at timestamp [not null, default: \`now()\`]
}

Table chunks {
  id uuid [pk]
  document_id uuid [not null, ref: > documents.id]
  content text [not null]
  embedding vector(1536) [not null]
  lang varchar(8)

  indexes {
    document_id
    lang
  }
}

Metadata Table chunks {
  kind: 'vector'
  metric: 'cosine'
  index: 'hnsw'
}
`;

export const EXAMPLES = {
  sql: { label: 'SQL (PostgreSQL)', filename: 'sql.dbml', dbml: SAMPLE },
  document: { label: 'Document (MongoDB)', filename: 'documents.dbml', dbml: DOCUMENT_EXAMPLE },
  vector: { label: 'Vector (pgvector, Qdrant, Pinecone)', filename: 'vectors.dbml', dbml: VECTOR_EXAMPLE },
};
