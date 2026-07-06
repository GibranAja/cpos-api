import { prisma } from './prisma';
import { newId } from './id';

/** Append an audit-log row. Never throws into the request path. */
export async function audit(input: {
  actorUserId?: string | null;
  action: string;
  entity: string;
  entityId?: string | null;
  diff?: unknown;
}): Promise<void> {
  try {
    await prisma.auditLog.create({
      data: {
        id: newId(),
        actorUserId: input.actorUserId ?? null,
        action: input.action,
        entity: input.entity,
        entityId: input.entityId ?? null,
        diff: (input.diff ?? undefined) as never,
      },
    });
  } catch {
    // audit must not break the mutation it records
  }
}
