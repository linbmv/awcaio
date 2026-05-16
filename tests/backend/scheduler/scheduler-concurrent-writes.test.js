import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';

jest.unstable_mockModule('../../../backend/scheduler/registry.js', () => ({
  schedulerRegistry: {
    registerCron: jest.fn(),
    stopTask: jest.fn(),
  }
}));

jest.unstable_mockModule('../../../backend/observability/alerts/notifier.js', () => ({
  sendAlert: jest.fn().mockResolvedValue({ success: true }),
}));

const { default: MessageScheduler } = await import('../../../backend/scheduler.js');
const { writeJSON, clearCache } = await import('../../../backend/data-store.js');

let tempDir;
let configPath;
const scheduler = MessageScheduler.getInstance();

beforeAll(async () => {
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'awcaio-scheduler-m12-'));
  configPath = path.join(tempDir, 'scheduled-messages.json');
});

afterAll(async () => {
  if (tempDir) await fs.rm(tempDir, { recursive: true, force: true });
});

beforeEach(async () => {
  clearCache();
  scheduler.configPath = configPath;
  scheduler.config = {
    messages: [
      {
        id: 'weekly-job',
        name: '周任务',
        enabled: true,
        weekday: 5,
        time: '04:01',
        recipients: ['group@g.us'],
        template: '内容',
        variables: { startChapter: 1, sentCount: 0 },
      }
    ],
    broadcastGroups: {},
  };
  await writeJSON(configPath, scheduler.config);
});

describe('M12 scheduler config atomic writes', () => {
  test('20 concurrent incrementSentCount calls produce exactly 20 increments', async () => {
    const tasks = Array.from({ length: 20 }, () => scheduler.incrementSentCount('weekly-job'));
    await Promise.all(tasks);

    const persisted = JSON.parse(await fs.readFile(configPath, 'utf8'));
    const message = persisted.messages.find(m => m.id === 'weekly-job');
    expect(message.variables.sentCount).toBe(20);
  });

  test('incrementSentCount merges with concurrent route-style additions (no lost messages)', async () => {
    const increments = Array.from({ length: 5 }, () => scheduler.incrementSentCount('weekly-job'));

    const routeAdds = Array.from({ length: 5 }, async (_, i) => {
      const { updateJSON } = await import('../../../backend/data-store.js');
      await updateJSON(configPath, (current) => {
        const next = current && typeof current === 'object'
          ? { ...current }
          : { messages: [], broadcastGroups: {} };
        next.messages = [
          ...(Array.isArray(next.messages) ? next.messages : []),
          { id: `route-msg-${i}`, name: `routed-${i}`, recipients: [], template: '', variables: {} },
        ];
        return next;
      }, { defaultValue: { messages: [], broadcastGroups: {} } });
    });

    await Promise.all([...increments, ...routeAdds]);

    const persisted = JSON.parse(await fs.readFile(configPath, 'utf8'));
    expect(persisted.messages).toHaveLength(6);
    const weekly = persisted.messages.find(m => m.id === 'weekly-job');
    expect(weekly.variables.sentCount).toBe(5);
    for (let i = 0; i < 5; i += 1) {
      expect(persisted.messages.find(m => m.id === `route-msg-${i}`)).toBeDefined();
    }
  });

  test('incrementSentCount on missing message is a no-op without writing garbage', async () => {
    const result = await scheduler.incrementSentCount('does-not-exist');
    expect(result).toBeNull();

    const persisted = JSON.parse(await fs.readFile(configPath, 'utf8'));
    const message = persisted.messages.find(m => m.id === 'weekly-job');
    expect(message.variables.sentCount).toBe(0);
  });
});
