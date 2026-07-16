import fs from 'node:fs/promises';
import path from 'node:path';

const SERVER_PATH = path.join(process.cwd(), 'server.js');

describe('server content import middleware wiring', () => {
  test('trace/metrics/readiness 先于导入认证解析器，普通 JSON 解析器后置', async () => {
    const source = await fs.readFile(SERVER_PATH, 'utf-8');
    const orderedMarkers = [
      'app.use(cors(createCorsOptions()));',
      'app.use(securityHeadersMiddleware);',
      'app.use(requestTraceMiddleware);',
      'app.use(prometheusHttpMetrics);',
      "app.get('/api/ready', readinessEndpoint(readinessState));",
      'app.use(readinessGate(readinessState));',
      'installContentImportBodyParser(app);',
      "app.use(express.json({ encoding: 'utf-8' }));",
      "app.use('/api', buildContentRouter(",
      'app.use(errorHandler);',
    ];

    let previousIndex = -1;
    for (const marker of orderedMarkers) {
      const currentIndex = source.indexOf(marker);
      expect(currentIndex).toBeGreaterThan(previousIndex);
      previousIndex = currentIndex;
    }
  });
});
