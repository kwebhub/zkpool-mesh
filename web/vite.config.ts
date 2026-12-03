import { defineConfig, loadEnv } from "vite";
import vue from "@vitejs/plugin-vue";
import wasm from "vite-plugin-wasm";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, "..", "");
  const devPort = Number(env.VITE_DEV_PORT || 5173);
  const apiProxyTarget = env.VITE_API_PROXY_TARGET || "http://localhost:4000";

  return {
    plugins: [vue(), wasm()],
    envDir: "..",
    envPrefix: ["VITE_", "PROGRAM_ID", "VERIFIER_PROGRAM_ID", "POOL_ADDRESS"],
    define: {
      "process.env.NODE_ENV": JSON.stringify(process.env.NODE_ENV ?? "development"),
    },
    optimizeDeps: {
      exclude: ["@noir-lang/noir_js", "@noir-lang/acvm_js", "@noir-lang/noirc_abi"],
    },
    css: {
      preprocessorOptions: {
        scss: { api: "modern-compiler" },
      },
    },
    server: {
      host: "0.0.0.0",
      port: devPort,
      proxy: { "/api": apiProxyTarget },
    },
  };
});
