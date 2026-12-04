import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  main: {
    resolve: {
      alias: {
        '@shared': resolve(__dirname, 'src/shared')
      }
    },
    build: {
      rollupOptions: {
        /* native 模块（.node）不可打包：动态 import 会把它拆进 chunk，
           运行时加载崩溃（GlobalFonts 'families' in undefined） */
        external: ['@napi-rs/canvas']
      }
    }
  },
  preload: {
    resolve: {
      alias: {
        '@shared': resolve(__dirname, 'src/shared')
      }
    }
  },
  renderer: {
    resolve: {
      alias: {
        '@': resolve(__dirname, 'src/renderer/src'),
        '@shared': resolve(__dirname, 'src/shared'),
        '@samples': resolve(__dirname, 'samples')
      }
    },
    // Windows 上本机文件监听偶发失效（改动不触发 HMR，页面跑旧代码），
    // 改用轮询保证热更新可靠
    server: {
      watch: { usePolling: true, interval: 300 }
    },
    // 多入口：主窗口（编辑器 index.html）、独立设置窗口（settings.html）、
    // 启动开屏窗（splash.html——主进程在 app ready 后立刻创建显示，
    // 抢在主窗口加载前给出视觉反馈）
    build: {
      rollupOptions: {
        input: {
          main: resolve(__dirname, 'src/renderer/index.html'),
          settings: resolve(__dirname, 'src/renderer/settings.html'),
          splash: resolve(__dirname, 'src/renderer/splash.html')
        }
      }
    },
    plugins: [vue()]
  }
})
