/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly PROGRAM_ID: string;
  readonly VERIFIER_PROGRAM_ID: string;
  readonly POOL_ADDRESS: string;
  readonly VITE_RPC_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare module "*.vue" {
  import type { DefineComponent } from "vue";
  const component: DefineComponent<{}, {}, any>;
  export default component;
}
