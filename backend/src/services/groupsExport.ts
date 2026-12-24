import ExcelJS from "exceljs";
import { prisma } from "../lib/prisma.js";
import { allowedWaPhoneNumberIds, groupScope } from "../lib/access.js";
import type { AuthUser } from "../auth/middleware.js";

/** Prevent Excel from treating values as formulas while keeping +E.164 phone numbers readable. */
function safeCell(value: string): string {
  const v = value ?? "";
  if (/^\+\d/.test(v)) return v;
  if (/^[=+\-@\t\r]/.test(v)) return `'${v}`;
  return v;
}

function formatPhoneDisplay(phone: string): string {
  const digits = (phone ?? "").replace(/\D/g, "");
  if (!digits) return "";
  return `+${digits}`;
}

type ExportGroup = {
  id: string;
  name: string;
  archivedAt: Date | null;
  members: {
    contact: { phone: string; name: string | null; waProfileName: string | null };
  }[];
};

const COLS = 2; // Name | WhatsApp Number
const BRAND = {
  activeHeader: "0D1B37", // SeySend navy
  archivedHeader: "6B7280", // muted gray
  columnHeader: "E0F4F5", // SeySend soft teal
  columnHeaderFont: "0D1B37",
  zebra: "F8FAFC",
  border: "D1D5DB",
};

async function loadGroups(user?: AuthUser): Promise<ExportGroup[]> {
  const phoneIds = user ? await allowedWaPhoneNumberIds(user) : undefined;
  const where = user ? { ...groupScope(user, phoneIds) } : {};
  const groups = await prisma.group.findMany({
    where,
    orderBy: [{ archivedAt: "asc" }, { name: "asc" }],
    select: {
      id: true,
      name: true,
      archivedAt: true,
      members: {
        where: { archivedAt: null },
        orderBy: { addedAt: "asc" },
        select: {
          contact: {
            select: { phone: true, name: true, waProfileName: true },
          },
        },
      },
    },
  });
  // Active groups first (archivedAt null), archived last — Prisma nulls-first can vary by DB.
  return [...groups].sort((a, b) => {
    const aArch = a.archivedAt ? 1 : 0;
    const bArch = b.archivedAt ? 1 : 0;
    if (aArch !== bArch) return aArch - bArch;
    return a.name.localeCompare(b.name);
  });
}

function styleGroupHeader(row: ExcelJS.Row, archived: boolean) {
  row.height = 26;
  for (let c = 1; c <= COLS; c++) {
    const cell = row.getCell(c);
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: `FF${archived ? BRAND.archivedHeader : BRAND.activeHeader}` },
    };
    cell.font = { bold: true, size: 13, color: { argb: "FFFFFFFF" }, name: "Calibri" };
    cell.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
    cell.border = {
      top: { style: "thin", color: { argb: `FF${BRAND.border}` } },
      bottom: { style: "thin", color: { argb: `FF${BRAND.border}` } },
    };
  }
}

function styleColumnHeader(row: ExcelJS.Row) {
  row.height = 20;
  for (let c = 1; c <= COLS; c++) {
    const cell = row.getCell(c);
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: `FF${BRAND.columnHeader}` },
    };
    cell.font = { bold: true, size: 11, color: { argb: `FF${BRAND.columnHeaderFont}` }, name: "Calibri" };
    cell.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
    cell.border = {
      bottom: { style: "thin", color: { argb: `FF${BRAND.border}` } },
    };
  }
}

function appendGroupBlock(sheet: ExcelJS.Worksheet, g: ExportGroup) {
  const archived = !!g.archivedAt;
  const title = archived ? `${g.name}  ·  Archived` : g.name;

  const headerRow = sheet.addRow([safeCell(title), ""]);
  sheet.mergeCells(headerRow.number, 1, headerRow.number, COLS);
  styleGroupHeader(headerRow, archived);

  const colRow = sheet.addRow(["Name", "WhatsApp Number"]);
  styleColumnHeader(colRow);

  if (g.members.length === 0) {
    const empty = sheet.addRow([safeCell("(no members)"), ""]);
    empty.getCell(1).font = { italic: true, color: { argb: "FF6B7280" }, name: "Calibri" };
  } else {
    g.members.forEach((m, i) => {
      const name = m.contact.name ?? m.contact.waProfileName ?? "";
      const phone = formatPhoneDisplay(m.contact.phone);
      const row = sheet.addRow([
        safeCell(name || "(no name)"),
        safeCell(phone || "(no number)"),
      ]);
      row.getCell(2).numFmt = "@";
      if (i % 2 === 1) {
        for (let c = 1; c <= COLS; c++) {
          row.getCell(c).fill = {
            type: "pattern",
            pattern: "solid",
            fgColor: { argb: `FF${BRAND.zebra}` },
          };
        }
      }
      for (let c = 1; c <= COLS; c++) {
        row.getCell(c).font = { name: "Calibri", size: 11 };
        row.getCell(c).alignment = { vertical: "middle", indent: 1 };
      }
    });
  }

  // Spacer between groups
  sheet.addRow([]);
}

