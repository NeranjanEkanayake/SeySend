import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { badRequest, notFound } from "../lib/errors.js";
import { audit } from "../lib/audit.js";
import { requireAuth, requireRole } from "../auth/middleware.js";

export const departmentsRouter = Router();
departmentsRouter.use(requireAuth);

const deptInput = z.object({
  name: z.string().trim().min(1).max(80),
  kind: z.enum(["DEPARTMENT", "PROJECT"]).default("DEPARTMENT"),
});

departmentsRouter.get("/", async (_req, res) => {
  const departments = await prisma.department.findMany({
    orderBy: [{ kind: "asc" }, { name: "asc" }],
    include: {
      _count: {
        select: {
          users: { where: { user: { offboardedAt: null } } },
          groups: { where: { archivedAt: null } },
        },
      },
    },
  });
  res.json({
    departments: departments.map((d) => ({
      id: d.id,
      name: d.name,
      kind: d.kind,
      memberCount: d._count.users,
      groupCount: d._count.groups,
      createdAt: d.createdAt,
    })),
  });
});

departmentsRouter.post("/", requireRole("OWNER", "ADMIN"), async (req, res) => {
  const input = deptInput.parse(req.body);
  const existing = await prisma.department.findUnique({ where: { name: input.name } });
  if (existing) throw badRequest("A department or project with this name already exists");
  const dept = await prisma.department.create({ data: input });
  await audit(req, "department.created", { type: "department", id: dept.id }, input);
  res.status(201).json({
    department: {
      id: dept.id,
      name: dept.name,
      kind: dept.kind,
      memberCount: 0,
      groupCount: 0,
      createdAt: dept.createdAt,
    },
  });
});

departmentsRouter.patch("/:id", requireRole("OWNER", "ADMIN"), async (req, res) => {
  const target = await prisma.department.findUnique({ where: { id: String(req.params.id) } });
  if (!target) throw notFound("Department not found");
  const input = deptInput.partial().parse(req.body);
  if (input.name && input.name !== target.name) {
    const dup = await prisma.department.findUnique({ where: { name: input.name } });
    if (dup) throw badRequest("A department or project with this name already exists");
  }
  const updated = await prisma.department.update({ where: { id: target.id }, data: input });
  await audit(req, "department.updated", { type: "department", id: target.id }, input);
  res.json({ department: updated });
});

departmentsRouter.delete("/:id", requireRole("OWNER"), async (req, res) => {
  const target = await prisma.department.findUnique({ where: { id: String(req.params.id) } });
  if (!target) throw notFound("Department not found");
  await prisma.department.delete({ where: { id: target.id } });
  await audit(req, "department.deleted", { type: "department", id: target.id }, { name: target.name });
  res.status(204).end();
});
