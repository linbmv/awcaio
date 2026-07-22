const { db, stopLocalDbTasks } = await import('../../../backend/local-db.js');

afterAll(async () => {
  await stopLocalDbTasks();
});

describe('local-db production wiring', () => {
  test('按书读取属灵日历的方法由真实 repository 装配为可调用函数', () => {
    expect(typeof db.getDevotionalCalendarByBook).toBe('function');
    expect(typeof db.getDevotionalFootnoteSettings).toBe('function');
    expect(typeof db.saveDevotionalFootnoteSettings).toBe('function');
  });
});
