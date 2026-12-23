import "dotenv/config";
import bcrypt from "bcryptjs";
import { PrismaClient } from "@prisma/client";

/**
 * Creates the first OWNER account.
 * If an owner already exists, set SEED_OWNER_RESET=true to update email/name/password from .env.
 */
async function main() {
  const prisma = new PrismaClient();
  const email = process.env.SEED_OWNER_EMAIL?.toLowerCase();
  const password = process.env.SEED_OWNER_PASSWORD;
  const name = process.env.SEED_OWNER_NAME ?? "Company Owner";
  const reset = ["1", "true", "yes"].includes((process.env.SEED_OWNER_RESET ?? "").toLowerCase());

  if (!email || !password) throw new Error("SEED_OWNER_EMAIL and SEED_OWNER_PASSWORD are required");
  if (password.length < 10) throw new Error("SEED_OWNER_PASSWORD must be at least 10 characters");

  const existing = await prisma.user.findFirst({ where: { role: "OWNER" } });
  if (existing && !reset) {
    console.log(`Owner already exists (${existing.email}); nothing to do.`);
    console.log("To apply SEED_OWNER_PASSWORD from .env, set SEED_OWNER_RESET=true and run seed again.");
  } else if (existing && reset) {
    await prisma.user.update({
      where: { id: existing.id },
      data: { email, name, passwordHash: await bcrypt.hash(password, 12), isActive: true },
    });
    console.log(`Updated owner account to ${email} (password reset from .env).`);
  } else {
    await prisma.user.create({
      data: { email, name, role: "OWNER", passwordHash: await bcrypt.hash(password, 12) },
    });
    console.log(`Created owner account ${email}. Change the password after first login.`);
  }
  await prisma.$disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
