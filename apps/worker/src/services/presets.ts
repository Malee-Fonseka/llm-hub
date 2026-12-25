import { notFoundError } from "../errors.js";
import { conflict } from "./apps.js";
import type { Clock, IdGen, PresetChanges, PresetRecord, PresetStore } from "./ports.js";

// Saved settings for chats. A chat refers to its preset, so a change counts from its next answer on.
// The model may be one that is not available now. Never log a preset's text.

/** The list has no pages. */
export const PRESETS_MAX = 100;

const nameTaken = () => conflict("A preset already has this name");

export type NewPreset = Pick<PresetRecord, "name" | "model" | "systemPrompt" | "params">;

export interface PresetServiceDeps {
  readonly presets: PresetStore;
  readonly clock: Clock;
  readonly ids: IdGen;
}

export class PresetService {
  constructor(private readonly deps: PresetServiceDeps) {}

  list(): Promise<PresetRecord[]> {
    return this.deps.presets.list();
  }

  async create(fields: NewPreset): Promise<PresetRecord> {
    const { presets, clock, ids } = this.deps;
    if ((await presets.count()) >= PRESETS_MAX) {
      throw conflict(`There can be at most ${String(PRESETS_MAX)} presets`);
    }
    const now = clock.now();
    const preset = { ...fields, id: ids.newId(), createdAt: now, updatedAt: now };
    if (!(await presets.create(preset))) throw nameTaken();
    return preset;
  }

  async update(id: string, changes: PresetChanges): Promise<PresetRecord> {
    const { presets, clock } = this.deps;
    if (changes.name !== undefined && (await presets.nameTaken(changes.name, id))) {
      throw nameTaken();
    }
    const preset = await presets.update(id, changes, clock.now());
    if (preset === undefined) throw notFoundError();
    return preset;
  }

  async delete(id: string): Promise<void> {
    if (!(await this.deps.presets.delete(id))) throw notFoundError();
  }
}
