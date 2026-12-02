import type { NextConfig } from "next";
import bundleAnalyzer from "@next/bundle-analyzer";

const withBundleAnalyzer = bundleAnalyzer({
  enabled: process.env.ANALYZE === "true",
});

const nextConfig: NextConfig = {
  output: "standalone",
  // jspdf's node entry pulls fflate's worker_threads Worker(code, {eval:true})
  // path, which Turbopack cannot statically resolve — bundling it for the
  // Client Component SSR pass 500s every route in dev. These are
  // browser-only export libs (loaded via dynamic import in src/lib/export);
  // keep them out of server bundling entirely.
  serverExternalPackages: ["jspdf", "jspdf-autotable", "html2canvas", "fflate"],
  experimental: {
    serverActions: {
      bodySizeLimit: "2mb",
    },
  },
};

export default withBundleAnalyzer(nextConfig);
