import { z } from "zod";
import { apiFetch } from "@/lib/api";

// Operations on the PC's models (API.md "Models & aliases"). Each start answers with an id as soon as
// the PC was asked; what became of it is in the list.

const OpSchema = z.object({
  opId: z.string(),
  kind: z.enum(["pull", "delete", "load", "unload"]),
  target: z.string(),
  status: z.enum(["running", "succeeded", "failed"]),
  progress: z.object({ completed: z.number().optional(), total: z.number().optional() }).optional(),
  error: z.object({ code: z.string(), message: z.string() }).optional(),
  startedAt: z.number(),
  finishedAt: z.number().optional(),
});
export type ModelOp = z.infer<typeof OpSchema>;
const OpListSchema = z.object({ items: z.array(OpSchema) });
const StartedSchema = z.object({ opId: z.string() });

const model = (name: string) => `/api/models/${encodeURIComponent(name)}`;

export const opsApi = {
  /** The last 24 hours, the newest first. */
  list: async (signal: AbortSignal) =>
    (await apiFetch("GET", "/api/ops", { schema: OpListSchema, signal })).items,
  pull: (name: string) =>
    apiFetch("POST", "/api/models/pull", { body: { name }, schema: StartedSchema }),
  delete: (name: string) => apiFetch("DELETE", model(name), { schema: StartedSchema }),
  load: (name: string) => apiFetch("POST", `${model(name)}/load`, { schema: StartedSchema }),
  unload: (name: string) => apiFetch("POST", `${model(name)}/unload`, { schema: StartedSchema }),
  cancel: (opId: string) =>
    apiFetch("POST", `/api/ops/${encodeURIComponent(opId)}/cancel`, { schema: StartedSchema }),
};
