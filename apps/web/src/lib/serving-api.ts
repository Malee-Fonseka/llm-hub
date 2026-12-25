import { z } from "zod";
import { apiFetch } from "@/lib/api";

// Applications, API keys, models and aliases (API.md §2). Answers are checked; unknown fields are
// dropped.

const AppSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  keyCount: z.number(),
  activeKeyCount: z.number(),
  lastUsedAt: z.number().nullable(),
});
export type Application = z.infer<typeof AppSchema>;

const KeySchema = z.object({
  id: z.string(),
  name: z.string(),
  keyId: z.string(),
  last4: z.string(),
  allowedModels: z.array(z.string()).nullable(),
  rpmLimit: z.number(),
  monthlyTokenQuota: z.number().nullable(),
  expiresAt: z.number().nullable(),
  lastUsedAt: z.number().nullable(),
  status: z.enum(["active", "expired", "revoked"]),
});
export type ApiKey = z.infer<typeof KeySchema>;
/** Only the list has what each key has used this month (UTC, like the quota). */
const ListedKeySchema = KeySchema.extend({ monthRequests: z.number(), monthTokens: z.number() });
export type ListedKey = z.infer<typeof ListedKeySchema>;
/** Only the create answer has the full key. */
const CreatedKeySchema = KeySchema.extend({ key: z.string() });

/** What the owner sets on a key. */
export type KeySettings = Pick<
  ApiKey,
  "name" | "allowedModels" | "rpmLimit" | "monthlyTokenQuota" | "expiresAt"
>;

const StoredModelSchema = z.object({
  name: z.string(),
  installed: z.boolean(),
  exposed: z.boolean(),
  family: z.string().nullable(),
  parameterSize: z.string().nullable(),
  quantization: z.string().nullable(),
  sizeBytes: z.number().nullable(),
  capabilities: z.array(z.string()).nullable(),
  displayName: z.string().nullable(),
  contextLength: z.number(),
  maxOutputTokens: z.number(),
  defaultParams: z.object({
    temperature: z.number().optional(),
    top_p: z.number().optional(),
    seed: z.number().optional(),
    think: z.boolean().optional(),
  }),
  systemPrompt: z.string().nullable(),
});
const ModelSchema = StoredModelSchema.extend({
  loaded: z.boolean(),
  vramMb: z.number().nullable(),
  /** The most the model can use; null when the PC does not say. */
  maxContextLength: z.number().nullable(),
});
export type Model = z.infer<typeof ModelSchema>;
/** What the owner sets on a model; `defaultParams` is replaced as a whole. */
export type ModelSettings = Partial<
  Pick<
    Model,
    | "exposed"
    | "displayName"
    | "contextLength"
    | "maxOutputTokens"
    | "defaultParams"
    | "systemPrompt"
  >
>;
const ModelListSchema = z.object({ online: z.boolean(), items: z.array(ModelSchema) });
export type ModelList = z.infer<typeof ModelListSchema>;

const AliasSchema = z.object({ alias: z.string(), modelName: z.string() });
export type Alias = z.infer<typeof AliasSchema>;

const items = <T>(item: z.ZodType<T>) => z.object({ items: z.array(item) });
const part = encodeURIComponent; // model names contain `:` and `/`

export const appsApi = {
  list: async (signal: AbortSignal) =>
    (await apiFetch("GET", "/api/apps", { schema: items(AppSchema), signal })).items,
  get: (id: string, signal: AbortSignal) =>
    apiFetch("GET", `/api/apps/${part(id)}`, { schema: AppSchema, signal }),
  create: (body: { name: string; description: string | null }) =>
    apiFetch("POST", "/api/apps", { body, schema: AppSchema }),
  update: (id: string, body: { name?: string; description?: string | null }) =>
    apiFetch("PATCH", `/api/apps/${part(id)}`, { body, schema: AppSchema }),
  delete: (id: string) => apiFetch("DELETE", `/api/apps/${part(id)}`),
};

export const keysApi = {
  list: async (appId: string, signal: AbortSignal) =>
    (
      await apiFetch("GET", `/api/apps/${part(appId)}/keys`, {
        schema: items(ListedKeySchema),
        signal,
      })
    ).items,
  /** The answer holds the plaintext key: keep it out of every cache. */
  create: (appId: string, body: KeySettings) =>
    apiFetch("POST", `/api/apps/${part(appId)}/keys`, { body, schema: CreatedKeySchema }),
  update: (id: string, body: Partial<KeySettings>) =>
    apiFetch("PATCH", `/api/keys/${part(id)}`, { body, schema: KeySchema }),
  revoke: (id: string) => apiFetch("POST", `/api/keys/${part(id)}/revoke`, { schema: KeySchema }),
};

export const modelsApi = {
  list: (signal: AbortSignal) =>
    apiFetch("GET", "/api/models", { schema: ModelListSchema, signal }),
  update: (name: string, body: ModelSettings) =>
    apiFetch("PATCH", `/api/models/${part(name)}`, { body, schema: StoredModelSchema }),
  aliases: async (signal: AbortSignal) =>
    (await apiFetch("GET", "/api/aliases", { schema: items(AliasSchema), signal })).items,
  /** Creates the alias, or points an existing one to another model. */
  setAlias: ({ alias, modelName }: Alias) =>
    apiFetch("PUT", `/api/aliases/${part(alias)}`, { body: { modelName }, schema: AliasSchema }),
  deleteAlias: (alias: string) => apiFetch<undefined>("DELETE", `/api/aliases/${part(alias)}`),
};