/**
 * Build an .xlsx workbook: one styled block per group (active first, archived last).
 * Read-only — does not mutate group or contact records.
 * Pass `user` for scoped export; omit for a full agency backup (scheduled email).
 */
export async function buildGroupsExcelWorkbook(user?: AuthUser): Promise<Buffer> {
  const groups = await loadGroups(user);

  const workbook = new ExcelJS.Workbook();
  workbook.creator = "SeySend";
  workbook.created = new Date();

  const sheet = workbook.addWorksheet("Groups", {
    views: [{ showGridLines: false }],
  });
  sheet.getColumn(1).width = 36;
  sheet.getColumn(2).width = 22;

  const title = sheet.addRow(["SeySend groups — member backup"]);
  sheet.mergeCells(title.number, 1, title.number, COLS);
  title.height = 28;
  title.getCell(1).font = { bold: true, size: 16, color: { argb: `FF${BRAND.activeHeader}` }, name: "Calibri" };
  title.getCell(1).alignment = { vertical: "middle", indent: 1 };

  const meta = sheet.addRow([
    `Exported ${new Date().toLocaleString("en-LK", { timeZone: "Asia/Colombo" })} (Sri Lanka time)`,
  ]);
  sheet.mergeCells(meta.number, 1, meta.number, COLS);
  meta.getCell(1).font = { size: 10, color: { argb: "FF6B7280" }, name: "Calibri" };
  meta.getCell(1).alignment = { indent: 1 };
  sheet.addRow([]);

  const active = groups.filter((g) => !g.archivedAt);
  const archived = groups.filter((g) => !!g.archivedAt);

  for (const g of active) appendGroupBlock(sheet, g);

  if (archived.length) {
    const divider = sheet.addRow(["Archived groups"]);
    sheet.mergeCells(divider.number, 1, divider.number, COLS);
    divider.height = 22;
    divider.getCell(1).font = {
      bold: true,
      size: 12,
      color: { argb: `FF${BRAND.archivedHeader}` },
      name: "Calibri",
    };
    divider.getCell(1).alignment = { indent: 1 };
    sheet.addRow([]);
    for (const g of archived) appendGroupBlock(sheet, g);
  }

  const summary = workbook.addWorksheet("Summary", {
    views: [{ state: "frozen", ySplit: 1 }],
  });
  summary.columns = [
    { header: "Group Name", key: "groupName", width: 36 },
    { header: "Status", key: "status", width: 12 },
    { header: "Members", key: "members", width: 12 },
  ];
  summary.getRow(1).font = { bold: true };

  let membershipRows = 0;
  const uniquePhones = new Set<string>();
  for (const g of groups) {
    summary.addRow({
      groupName: safeCell(g.name),
      status: g.archivedAt ? "Archived" : "Active",
      members: g.members.length,
    });
    membershipRows += g.members.length;
    for (const m of g.members) {
      const phone = formatPhoneDisplay(m.contact.phone);
      if (phone) uniquePhones.add(phone);
    }
  }
  summary.addRow([]);
  summary.addRow({ groupName: "Total groups", status: "", members: groups.length });
  summary.addRow({ groupName: "Active groups", status: "", members: active.length });
  summary.addRow({ groupName: "Archived groups", status: "", members: archived.length });
  summary.addRow({ groupName: "Total memberships", status: "", members: membershipRows });
  summary.addRow({ groupName: "Unique contacts", status: "", members: uniquePhones.size });

  const arrayBuffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}
