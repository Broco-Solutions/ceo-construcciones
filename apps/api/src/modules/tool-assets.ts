import { Prisma, ToolCondition } from "@prisma/client";
import { z } from "zod";
import { audit } from "../core/audit";
import { requireRoles, type Actor } from "../core/auth";
import { db, schemaCapabilities, transaction, type Tx } from "../core/db";
import { ApiError } from "../core/errors";
import { reserveAutoCode } from "./automatic-codes";
import { entitySearchWhere } from "./entity-search";
import { idempotent } from "./inventory";
import { conflict, found, id, listed, locationAccess, ok, paging, parse } from "./shared";

export const toolConditionSchema = z.nativeEnum(ToolCondition);
const custodian = z.string().trim().min(1).max(200);
const notes = z.string().trim().min(1).max(1000);

export const toolCreateSchema = z.object({
  name: z.string().trim().min(1).max(200),
  brandModel: z.string().trim().min(1).max(200).optional(),
  serialNumber: z.string().trim().min(1).max(100).optional(),
  locationId: id,
  custodian: custodian.optional(),
  condition: toolConditionSchema,
  notes: notes.optional(),
}).strict();

const movement = z.object({
  expectedVersion: z.number().int().min(1).max(2147483647),
  condition: toolConditionSchema.optional(),
  observation: notes.optional(),
});
export const toolMovementSchema = z.discriminatedUnion("type", [
  movement.extend({ type: z.literal("DELIVERY"), locationId: id, custodian }).strict(),
  movement.extend({ type: z.literal("RETURN"), locationId: id, custodian: custodian.nullish() }).strict(),
  movement.extend({ type: z.literal("TRANSFER"), locationId: id, custodian: custodian.nullish() }).strict(),
  movement.extend({ type: z.literal("CONDITION_CHANGE"), condition: toolConditionSchema }).strict(),
]);

const managers = ["GERENCIA", "COMPRAS"] as const;
const readers = [...managers, "JEFE_OBRA"] as const;
const entity = "ToolAsset";
const withLocation = {
  location: { select: { id: true, code: true, name: true, kind: true } },
} satisfies Prisma.ToolAssetInclude;
type Tool = Prisma.ToolAssetGetPayload<{ include: typeof withLocation }>;
type Movement = z.infer<typeof toolMovementSchema>;
type ToolState = Pick<Tool, "location" | "custodian" | "condition">;

function snapshot({ location, custodian, condition }: ToolState): ToolState {
  return { location, custodian, condition };
}

function visibleTools(actor: Actor): Prisma.ToolAssetWhereInput {
  return actor.role === "JEFE_OBRA"
    ? { location: { kind: "WORK", work: { assignments: { some: { userId: actor.id } } } } }
    : {};
}

async function moveTool(tx: Tx, actor: Actor, toolId: string, movement: Movement) {
  const current = found(
    await tx.toolAsset.findUnique({ where: { id: toolId }, include: withLocation }),
    "Herramienta",
  );
  if (current.version !== movement.expectedVersion)
    throw new ApiError(409, "STALE_TOOL", "La ficha cambió. Actualizala antes de registrar el movimiento.");

  const { type, observation } = movement;
  const condition = movement.condition ?? current.condition;
  let locationId = current.locationId;
  let custodian = current.custodian;
  if (type !== "CONDITION_CHANGE") {
    locationId = movement.locationId;
    if (locationId === current.locationId && type !== "DELIVERY")
      conflict("Seleccioná una ubicación distinta de la actual.");
    await locationAccess(actor, locationId, tx);
    custodian = type === "TRANSFER" && movement.custodian === undefined
      ? current.custodian
      : movement.custodian ?? null;
  }
  if (locationId === current.locationId && custodian === current.custodian && condition === current.condition)
    conflict("La operación debe cambiar la ubicación, el responsable o la condición.");

  const updated = await tx.toolAsset.update({
    where: { id: toolId },
    data: { locationId, custodian, condition, version: { increment: 1 } },
    include: withLocation,
  });
  await audit(tx, actor, type, entity, toolId, {
    ...snapshot(updated), observation: observation ?? null,
  }, snapshot(current));
  return updated;
}

export async function handlerToolAssets(request: Request, actor: Actor, segments: string[]) {
  const [resource, toolId, action] = segments;
  if (resource !== "tools" || segments.length > 3) return null;
  const method = request.method;
  const reading = method === "GET" && (!action || action === "history");
  const writing = method === "POST" && (!toolId || action === "movements");
  if (!reading && !writing) return null;
  requireRoles(actor, ...(reading ? readers : managers));
  if (!(await schemaCapabilities()).toolAssets)
    throw new ApiError(503, "FEATURE_NOT_ENABLED", "El módulo de herramientas todavía no está habilitado en este entorno.");

  if (writing) {
    const key = request.headers.get("idempotency-key") ?? "";
    if (toolId) {
      const input = await parse(request, toolMovementSchema);
      return ok(await idempotent(actor, `tools:${toolId}:movements`, key, input,
        (tx) => moveTool(tx, actor, toolId, input)), 201);
    }
    const input = await parse(request, toolCreateSchema);
    return ok(await idempotent(actor, "tools:create", key, input, async (tx) => {
      await locationAccess(actor, input.locationId, tx);
      const tool = await tx.toolAsset.create({
        data: { ...input, code: await reserveAutoCode(tx, "tools") },
        include: withLocation,
      });
      await audit(tx, actor, "CREATE", entity, tool.id, {
        ...snapshot(tool), observation: tool.notes,
      });
      return tool;
    }), 201);
  }

  const scope = visibleTools(actor);
  if (!toolId) {
    const p = paging(request);
    const query = new URL(request.url).searchParams;
    const condition = toolConditionSchema.optional().parse(query.get("condition") || undefined);
    const locationId = id.optional().parse(query.get("locationId") || undefined);
    const search = await entitySearchWhere("tools", new URLSearchParams({ search: query.get("search") ?? "" }));
    const where: Prisma.ToolAssetWhereInput = { ...scope, ...search, condition, locationId };
    const [rows, total] = await db.$transaction([
      db.toolAsset.findMany({ where, include: withLocation, orderBy: { code: "asc" }, skip: p.skip, take: p.take }),
      db.toolAsset.count({ where }),
    ]);
    return listed(rows, total, p);
  }

  if (!action)
    return ok(found(await db.toolAsset.findFirst({
      where: { ...scope, id: toolId },
      include: withLocation,
    }), "Herramienta"));

  const p = paging(request);
  return transaction(async (tx) => {
    // The permission check and audit read must see the same current location.
    found(await tx.toolAsset.findFirst({ where: { ...scope, id: toolId }, select: { id: true } }), "Herramienta");
    const where = { entityType: entity, entityId: toolId };
    const entries = await tx.auditLog.findMany({
      where,
      include: { actor: { select: { name: true } } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: p.skip,
      take: p.take,
    });
    return listed(entries.map(({ id, action, before, after, actor, actorId, createdAt }) => ({
      id, type: action, before, after, actorId, actorName: actor?.name ?? null, createdAt,
    })), await tx.auditLog.count({ where }), p);
  });
}
