import test from "node:test";
import assert from "node:assert/strict";

import { runLocalAudit } from "../scripts/seo-geo-health-check.mjs";

test("xiandaoai000 SEO/GEO static contracts pass (canonical, JSON-LD, static WhatsApp, D-001, D-054, vercel noindex)", () => {
  const result = runLocalAudit();
  assert.equal(
    result.ok,
    true,
    `SEO/GEO audit failures:\n${result.failures.join("\n")}`,
  );
});
