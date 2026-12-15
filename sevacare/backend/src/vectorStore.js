// The vector database.
//
//   local    : vectors saved in data/vectors.json (no setup, fine for a demo)
//   supabase : Postgres + pgvector (run supabase/schema.sql once)
//
// Both drivers have the same four functions, so the rest of the app does not
// care which one is used:   upsert, query, count, removeWhere

import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";

/* =====================================================================
   LOCAL DRIVER
===================================================================== */

function createLocalStore() {

  const items = new Map();   // id -> { id, collection, text, metadata, vector, model }
  let loaded = false;
  let timer = null;

  function load() {

    if (loaded) {
      return;
    }

    loaded = true;

    try {
      if (fs.existsSync(config.vector.file)) {
        const list = JSON.parse(fs.readFileSync(config.vector.file, "utf8"));
        list.forEach(function (item) { items.set(item.id, item); });
      }
    } catch (err) {
      console.error("Could not read vectors.json, starting empty:", err.message);
    }
  }

  function writeNow() {
    fs.mkdirSync(path.dirname(config.vector.file), { recursive: true });
    const tmp = config.vector.file + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(Array.from(items.values())));
    fs.renameSync(tmp, config.vector.file);
  }

  function save() {
    if (timer) {
      return;
    }
    timer = setTimeout(function () {
      timer = null;
      writeNow();
    }, 500);
  }

  function dot(a, b) {
    let sum = 0;
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) {
      sum += a[i] * b[i];
    }
    return sum;
  }

  return {

    name: "local file",

    async upsert(list) {
      load();
      list.forEach(function (item) {
        items.set(item.id, {
          id: item.id,
          collection: item.collection,
          text: item.text,
          metadata: item.metadata || {},
          model: item.model,
          vector: item.vector.map(function (v) { return Math.round(v * 10000) / 10000; })
        });
      });
      save();
    },

    async query({ collection, vector, model, k = 4, caseId = null }) {

      load();

      const scored = [];

      for (const item of items.values()) {

        if (item.collection !== collection || item.model !== model) {
          continue;
        }

        if (caseId && item.metadata.caseId !== caseId) {
          continue;
        }

        scored.push({
          id: item.id,
          text: item.text,
          metadata: item.metadata,
          score: dot(vector, item.vector)
        });
      }

      scored.sort(function (a, b) { return b.score - a.score; });

      return scored.slice(0, k);
    },

    async count({ collection, model }) {
      load();
      let n = 0;
      for (const item of items.values()) {
        if (item.collection === collection && (!model || item.model === model)) {
          n++;
        }
      }
      return n;
    },

    async removeWhere({ collection, caseId = null }) {
      load();
      for (const [id, item] of items) {
        if (item.collection !== collection) {
          continue;
        }
        if (caseId && item.metadata.caseId !== caseId) {
          continue;
        }
        items.delete(id);
      }
      save();
    },

    async flush() {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (loaded) {
        writeNow();
      }
    }
  };
}


/* =====================================================================
   SUPABASE (pgvector) DRIVER
===================================================================== */

async function createSupabaseStore() {

  const { createClient } = await import("@supabase/supabase-js");

  const client = createClient(config.vector.supabaseUrl, config.vector.supabaseKey, {
    auth: { persistSession: false }
  });

  const TABLE = "sevacare_vectors";

  function check(result, what) {
    if (result.error) {
      throw new Error("Supabase " + what + ": " + result.error.message);
    }
    return result;
  }

  return {

    name: "Supabase pgvector",

    async upsert(list) {

      const rows = list.map(function (item) {
        return {
          id: item.id,
          collection: item.collection,
          content: item.text,
          metadata: item.metadata || {},
          model: item.model,
          embedding: item.vector
        };
      });

      // send in pieces of 100 rows
      for (let i = 0; i < rows.length; i += 100) {
        check(await client.from(TABLE).upsert(rows.slice(i, i + 100)), "upsert");
      }
    },

    async query({ collection, vector, model, k = 4, caseId = null }) {

      const result = check(await client.rpc("match_sevacare_vectors", {
        query_embedding: vector,
        match_count: k,
        p_collection: collection,
        p_model: model,
        p_case_id: caseId
      }), "search");

      return (result.data || []).map(function (row) {
        return {
          id: row.id,
          text: row.content,
          metadata: row.metadata,
          score: row.similarity
        };
      });
    },

    async count({ collection, model }) {

      let q = client.from(TABLE).select("id", { count: "exact", head: true }).eq("collection", collection);

      if (model) {
        q = q.eq("model", model);
      }

      return check(await q, "count").count || 0;
    },

    async removeWhere({ collection, caseId = null }) {

      let q = client.from(TABLE).delete().eq("collection", collection);

      if (caseId) {
        q = q.eq("metadata->>caseId", caseId);
      }

      check(await q, "delete");
    },

    async flush() {}
  };
}


/* =====================================================================
   Pick the driver
===================================================================== */

let storePromise = null;

export function getVectorStore() {

  if (!storePromise) {

    storePromise = (async function () {

      if (config.vector.store === "supabase") {

        if (!config.vector.supabaseUrl || !config.vector.supabaseKey) {
          console.warn("[vector] VECTOR_STORE=supabase but SUPABASE_URL / SUPABASE_SERVICE_KEY are missing. Using the local file store.");
          return createLocalStore();
        }

        try {
          return await createSupabaseStore();
        } catch (err) {
          console.warn("[vector] Supabase could not start (" + err.message + "). Using the local file store.");
          return createLocalStore();
        }
      }

      return createLocalStore();

    })();
  }

  return storePromise;
}
