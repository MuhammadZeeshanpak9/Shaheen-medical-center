import type { NextConfig } from "next";

// Addendum 18b, item 3: the error message must tell the reader exactly what
// to do, and must not present ALLOW_DEMO_BUILD as an equally-valid option
// for a real deployment — it is a local-only escape hatch for a deliberate
// demo build, never to be set in Vercel or on any real deployment.
if (process.env.NODE_ENV === "production" && process.env.NEXT_PUBLIC_DATA_MODE !== "supabase" && process.env.ALLOW_DEMO_BUILD !== "true") {
  throw new Error(
    "Refusing to build: set NEXT_PUBLIC_DATA_MODE=supabase in your environment before building. " +
      "(ALLOW_DEMO_BUILD=true exists only to intentionally ship a local demo build — it must never be set in Vercel or on any real deployment.)",
  );
}

const nextConfig: NextConfig = {
  images: {
    formats: ["image/avif", "image/webp"],
    remotePatterns: [{ protocol: "https", hostname: "images.unsplash.com" }],
  },
  // Addendum 18, item 2 (amendment B) + Addendum 26: in a real (supabase-mode)
  // production build, substitute a stub for the mock adapter and any
  // demo-only display component at the bundler level — a runtime DATA_MODE
  // branch (or a dynamic import()) still left that component's literal text
  // in the built bundle (confirmed by a real build + bundle grep for both
  // the login page's old demo-credentials hint and, in Addendum 26, for
  // DemoModeBanner/DevTestPanel), since Turbopack bundles every reachable
  // side of a conditional/dynamic import as its own loadable chunk
  // regardless of which branch a literal condition picks.
  ...(process.env.NEXT_PUBLIC_DATA_MODE === "supabase"
    ? {
        turbopack: {
          resolveAlias: {
            "@/lib/data/mock/adapter": "./src/lib/data/mock/adapter.excluded.ts",
            "@/components/portal/DemoModeBanner": "./src/components/portal/DemoModeBanner.excluded.tsx",
            "@/components/portal/DevTestPanel": "./src/components/portal/DevTestPanel.excluded.tsx",
          },
        },
      }
    : {}),
};

export default nextConfig;
