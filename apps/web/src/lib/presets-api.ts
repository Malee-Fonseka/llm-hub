import { z } from "zod";
import { apiFetch } from "@/lib/api";

// Presets (API.md "Chat and presets"): settings that chats can share.

const PresetSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** A suggestion for the page; it may not be available. */
  model: z.string(),
  systemPrompt: z.string().nullable(),
  params: z.object({
    temperature: z.number().optional(),
    top_p: z.number().optional(),
    max_tokens: z.number().optional(),
    think: z.boolean().optional(),
  }),
});
export type Preset = z.infer<typeof PresetSchema>;
export type PresetFields = Omit<Preset, "id">;

const at = (id: string) => `/api/presets/${encodeURIComponent(id)}`;

export const presetsApi = {
  list: async (signal: AbortSignal) => {
    const schema = z.object({ items: z.array(PresetSchema) });
    return (await apiFetch("GET", "/api/presets", { schema, signal })).items;
  },
  /** A new preset without `id`. */
  save: ({ id, fields }: { id: string | undefined; fields: PresetFields }) =>
    id === undefined
      ? apiFetch("POST", "/api/presets", { body: fields, schema: PresetSchema })
      : apiFetch("PATCH", at(id), { body: fields, schema: PresetSchema }),
  remove: (id: string) => apiFetch("DELETE", at(id)),
};
