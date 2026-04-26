import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// 开发时将 /api 代理到 FastAPI，避免浏览器跨域
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8080",
        changeOrigin: true,
      },
    },
  },
});
