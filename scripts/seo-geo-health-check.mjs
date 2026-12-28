#!/usr/bin/env node
/**
 * SEO & GEO contract validator and live production health monitor for LULIAN AI.
 *
 * Usage:
 *   node scripts/seo-geo-health-check.mjs --mode local
 *   node scripts/seo-geo-health-check.mjs --mode live [--timeout-ms 8000]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

/** D-054 forbidden public disclosures (vendor names / internal codenames). */
const FORBIDDEN_PUBLIC_TERMS = [
  /\bzernio\b/i,
  /\bsupabase\b/i,
  /\bai-ad-diagnostic\b/i,
  /\ba3-brain\b/i,
  /\blulian-ai-beauty-ads\b/i,
];

const PUBLIC_HTML_PAGES = [
  "index.html",
  "zh-cn/index.html",
  "zh-hk/index.html",
  "beauty-salon-ads/index.html",
  "zh-cn/beauty-salon-ads/index.html",
  "zh-hk/beauty-salon-ads/index.html",
  "vs-ad-agency/index.html",
  "zh-cn/vs-ad-agency/index.html",
  "zh-hk/vs-ad-agency/index.html",
  "how-it-works/index.html",
  "zh-cn/how-it-works/index.html",
  "zh-hk/how-it-works/index.html",
  "export/index.html",
  "zh-cn/export/index.html",
  "zh-cn/export/fb-vs-b2b-platforms/index.html",
  "video/index.html",
];

const NOINDEX_VARIANT_PAGES = ["v1.html", "v2.html", "v3.html"];

const HOME_REQUIRED_LINKS = {
  "index.html": [
    "/beauty-salon-ads/",
    "/vs-ad-agency/",
    "/how-it-works/",
    "/export/",
    "https://app.xiandaoai.com/experience",
  ],
  "zh-cn/index.html": [
    "/zh-cn/beauty-salon-ads/",
    "/zh-cn/vs-ad-agency/",
    "/zh-cn/how-it-works/",
    "/zh-cn/export/",
    "/zh-cn/export/fb-vs-b2b-platforms/",
    "https://app.xiandaoai.com/experience",
  ],
  "zh-hk/index.html": [
    "/zh-hk/beauty-salon-ads/",
    "/zh-hk/vs-ad-agency/",
    "/zh-hk/how-it-works/",
    "/zh-cn/export/",
    "https://app.xiandaoai.com/experience",
  ],
};

