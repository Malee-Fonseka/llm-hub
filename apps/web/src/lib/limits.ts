// What the Worker accepts in forms (`routes/api/{apps,models,chat-fields}.ts` and `services/models.ts` there, and
// `limits.ts` in the protocol package). Repeated because the SPA does not import Worker code;
// `test/limits.test.ts` compares them.

export const NAME_MAX = 64;
export const DESCRIPTION_MAX = 500;
export const RPM_DEFAULT = 20;
export const RPM_MAX = 1000;
export const QUOTA_MAX = 1_000_000_000;
export const ALLOWLIST_MAX = 50;
export const CONTEXT_MIN = 512;
export const CONTEXT_MAX = 131_072;
export const SYSTEM_PROMPT_MAX = 8_000;
export const MESSAGE_MAX = 32_000;
export const MODEL_NAME_PATTERN = /^[a-zA-Z0-9._:/-]{1,128}$/;
export const ALIAS_PATTERN = /^[a-z0-9][a-z0-9.-]{1,47}$/;
