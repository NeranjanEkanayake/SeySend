# Real Meta test procedure

**Disabled. No live calls are authorized by this change.** The lab at `backend/lab` always simulates Graph. This directory contains a separate one-shot server-side CLI that can make real calls and has no mock fallback. It never starts the application, scheduled workers, bulk sender, web server, database, Redis or storage adapter.

This test is distinct from the [read-only VPS check](../../deploy/CI.md). The synthetic submission includes a static SeySend header and footer, one positional example and `message_send_ttl_seconds: 43200`. The detail GET must return that value before the probe accepts a read or permits an independently authorized send. Verify both categories and each exact locale in separate approved runs. An omitted value is inconclusive. Never resubmit to investigate a missing field.

## Setup after separate written authorization

1. Use a dedicated non-production Docker machine with no production network routes, credentials, volumes or cloud roles. Enforce outbound HTTPS only to `graph.facebook.com` plus required DNS at the test host firewall or gateway. The dedicated bridge does not provide a firewall allowlist. Do not proceed without that separation. Use an approved local `node:22-bookworm-slim` image. Compose is set to never pull it. Verify its digest independently. Use a trusted copy of just this directory.
2. Assign a dedicated Meta app/system user access only to an authorized test WABA and its separate test phone number. Verify the business, WABA ID, phone number ID and displayed number in WhatsApp Manager with a second reviewer. Use a short-lived token scoped to that test asset and `whatsapp_business_management`. Grant `whatsapp_business_messaging` only for an independently authorized single-recipient send. Never copy production IDs, tokens, app environment files or customer data. The allowlist depends on correct independent provisioning. The API does not prove that a business is non-production.
3. In PowerShell from `backend/meta-test` create the two private files once. Do not overwrite an existing configuration. Keep these files and the token readable only by the test operator and Docker.

```powershell
Copy-Item -LiteralPath account.example.json -Destination account.local.json
Copy-Item -LiteralPath approval.example.json -Destination approval.local.json
```

4. Use a secure editor or secret manager to write the raw token alone in UTF-8 without a BOM to `token.secret` in this directory. No environment variables, URLs, command-line arguments, screenshots, client bundles or logs should contain that secret. The files are Git-ignored and excluded from the backend Docker context. Docker mounts the file as `/run/secrets/test_token` only in this container.
5. In `account.local.json` set `waba` and `phoneId` to the exact numeric ID strings. Set `run` to a unique 8–24 character lowercase alphanumeric identifier, `category` to `UTILITY` or `MARKETING`, `language` to `en`, `ta` or `si_LK` and `version` to `v26.0`. Leave `recipient` empty. In `approval.local.json` the approver independently pins `allowedWaba` and `allowedPhoneId` and confirms `nonProductionOnly`. Keep both write permissions false and the recipients list empty. Only after approval set `enabled` to true.
6. Verify the intended deployment's `WA_GRAPH_VERSION` independently. The checked-in default and both example env files specify `v26.0`. A different setting must stop testing until reviewed. The probe verifies the [actual response version](https://developers.facebook.com/docs/graph-api/guides/debugging/) on each response and stops on a missing or different `facebook-api-version`. Never upgrade automatically.

## One action per invocation

Use this exact command in the dedicated test directory for each action after authorization. It requires an interactive terminal.

```powershell
docker compose --project-name seysend-meta-test --file compose.yaml run --rm --no-deps probe
```

- Type `check` for read-only checks. Verify the output says `REAL META`. The probe requires the pinned phone to be a member of the pinned WABA's returned phone list. It then queries the candidate name on that WABA with the management fields. A missing phone, pagination on the filtered template query or unexpected version blocks writes. No continuation links are followed. See [Meta's WhatsApp collection](https://www.postman.com/meta/whatsapp-business-platform/documentation/wlk6lh4/whatsapp-cloud-api).
- Only with separate approval to submit this definition, set `allowSubmission` to true. Run again, type `submit`, review the generated name, language, category, single BODY and artificial example. Type the exact displayed confirmation, including IDs and name. Any other answer cancels. A matching name blocks creation. Reset `allowSubmission` immediately. This operation creates a real test template and sends no message.
- Re-run with `read` to check review results. The probe compares WABA collection membership and single-ID detail, name, locale, requested and effective category, status, positional format and exact content. Returned examples must match. Record version, test ID, locale, result, timestamp and any category change in a restricted evidence log. Use fresh run IDs for distinct approved cases. Confirm all three codes with Meta before enabling the corresponding application submissions. The app still blocks Sinhala submission. Never translate or silently map a rejected code.
- **Optional real send only after separate message authorization.** Verify explicit recipient consent and test registration. Put only approved test numbers in `testRecipients` as digit strings with country code, without `+`. Put one of those strings in `recipient`. Set `allowMessage` true only for that test. Type `send` and confirm the exact displayed phrase with the recipient. Only the matching approved test definition can be sent, once, to one number. Reset the flag immediately. API acceptance alone does not verify delivery or read status. There is no arbitrary message or group operation.
- Each POST consumes an exclusive marker on the dedicated `attempts` volume before transmission. Preserve it across invocations. On timeout, interruption, missing response, version mismatch or ambiguous error, **stop**. Use `read` and WhatsApp Manager to reconcile. Do not delete the marker, change the name or retry to work around uncertainty. No POST retries run automatically.
- Finish by setting `enabled`, `allowSubmission`, `allowMessage` and `nonProductionOnly` false, revoking the token, removing the temporary secret through the secret manager and retaining the evidence and attempt ledger. No production cleanup is part of this procedure.

This isolated probe validates Graph compatibility. Signed webhook delivery, the full deployed app, real approval behavior, production capacity and real devices require separate review. `node backend/lab/release.mjs` from the repository root checks the guards with injected simulated responses only.
