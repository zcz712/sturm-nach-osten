import { defineConfig } from 'vitest/config';

/**
 * 夜间批量自对弈配置：npm run selfplay 使用。
 * test.env 注入 SNO_SELFPLAY=1 使 tests/ai-batch.test.ts 启用（常规 vitest run 不带
 * 该环境变量时该文件整体 skipIf 跳过，普通 npm test 不受影响）。
 */
export default defineConfig({
  test: {
    include: ['tests/ai-batch.test.ts'],
    env: {
      SNO_SELFPLAY: '1',
    },
  },
});
