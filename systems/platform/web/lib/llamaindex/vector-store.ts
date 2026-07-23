import "server-only";

import { SupabaseVectorStore } from "@llamaindex/supabase";
import { VectorStoreIndex } from "llamaindex";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { getOllamaConfig } from "./config";

let store: SupabaseVectorStore | null = null;
let index: VectorStoreIndex | null = null;

export function createVectorStore() {
  if (store) return store;
  store = new SupabaseVectorStore({
    client: createAdminSupabase(),
    table: "llamaindex_nodes",
  });
  return store;
}

export async function createPublishedVectorIndex() {
  if (index) return index;
  index = await VectorStoreIndex.fromVectorStore(createVectorStore());
  return index;
}