export function runLocalAudit(rootDir = REPO_ROOT) {
  const failures = [];
  const assert = (cond, msg) => {
    if (!cond) failures.push(msg);
  };

  // 1. Core SEO / GEO root files exist and contain required invariants
  for (const rel of ["robots.txt", "sitemap.xml", "llms.txt", "vercel.json"]) {
    assert(fs.existsSync(path.join(rootDir, rel)), `Missing required file: ${rel}`);
  }

  const robots = fs.readFileSync(path.join(rootDir, "robots.txt"), "utf8");
  assert(
    robots.includes("Sitemap: https://www.xiandaoai.com/sitemap.xml"),
    "robots.txt must declare Sitemap: https://www.xiandaoai.com/sitemap.xml",
  );

  const sitemap = fs.readFileSync(path.join(rootDir, "sitemap.xml"), "utf8");
  for (const expectedLoc of [
    "https://www.xiandaoai.com/",
    "https://www.xiandaoai.com/zh-cn/",
    "https://www.xiandaoai.com/zh-hk/",
    "https://www.xiandaoai.com/beauty-salon-ads/",
    "https://www.xiandaoai.com/zh-cn/beauty-salon-ads/",
    "https://www.xiandaoai.com/zh-hk/beauty-salon-ads/",
    "https://www.xiandaoai.com/vs-ad-agency/",
    "https://www.xiandaoai.com/zh-cn/vs-ad-agency/",
    "https://www.xiandaoai.com/zh-hk/vs-ad-agency/",
    "https://www.xiandaoai.com/how-it-works/",
    "https://www.xiandaoai.com/zh-cn/how-it-works/",
    "https://www.xiandaoai.com/zh-hk/how-it-works/",
    "https://www.xiandaoai.com/export/",
    "https://www.xiandaoai.com/zh-cn/export/",
    "https://www.xiandaoai.com/zh-cn/export/fb-vs-b2b-platforms/",
  ]) {
    assert(
      sitemap.includes(`<loc>${expectedLoc}</loc>`),
      `sitemap.xml missing <loc>${expectedLoc}</loc>`,
    );
  }

  const llms = fs.readFileSync(path.join(rootDir, "llms.txt"), "utf8");
  assert(
    llms.includes("https://www.xiandaoai.com/beauty-salon-ads/") &&
      llms.includes("https://www.xiandaoai.com/vs-ad-agency/") &&
      llms.includes("https://www.xiandaoai.com/how-it-works/") &&
      llms.includes("https://www.xiandaoai.com/export/") &&
      llms.includes("https://www.xiandaoai.com/zh-cn/export/") &&
      llms.includes("https://www.xiandaoai.com/zh-cn/export/fb-vs-b2b-platforms/") &&
      llms.includes("https://app.xiandaoai.com/experience"),
    "llms.txt must link core beauty, comparison, workflow, export, and experience pages",
  );
  assert(
    /daily budget/i.test(llms) && /confirm/i.test(llms),
    "llms.txt must state D-001 confirmation and daily budget boundary",
  );
  for (const pattern of FORBIDDEN_PUBLIC_TERMS) {
    assert(!pattern.test(llms), `D-054 leak in llms.txt: ${pattern}`);
  }

  // 2. vercel.json enforces X-Robots-Tag: noindex on *.vercel.app preview mirrors
  const vercelCfg = JSON.parse(
    fs.readFileSync(path.join(rootDir, "vercel.json"), "utf8"),
  );
  const hasVercelNoIndex = Array.isArray(vercelCfg.headers) &&
    vercelCfg.headers.some(
      (rule) =>
        Array.isArray(rule.has) &&
        rule.has.some((h) => h.type === "host" && String(h.value).includes("vercel\\.app")) &&
        Array.isArray(rule.headers) &&
        rule.headers.some(
          (hdr) =>
            hdr.key.toLowerCase() === "x-robots-tag" &&
            hdr.value.toLowerCase().includes("noindex"),
        ),
    );
  assert(
    hasVercelNoIndex,
    "vercel.json must send X-Robots-Tag: noindex, nofollow for *.vercel.app hosts",
  );

  // 3. Public HTML pages: canonical, valid JSON-LD, no dead WhatsApp href="#", D-001 & D-054
  for (const rel of PUBLIC_HTML_PAGES) {
    const html = fs.readFileSync(path.join(rootDir, rel), "utf8");
    assert(
      /<link[^>]+rel=["']canonical["'][^>]+href=["']https:\/\/www\.xiandaoai\.com\//i.test(
        html,
      ),
      `${rel}: missing canonical pointing to https://www.xiandaoai.com/`,
    );

    const ldMatches = [
      ...html.matchAll(
        /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi,
      ),
    ];
    assert(ldMatches.length >= 1, `${rel}: missing JSON-LD structured data`);
    for (const m of ldMatches) {
      try {
        JSON.parse(m[1]);
      } catch (err) {
        assert(false, `${rel}: invalid JSON-LD (${err.message})`);
      }
    }

    assert(
      !/<a[^>]*class="[^"]*\bwa\b[^"]*"[^>]*href="#"/i.test(html) &&
        !/<a[^>]*href="#"[^>]*class="[^"]*\bwa\b[^"]*"/i.test(html),
      `${rel}: WhatsApp CTA must have a real static https://wa.me/ href, not href="#"`,
    );

    assert(
      !/It never spends(?: money)? on its own — every step waits for your approval\./.test(
        html,
      ) &&
        !/不会自动花钱，每一步先经你确认。/.test(html) &&
        !/不會自動花錢，每一步先經你確認。/.test(html) &&
        !/先建成暂停状态给你看/.test(html),
      `${rel}: contains legacy copy conflicting with D-001 post-launch daily-budget optimisation`,
    );

    const headerHtml = html.match(/<header[\s\S]*?<\/header>/i)?.[0] || "";
    if (rel === "index.html" || rel === "zh-cn/index.html" || rel === "zh-hk/index.html") {
      assert(
        !/\/export\//.test(headerHtml),
        `${rel}: store homepage top nav must not include /export/ (keep in footer only per PR #65)`,
      );
    }

    const publicCopySurface = html
      .replace(/<script(?![^>]*application\/ld\+json)[^>]*>[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, " ");
    for (const pattern of FORBIDDEN_PUBLIC_TERMS) {
      assert(!pattern.test(publicCopySurface), `D-054 leak in ${rel}: ${pattern}`);
    }

    const requiredLinks = HOME_REQUIRED_LINKS[rel];
    if (requiredLinks) {
      for (const href of requiredLinks) {
        assert(
          html.includes(`href="${href}`),
          `${rel}: missing internal link to ${href} (prevents orphan pages)`,
        );
      }
    }
  }

  // 4. Ad landing variants remain noindex
  for (const rel of NOINDEX_VARIANT_PAGES) {
    const html = fs.readFileSync(path.join(rootDir, rel), "utf8");
    assert(
      /<meta[^>]+name=["']robots["'][^>]+noindex/i.test(html),
      `${rel}: ad variant page must keep meta robots noindex`,
    );
  }

  return { ok: failures.length === 0, failures };
}

async function fetchWithTiming(url, timeoutMs) {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      redirect: "manual",
      signal: controller.signal,
      headers: { "user-agent": "LulianSeoHealthCheck/1.0" },
    });
    const text = res.status >= 200 && res.status < 300 ? await res.text() : "";
    return {
      ok: true,
      status: res.status,
      location: res.headers.get("location") || "",
      xRobotsTag: res.headers.get("x-robots-tag") || "",
      server: res.headers.get("server") || "",
      ms: Date.now() - started,
      text,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      location: "",
      xRobotsTag: "",
      server: "",
      ms: Date.now() - started,
      error: err.message,
      text: "",
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function runLiveHealthCheck(timeoutMs = 8000) {
  const checks = [
    {
      name: "www robots.txt",
      url: "https://www.xiandaoai.com/robots.txt",
      verify: (r) =>
        r.status === 200 && r.text.includes("https://www.xiandaoai.com/sitemap.xml"),
    },
    {
      name: "www sitemap.xml",
      url: "https://www.xiandaoai.com/sitemap.xml",
      verify: (r) =>
        r.status === 200 && r.text.includes("https://www.xiandaoai.com/zh-cn/export/"),
    },
    {
      name: "www llms.txt",
      url: "https://www.xiandaoai.com/llms.txt",
      verify: (r) => r.status === 200 && r.text.includes("LULIAN AI"),
    },
    {
      name: "www beauty-salon-ads (en)",
      url: "https://www.xiandaoai.com/beauty-salon-ads/",
      verify: (r) => r.status === 200 && r.text.includes("application/ld+json"),
    },
    {
      name: "www beauty-salon-ads (zh-cn)",
      url: "https://www.xiandaoai.com/zh-cn/beauty-salon-ads/",
      verify: (r) => r.status === 200 && r.text.includes("application/ld+json"),
    },
    {
      name: "www export (zh-cn)",
      url: "https://www.xiandaoai.com/zh-cn/export/",
      verify: (r) => r.status === 200 && r.text.includes("application/ld+json"),
    },
    {
      name: "www export (en)",
      url: "https://www.xiandaoai.com/export/",
      verify: (r) => r.status === 200 && r.text.includes("application/ld+json"),
    },
    {
      name: "www export fb-vs-b2b (zh-cn)",
      url: "https://www.xiandaoai.com/zh-cn/export/fb-vs-b2b-platforms/",
      verify: (r) => r.status === 200 && r.text.includes("application/ld+json"),
    },
    {
      name: "www vs-ad-agency (en)",
      url: "https://www.xiandaoai.com/vs-ad-agency/",
      verify: (r) => r.status === 200 && r.text.includes("application/ld+json"),
    },
    {
      name: "www vs-ad-agency (zh-cn)",
      url: "https://www.xiandaoai.com/zh-cn/vs-ad-agency/",
      verify: (r) => r.status === 200 && r.text.includes("application/ld+json"),
    },
    {
      name: "www how-it-works (en)",
      url: "https://www.xiandaoai.com/how-it-works/",
      verify: (r) => r.status === 200 && r.text.includes("application/ld+json"),
    },
    {
      name: "www how-it-works (zh-cn)",
      url: "https://www.xiandaoai.com/zh-cn/how-it-works/",
      verify: (r) => r.status === 200 && r.text.includes("application/ld+json"),
    },
    {
      name: "apex 301 to www",
      url: "https://xiandaoai.com/zh-cn/?utm_source=healthcheck",
      verify: (r) =>
        (r.status === 301 || r.status === 308) &&
        r.location.startsWith("https://www.xiandaoai.com/zh-cn/?utm_source=healthcheck"),
    },
    {
      name: "xiandaoai000.vercel.app noindex",
      url: "https://xiandaoai000.vercel.app/",
      verify: (r) => r.status === 200 && r.xRobotsTag.toLowerCase().includes("noindex"),
    },
    {
      name: "app robots.txt",
      url: "https://app.xiandaoai.com/robots.txt",
      verify: (r) =>
        r.status === 200 && r.text.includes("https://app.xiandaoai.com/sitemap.xml"),
    },
    {
      name: "app sitemap.xml",
      url: "https://app.xiandaoai.com/sitemap.xml",
      verify: (r) =>
        r.status === 200 && r.text.includes("https://app.xiandaoai.com/experience"),
    },
    {
      name: "app llms.txt",
      url: "https://app.xiandaoai.com/llms.txt",
      verify: (r) =>
        r.status === 200 && r.text.includes("https://www.xiandaoai.com/llms.txt"),
    },
    {
      name: "app private workspace noindex",
      url: "https://app.xiandaoai.com/workspace/projects/nonexistent/chat",
      verify: (r) => r.xRobotsTag.toLowerCase().includes("noindex"),
    },
    {
      name: "lulian-ai-beauty-ads.vercel.app noindex",
      url: "https://lulian-ai-beauty-ads.vercel.app/",
      verify: (r) => r.status === 200 && r.xRobotsTag.toLowerCase().includes("noindex"),
    },
  ];

  const results = [];
  for (const check of checks) {
    const res = await fetchWithTiming(check.url, timeoutMs);
    const passed = res.ok && check.verify(res);
    results.push({
      name: check.name,
      url: check.url,
      passed,
      status: res.status,
      ms: res.ms,
      location: res.location,
      xRobotsTag: res.xRobotsTag,
      server: res.server,
      error: res.error || "",
    });
  }

  return {
    ok: results.every((r) => r.passed),
    results,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const modeIdx = process.argv.indexOf("--mode");
  const mode = modeIdx >= 0 ? process.argv[modeIdx + 1] : "local";
  const timeoutIdx = process.argv.indexOf("--timeout-ms");
  const timeoutMs = timeoutIdx >= 0 ? Number(process.argv[timeoutIdx + 1]) || 8000 : 8000;

  if (mode === "local") {
    const res = runLocalAudit();
    if (!res.ok) {
      console.error("LOCAL SEO/GEO AUDIT FAILED:");
      for (const f of res.failures) console.error(" -", f);
      process.exit(1);
    }
    console.log("LOCAL SEO/GEO AUDIT PASSED (all static contracts verified).");
  } else if (mode === "live") {
    const res = await runLiveHealthCheck(timeoutMs);
    for (const r of res.results) {
      const mark = r.passed ? "PASS" : "FAIL";
      console.log(
        `[${mark}] ${r.name} | HTTP ${r.status} | ${r.ms}ms | server=${r.server || "-"} | x-robots=${r.xRobotsTag || "-"}${r.location ? ` | loc=${r.location}` : ""}${r.error ? ` | err=${r.error}` : ""}`,
      );
    }
    if (!res.ok) process.exit(1);
  } else {
    console.error(`Unknown --mode ${mode}. Use local or live.`);
    process.exit(2);
  }
}
