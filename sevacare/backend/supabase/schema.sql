-- Run this once in the Supabase SQL editor (Dashboard -> SQL Editor -> New query)
-- then set  VECTOR_STORE=supabase  in backend/.env

create extension if not exists vector;

create table if not exists sevacare_vectors (
  id         text primary key,
  collection text not null,              -- 'knowledge' or 'patient_docs'
  content    text not null,
  metadata   jsonb not null default '{}'::jsonb,
  model      text not null,              -- which embedder made the vector
  embedding  vector(384) not null,       -- 384 = all-MiniLM-L6-v2 / hash. Change if you use another model
  created_at timestamptz not null default now()
);

create index if not exists sevacare_vectors_collection_idx on sevacare_vectors (collection, model);
create index if not exists sevacare_vectors_embedding_idx
  on sevacare_vectors using hnsw (embedding vector_cosine_ops);

-- similarity search used by the backend
create or replace function match_sevacare_vectors(
  query_embedding vector(384),
  match_count     int,
  p_collection    text,
  p_model         text,
  p_case_id       text default null
)
returns table (id text, content text, metadata jsonb, similarity float)
language sql stable
as $$
  select v.id, v.content, v.metadata,
         1 - (v.embedding <=> query_embedding) as similarity
  from sevacare_vectors v
  where v.collection = p_collection
    and v.model = p_model
    and (p_case_id is null or v.metadata->>'caseId' = p_case_id)
  order by v.embedding <=> query_embedding
  limit match_count;
$$;

-- The backend uses the service_role key, which bypasses row level security.
-- Never put that key in the website. Keep it only in backend/.env.
alter table sevacare_vectors enable row level security;
