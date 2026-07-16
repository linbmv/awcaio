import fs from 'node:fs/promises';
import path from 'node:path';

const SERVER_PATH = path.join(process.cwd(), 'server.js');

function registrationBlock(source, id, nextMarker) {
  const start = source.indexOf(`id: '${id}'`);
  const end = nextMarker ? source.indexOf(nextMarker, start) : source.length;
  if (start < 0 || end < 0) return '';
  return source.slice(start, end);
}

describe('server daily-content cron wiring', () => {
  let source;

  beforeAll(async () => {
    source = await fs.readFile(SERVER_PATH, 'utf8');
  });

  test.each([
    ['daily-content-fetch', "id: 'daily-content-preflight'"],
    ['daily-content-preflight', '// 启动时做一次静默预热'],
  ])('%s 使用 required handler，使缺失结果和异常进入 registry 失败路径', (id, nextMarker) => {
    const block = registrationBlock(source, id, nextMarker);

    expect(block).toContain('handler: createRequiredDailyContentWarmupHandler({');
    expect(block).toContain('notifyOnFailure: true');
    expect(block).toContain('failureLogMessage:');
    expect(block).not.toMatch(/catch\s*\([^)]*\)\s*\{[^}]*console\.error[^}]*\}\s*$/s);
  });

  test('startup warmup 明确保持 best-effort，并记录 success=false 与异常', () => {
    const start = source.indexOf('// 启动时做一次静默预热');
    const end = source.indexOf('scheduleConnectionWindows();', start);
    const block = source.slice(start, end);

    expect(block).toContain('warmupDailyContent({');
    expect(block).toContain('notifyOnFailure: false');
    expect(block).toContain('if (!result.success)');
    expect(block).toContain('启动预热内容未就绪（可重试）');
    expect(block).toContain('.catch(error =>');
  });
});
