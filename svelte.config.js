import adapter from "@sveltejs/adapter-node";
import { vitePreprocess } from "@sveltejs/vite-plugin-svelte";

/** @type {import('@sveltejs/kit').Config} */
const config = {
  preprocess: vitePreprocess(),

  kit: {
    // Use node adapter for library mode
    adapter: adapter({
      out: "build",
      envPrefix: "LNUTS_",
    }),
  },
};

export default config;
