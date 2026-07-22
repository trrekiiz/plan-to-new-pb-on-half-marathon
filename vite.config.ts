import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          supabase: ["@supabase/supabase-js"],
          ui: ["@radix-ui/react-alert-dialog", "@radix-ui/react-dialog", "lucide-react", "sonner"],
        },
      },
    },
  },
});
