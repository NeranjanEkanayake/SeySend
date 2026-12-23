import { sendGroupsExportEmail } from "../src/services/groupsExportEmail.ts";

try {
  await sendGroupsExportEmail("manual");
  console.log("SEND_OK");
} catch (err) {
  console.error("SEND_FAILED", err);
  process.exit(1);
}
