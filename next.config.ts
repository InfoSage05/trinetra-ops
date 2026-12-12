import type { NextConfig } from "next";

const securityHeaders = [
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), geolocation=(), payment=(), usb=(), microphone=(self)" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  // Next.js needs inline scripts/styles for hydration; everything else is locked to this site.
  {
    key: "Content-Security-Policy",
    value: [
      "default-src 'self'", "script-src 'self' 'unsafe-inline'" + (process.env.NODE_ENV === "production" ? "" : " 'unsafe-eval'"),
      "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:", "font-src 'self' data:", "connect-src 'self'",
      "media-src 'self' blob:", "worker-src 'self' blob:", "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'",
    ].join("; "),
  },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // Packages that must run as plain Node modules on the server (native-ish or large).
  serverExternalPackages: ["@react-pdf/renderer", "exceljs", "pg"],
  // Recordings and stock sheets are uploaded through server actions; the default limit is only 1MB.
  experimental: { serverActions: { bodySizeLimit: "10mb" } },
  // Fonts are read from disk by the PDF route; make sure they ship with the deployment.
  outputFileTracingIncludes: {
    "/api/bills/[id]/pdf": ["./src/assets/fonts/**"],
  },
};

export default nextConfig;
