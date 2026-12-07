import {defineConfig} from 'vite'

// BASE_PATH は GitHub Actions からブランチごとに渡される（例: /font-suika-game-v2/main/）
export default defineConfig({
  base: process.env.BASE_PATH || './',
  server: {host: true, port: 5173},
})
