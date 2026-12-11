import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: true,
  poweredByHeader: false,
  // ffmpeg binaries are resolved at runtime from node_modules, not bundled
  serverExternalPackages: ["ffmpeg-static", "ffmpeg-linux", "ffprobe-static"],
  // the auth proxy buffers request bodies (10 MB default); local uploads stream through it
  experimental: { proxyClientMaxBodySize: "400mb" },
  outputFileTracingExcludes: { "*": ["./node_modules/ffmpeg-static/ffmpeg", "./node_modules/ffprobe-static/bin/darwin/**", "./node_modules/ffprobe-static/bin/win32/**", "./node_modules/ffprobe-static/bin/linux/ia32/**"] },
  outputFileTracingIncludes: {
    "/api/health": ["./src/review/assets/**", "./node_modules/ffmpeg-linux/ffmpeg", "./node_modules/ffprobe-static/bin/linux/x64/**"],
    "/api/review": ["./src/review/assets/**", "./src/review/guides/**", "./node_modules/ffmpeg-linux/ffmpeg", "./node_modules/ffprobe-static/bin/linux/x64/**"],
  },
  async headers() {
    const csp = [
      "default-src 'self'",
      // Next injects inline bootstrap scripts; no third-party script, font or analytics host is allowed.
      // React's dev tooling needs eval; production never gets it
      `script-src 'self' 'unsafe-inline'${process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : ""}`,
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "media-src 'self' blob:",
      "font-src 'self'",
      "connect-src 'self' https://vercel.com" /* private Blob uploads go to vercel.com/api/blob */,
      // dev allows same-origin framing so phone layouts can be previewed side by side
      process.env.NODE_ENV === "development" ? "frame-ancestors 'self'" : "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
    ].join("; ");
    const common = [
      { key: "Content-Security-Policy", value: csp },
      { key: "X-Robots-Tag", value: "noindex, nofollow" },
      { key: "Referrer-Policy", value: "no-referrer" },
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "X-Frame-Options", value: process.env.NODE_ENV === "development" ? "SAMEORIGIN" : "DENY" },
      { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
    ];
    return [
      { source: "/:path*", headers: common },
      { source: "/media/:path*", headers: [{ key: "Cache-Control", value: "private, no-store" }] },
    ];
  },
  partialPrefetching: true,
};

export default nextConfig;
