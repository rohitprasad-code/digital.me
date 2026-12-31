import type { NextConfig } from "next";
import os from "os";
import { securityHeaders } from "./utils/security_headers";

// Get all local network IP addresses
const interfaces = os.networkInterfaces();
const localIps = Object.values(interfaces)
  .flat()
  .filter((iface) => iface && iface.family === 'IPv4' && !iface.internal)
  .map((iface) => iface!.address);

const nextConfig: NextConfig = {
  /* config options here */
  reactCompiler: true,
  poweredByHeader: false,
  output: "standalone",
  // The only image is a small avatar, so skip the optimizer and its native library.
  images: { unoptimized: true },
  // Native and worker files that can't be bundled; loaded from node_modules instead.
  serverExternalPackages: ["@napi-rs/canvas", "pdf-parse", "pdfjs-dist"],
  // Automatically allow all local IPs for development testing across devices
  allowedDevOrigins: ['localhost:3000', ...localIps],
  // public/documents (older uploads) and public/codes (the profile, with contact
  // details, and router config) are read on the server only, never served by URL.
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders(process.env.NODE_ENV === "production") }];
  },
  async rewrites() {
    return {
      beforeFiles: [
        { source: "/documents/:path*", destination: "/_not-found" },
        { source: "/codes/:path*", destination: "/_not-found" },
      ],
      afterFiles: [],
      fallback: [],
    };
  },
};

export default nextConfig;
