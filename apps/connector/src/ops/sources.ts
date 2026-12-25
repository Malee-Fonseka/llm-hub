/** Where models may come from without a setting. Names without a host are in Ollama's own library. */
export const KNOWN_SOURCES = ["registry.ollama.ai", "ollama.com", "hf.co", "huggingface.co"];

const PART = /^\w[\w.-]*$/;
const PART_WITH_TAG = /^\w[\w.-]*(:\w[\w.-]*)?$/;

/**
 * Why this PC does not download the model, or undefined when it may. Ollama reads the first of three
 * parts as the address of a server, so a name alone could make the PC ask any server, also one in the
 * home network (SECURITY §12). `extra`: more hosts, from the PC's own settings. The hub cannot change them.
 */
export function sourceProblem(name: string, extra: readonly string[]): string | undefined {
  const parts = name.split("/");
  const model = parts.pop() ?? "";
  const host = parts.length === 2 ? parts.shift()?.toLowerCase() : undefined;
  // Everything else is not a name that Ollama's library has: "server:9000/x", "http://server/a/b".
  if (parts.length > 1 || !parts.every((p) => PART.test(p)) || !PART_WITH_TAG.test(model)) {
    return "This is not a model name that this PC downloads";
  }
  if (host === undefined || KNOWN_SOURCES.includes(host) || extra.includes(host)) return undefined;
  return `This PC does not download from ${host}. To allow it, add it to MODEL_SOURCES in the settings of the connector`;
}
