import { AppError } from "../errors.js";
import type { AppStore, AppSummary, AuditEvent, AuditLog, Clock, IdGen } from "./ports.js";

// Applications: the owner's scripts and apps that call `/v1` (DATA_MODEL `applications`).

export const appNotFound = (): AppError =>
  new AppError({ code: "not_found", httpStatus: 404, message: "No such application" });

export const conflict = (message: string): AppError =>
  new AppError({ code: "conflict", httpStatus: 409, message });

const nameTaken = (): AppError => conflict("An application already has this name");

const hasActiveKeys = (): AppError =>
  conflict("The application still has an active API key; revoke it first");

export interface AppServiceDeps {
  readonly apps: AppStore;
  readonly audit: AuditLog;
  readonly clock: Clock;
  readonly ids: IdGen;
}

export class AppService {
  constructor(private readonly deps: AppServiceDeps) {}

  list(): Promise<AppSummary[]> {
    return this.deps.apps.list(this.deps.clock.now());
  }

  async get(id: string): Promise<AppSummary> {
    const app = await this.deps.apps.find(id, this.deps.clock.now());
    if (app === undefined) throw appNotFound();
    return app;
  }

  async create(name: string, description: string | null, ip: string): Promise<AppSummary> {
    const now = this.deps.clock.now();
    const app = {
      id: this.deps.ids.newId(),
      name,
      description,
      createdAt: now,
      updatedAt: now,
    };
    if (!(await this.deps.apps.create(app))) throw nameTaken();
    await this.audit({ action: "app.create", targetId: app.id, ip });
    return { ...app, keyCount: 0, activeKeyCount: 0, lastUsedAt: null };
  }

  async update(
    id: string,
    patch: { name?: string | undefined; description?: string | null | undefined },
    ip: string,
  ): Promise<AppSummary> {
    const app = await this.get(id);
    const fields = (["name", "description"] as const).filter(
      (f) => patch[f] !== undefined && patch[f] !== app[f],
    );
    if (fields.length === 0) return app;
    if (patch.name !== undefined && (await this.deps.apps.nameTaken(patch.name, id))) {
      throw nameTaken();
    }
    await this.deps.apps.update(id, patch, this.deps.clock.now());
    await this.audit({
      action: "app.update",
      targetId: id,
      details: { fields: fields.join(",") },
      ip,
    });
    return this.get(id);
  }

  /** For good, with its keys. Refused while a key is active. Requests already running finish. */
  async delete(id: string, ip: string): Promise<void> {
    const app = await this.get(id);
    if (app.activeKeyCount > 0) throw hasActiveKeys();
    if (!(await this.deps.apps.delete(id, this.deps.clock.now()))) {
      await this.get(id); // 404 when someone else has just deleted it
      throw hasActiveKeys();
    }
    // The name, because nothing else can tell later what this was.
    const details = { name: app.name, keys: app.keyCount };
    await this.audit({ action: "app.delete", targetId: id, details, ip });
  }

  private audit(event: AuditEvent): Promise<void> {
    return this.deps.audit.write({
      targetType: "app",
      ...event,
      id: this.deps.ids.newId(),
      at: this.deps.clock.now(),
    });
  }
}
