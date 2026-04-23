import { BusEvents, messageBus } from '../../../backend/messaging/message-bus.js';
import {
  __resetCheckinLiveSyncServiceForTests,
  publishCheckinLiveSync,
  subscribeCheckinLiveSync,
} from '../../../backend/domain/checkin/live-sync-service.js';

beforeEach(() => {
  __resetCheckinLiveSyncServiceForTests();
});

describe('checkin live sync service', () => {
  test('桥接 messageBus 的自动打卡成功事件', () => {
    const events = [];
    const unsubscribe = subscribeCheckinLiveSync((event) => {
      events.push(event);
    });

    messageBus.emit(BusEvents.CHECKIN_DETECTED, {
      chatId: 'group@g.us',
      saved: 1,
      skipped: 0,
      userName: '文文',
      source: '事件驱动',
    });

    expect(events).toHaveLength(1);
    expect(events[0]).toEqual(expect.objectContaining({
      type: 'checkin_detected',
      reason: 'message_processed',
      groupId: 'group@g.us',
      groupIds: ['group@g.us'],
      userName: '文文',
      saved: 1,
      skipped: 0,
      source: '事件驱动',
    }));

    unsubscribe();
  });

  test('支持模块内主动发布实时同步事件', () => {
    const events = [];
    const unsubscribe = subscribeCheckinLiveSync((event) => {
      events.push(event);
    });

    publishCheckinLiveSync({
      type: 'reading_state_command_applied',
      reason: 'mark_read',
      groupIds: ['group@g.us'],
      userId: 'u1',
      userName: '文文',
      businessDate: '2026-04-23',
      source: 'admin_card',
    });

    expect(events).toHaveLength(1);
    expect(events[0]).toEqual(expect.objectContaining({
      type: 'reading_state_command_applied',
      reason: 'mark_read',
      groupId: 'group@g.us',
      groupIds: ['group@g.us'],
      userId: 'u1',
      userName: '文文',
      businessDate: '2026-04-23',
      source: 'admin_card',
    }));

    unsubscribe();
  });
});
