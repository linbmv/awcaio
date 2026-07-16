import {
  buildStatistics,
  buildStatisticsGroupOwnershipContext,
  filterUsersByGroupMembership,
  resolveStatisticsUserGroup,
} from '../../../../backend/domain/reporting/statistics-service.js';

describe('statistics group ownership', () => {
  const groupA = 'group-a@g.us';
  const groupB = 'group-b@g.us';
  const sharedLid = '226297615757551@lid';
  const onlyBJid = '8613800000000@s.whatsapp.net';

  const groupSnapshots = [
    {
      groupId: groupB,
      members: [{ jid: sharedLid }, { jid: onlyBJid }],
    },
    {
      groupId: groupA,
      members: [{ jid: sharedLid }],
    },
  ];

  test('按 monitoredGroups 而非快照返回顺序给重叠 exact 身份唯一归属', () => {
    const users = [
      { id: 'shared', whatsapp_lid: sharedLid },
      { id: 'only-b', whatsapp_contact_id: onlyBJid },
    ];
    const ownershipContext = buildStatisticsGroupOwnershipContext({
      monitoredGroupIds: [groupA, groupB],
      groupSnapshots,
    });

    expect(resolveStatisticsUserGroup(users[0], ownershipContext)).toBe(groupA);
    expect(filterUsersByGroupMembership({
      users,
      groupId: groupA,
      groupMembers: groupSnapshots[1].members,
      ownershipContext,
    }).map(user => user.id)).toEqual(['shared']);
    expect(filterUsersByGroupMembership({
      users,
      groupId: groupB,
      groupMembers: groupSnapshots[0].members,
      ownershipContext,
    }).map(user => user.id)).toEqual(['only-b']);
  });

  test('显式 primaryGroupId 始终权威，跨群别名歧义不会回退到当前群重复归属', () => {
    const ambiguousAlias = {
      id: 'ambiguous',
      whatsapp_contact_id: '226297615757551@c.us',
    };
    const explicitB = {
      ...ambiguousAlias,
      id: 'explicit-b',
      primaryGroupId: groupB,
    };
    const ownershipContext = buildStatisticsGroupOwnershipContext({
      monitoredGroupIds: [groupA, groupB],
      groupSnapshots: [
        { groupId: groupA, members: [{ jid: sharedLid }] },
        { groupId: groupB, members: [{ jid: '226297615757551@s.whatsapp.net' }] },
      ],
    });

    expect(resolveStatisticsUserGroup(ambiguousAlias, ownershipContext)).toBeNull();
    expect(resolveStatisticsUserGroup(explicitB, ownershipContext)).toBe(groupB);
    expect(filterUsersByGroupMembership({
      users: [ambiguousAlias, explicitB],
      groupId: groupB,
      groupMembers: [{ jid: '226297615757551@s.whatsapp.net' }],
      ownershipContext,
    }).map(user => user.id)).toEqual(['explicit-b']);
  });
});

describe('buildStatistics', () => {
  test('读经用户缺省进入统计，只有明确标记为非读经用户才排除', () => {
    const statistics = buildStatistics([
      {
        id: 'default-included',
        name: '默认统计成员',
        unreadDays: 1,
        isRead: false,
        frozen: false,
      },
      {
        id: 'admin-excluded',
        name: '管理员排除成员',
        unreadDays: 1,
        isRead: false,
        frozen: false,
        isDevotionalUser: false,
      },
    ]);

    expect(statistics.summary).toEqual(expect.objectContaining({
      totalUsers: 2,
      devotionalUsers: 1,
      unreadUsers: 1,
      remindableUsers: 1,
    }));
    expect(statistics.reminderUsers).toEqual([
      expect.objectContaining({
        userId: 'default-included',
        name: '默认统计成员',
        textLabel: '@默认统计成员',
      }),
    ]);
    expect(statistics.text).toContain('@默认统计成员');
    expect(statistics.text).not.toContain('管理员排除成员');
  });

  test('读经用户都会进入统计提醒', () => {
    const statistics = buildStatistics([
      {
        id: 'included',
        name: '统计提醒成员',
        unreadDays: 1,
        isRead: false,
        frozen: false,
        isDevotionalUser: true,
      },
      {
        id: 'included-too',
        name: '保留成员',
        unreadDays: 1,
        isRead: false,
        frozen: false,
        isDevotionalUser: true,
      },
    ]);

    expect(statistics.summary).toEqual(expect.objectContaining({
      devotionalUsers: 2,
      remindableUsers: 2,
    }));
    expect(statistics.text).toContain('@统计提醒成员');
    expect(statistics.text).toContain('@保留成员');
  });

  test('仅统计已审核读经用户并兼容旧用户字段缺省', () => {
    const statistics = buildStatistics([
      {
        id: 'legacy-user',
        name: '张三',
        unreadDays: 2,
        isRead: false,
        frozen: false,
        whatsapp_contact_id: '8613800000000@s.whatsapp.net',
      },
      {
        id: 'not-devotional',
        name: '普通成员',
        unreadDays: 2,
        isRead: false,
        frozen: false,
        isDevotionalUser: false,
        whatsapp_contact_id: '8613900000000@s.whatsapp.net',
      },
      {
        id: 'read-user',
        name: '已读成员',
        unreadDays: 0,
        isRead: true,
        frozen: false,
        isDevotionalUser: true,
      },
      {
        id: 'frozen-user',
        name: '冻结成员',
        unreadDays: 3,
        isRead: false,
        frozen: true,
        isDevotionalUser: true,
      },
    ], {
      groupMembers: [{ jid: '8613800000000@s.whatsapp.net' }],
    });

    expect(statistics.summary).toEqual(expect.objectContaining({
      totalUsers: 4,
      devotionalUsers: 3,
      frozenUsers: 1,
      readUsers: 1,
      unreadUsers: 1,
      remindableUsers: 1,
      mentionableUsers: 1,
      textOnlyUsers: 0,
    }));
    expect(statistics.reminderUsers).toHaveLength(1);
    expect(statistics.reminderUsers[0]).toEqual(expect.objectContaining({
      userId: 'legacy-user',
      name: '张三',
      days: 2,
      canMention: true,
      mentionJid: '8613800000000@s.whatsapp.net',
      textLabel: '@8613800000000',
      displayLabel: '@张三',
    }));
    expect(statistics.breakdown[1]).toEqual(expect.objectContaining({
      days: 2,
      count: 1,
      names: ['张三'],
      labels: ['@8613800000000'],
      mentionableCount: 1,
      textOnlyCount: 0,
    }));
    expect(statistics.text).toContain('@8613800000000');
    expect(statistics.text).toContain('2日未读');
    expect(statistics.text).not.toContain('普通成员');
  });

  test('群内成员使用真实 mention，群外用户保留文本 @姓名', () => {
    const statistics = buildStatistics([
      {
        id: 'u1',
        name: '张三',
        unreadDays: 1,
        isRead: false,
        frozen: false,
        isDevotionalUser: true,
        whatsapp_contact_id: '8613800000000@s.whatsapp.net',
      },
      {
        id: 'u2',
        name: '马云',
        unreadDays: 3,
        isRead: false,
        frozen: false,
        isDevotionalUser: true,
        whatsapp_contact_id: '8613900000000@s.whatsapp.net',
      },
    ], {
      groupMembers: [{ jid: '8613800000000@s.whatsapp.net' }],
    });

    expect(statistics.mentionableUsers).toEqual([
      expect.objectContaining({
        userId: 'u1',
        mentionJid: '8613800000000@s.whatsapp.net',
        textLabel: '@8613800000000',
        displayLabel: '@张三',
      }),
    ]);
    expect(statistics.textOnlyUsers).toEqual([
      expect.objectContaining({
        userId: 'u2',
        mentionJid: null,
        textLabel: '@马云',
      }),
    ]);
    expect(statistics.text).toContain('@8613800000000');
    expect(statistics.text).toContain('今日未读');
    expect(statistics.text).toContain('@马云');
    expect(statistics.text).toContain('3日未读');
    expect(statistics.text).not.toContain('泛亚基督徒聚会读经');
    expect(statistics.text).not.toContain('注：文本 @姓名 表示当前未执行真实 mention。');
  });

  test('无姓名时回退到 JID 本地部分或手机号', () => {
    const statistics = buildStatistics([
      {
        id: 'u1',
        unreadDays: 2,
        isRead: false,
        frozen: false,
        isDevotionalUser: true,
        whatsapp_contact_id: '8613800000000@s.whatsapp.net',
      },
      {
        id: 'u2',
        unreadDays: 4,
        isRead: false,
        frozen: false,
        isDevotionalUser: true,
        whatsapp_phone: '13800000001',
      },
    ]);

    expect(statistics.textOnlyUsers).toEqual([
      expect.objectContaining({
        userId: 'u1',
        name: '8613800000000',
        textLabel: '@8613800000000',
      }),
      expect.objectContaining({
        userId: 'u2',
        name: '13800000001',
        textLabel: '@13800000001',
      }),
    ]);
    expect(statistics.text).toContain('@8613800000000');
    expect(statistics.text).toContain('@13800000001');
  });

  test('无提醒对象时返回空提醒文案', () => {
    const statistics = buildStatistics([
      {
        id: 'u1',
        name: '已读成员',
        unreadDays: 0,
        isRead: true,
        frozen: false,
        isDevotionalUser: true,
      },
      {
        id: 'u2',
        name: '普通成员',
        unreadDays: 2,
        isRead: false,
        frozen: false,
        isDevotionalUser: false,
      },
    ]);

    expect(statistics.summary).toEqual(expect.objectContaining({
      remindableUsers: 0,
      mentionableUsers: 0,
      textOnlyUsers: 0,
    }));
    expect(statistics.reminderUsers).toEqual([]);
    expect(statistics.text).toBe('归荣耀于神，在人不能，在神凡事都能！');
  });

  test('统计只按卡片欠读天数判断，不用当天记录掩盖未读', () => {
    const statistics = buildStatistics([
      {
        id: 'u1',
        name: '林芳',
        unreadDays: 2,
        isRead: true,
        frozen: false,
        isDevotionalUser: true,
      },
      {
        id: 'u2',
        name: '已清零成员',
        unreadDays: 0,
        isRead: false,
        frozen: false,
        isDevotionalUser: true,
      },
    ], {
      effectiveReadUserIds: new Set(['u1']),
    });

    expect(statistics.summary).toEqual(expect.objectContaining({
      readUsers: 1,
      unreadUsers: 1,
      remindableUsers: 1,
    }));
    expect(statistics.reminderUsers).toEqual([
      expect.objectContaining({ userId: 'u1', days: 2 }),
    ]);
  });

  test('预览与发送文本结构一致性（快照测试）', () => {
    const users = [
      { id: 'u1', name: '张三', unreadDays: 1, isRead: false, frozen: false, isDevotionalUser: true, whatsapp_contact_id: '8613800000000@s.whatsapp.net' },
      { id: 'u2', name: '李四', unreadDays: 1, isRead: false, frozen: false, isDevotionalUser: true, whatsapp_contact_id: '8613900000000@s.whatsapp.net' },
      { id: 'u3', name: '王五', unreadDays: 3, isRead: false, frozen: false, isDevotionalUser: true },
    ];
    const groupMembers = [
      { jid: '8613800000000@s.whatsapp.net' },
      { jid: '8613900000000@s.whatsapp.net' },
    ];

    const result = buildStatistics(users, { groupMembers });

    expect(result.text).toMatchInlineSnapshot(`
"@8613900000000 @8613800000000
今日未读

@王五
3日未读"
`);

    expect(result.mentionableUsers.map(u => ({ id: u.userId, jid: u.mentionJid }))).toMatchInlineSnapshot(`
[
  {
    "id": "u2",
    "jid": "8613900000000@s.whatsapp.net",
  },
  {
    "id": "u1",
    "jid": "8613800000000@s.whatsapp.net",
  },
]
`);

    expect(result.textOnlyUsers.map(u => ({ id: u.userId, label: u.textLabel }))).toMatchInlineSnapshot(`
[
  {
    "id": "u3",
    "label": "@王五",
  },
]
`);

    // 核心一致性保证：同输入两次调用结果完全相同
    const result2 = buildStatistics(users, { groupMembers });
    expect(result2.text).toBe(result.text);
    expect(result2.mentionableUsers).toEqual(result.mentionableUsers);
    expect(result2.textOnlyUsers).toEqual(result.textOnlyUsers);
  });

  test('群成员是 LID 时使用 LID 做真实 mention，文案仍显示姓名', () => {
    const result = buildStatistics([
      {
        id: 'u-lid',
        name: '林小芳',
        unreadDays: 1,
        isRead: false,
        frozen: false,
        isDevotionalUser: true,
        whatsapp_contact_id: '226297615757551@s.whatsapp.net',
      },
    ], {
      groupMembers: [{ jid: '226297615757551@lid' }],
    });

    expect(result.mentionableUsers).toEqual([
      expect.objectContaining({
        userId: 'u-lid',
        name: '林小芳',
        mentionJid: '226297615757551@lid',
        textLabel: '@226297615757551',
        displayLabel: '@林小芳',
      }),
    ]);
    expect(result.text).toContain('@226297615757551');
    expect(result.summary).toEqual(expect.objectContaining({
      mentionableUsers: 1,
      textOnlyUsers: 0,
    }));
  });

  test('同一本地号存在多个群成员身份时仅保留 exact mention，歧义别名降级为文本', () => {
    const result = buildStatistics([
      {
        id: 'exact-lid',
        name: '精确 LID',
        unreadDays: 1,
        isRead: false,
        frozen: false,
        isDevotionalUser: true,
        whatsapp_lid: '226297615757551@lid',
      },
      {
        id: 'exact-jid',
        name: '精确 JID',
        unreadDays: 1,
        isRead: false,
        frozen: false,
        isDevotionalUser: true,
        whatsapp_contact_id: '226297615757551@s.whatsapp.net',
      },
      {
        id: 'ambiguous-local',
        name: '同号歧义成员',
        unreadDays: 1,
        isRead: false,
        frozen: false,
        isDevotionalUser: true,
        whatsapp_contact_id: '226297615757551@c.us',
      },
      {
        id: 'ambiguous-phone',
        name: '手机号歧义成员',
        unreadDays: 1,
        isRead: false,
        frozen: false,
        isDevotionalUser: true,
        whatsapp_phone: '15550000000',
      },
    ], {
      groupMembers: [
        { jid: '226297615757551@lid' },
        { jid: '226297615757551@s.whatsapp.net' },
        { jid: '15550000000@lid' },
        { jid: '8613800000000@s.whatsapp.net', phone: '15550000000' },
      ],
    });

    expect(result.mentionableUsers).toEqual(expect.arrayContaining([
      expect.objectContaining({
        userId: 'exact-lid',
        mentionJid: '226297615757551@lid',
      }),
      expect.objectContaining({
        userId: 'exact-jid',
        mentionJid: '226297615757551@s.whatsapp.net',
      }),
    ]));
    expect(result.mentionableUsers).toHaveLength(2);
    expect(result.textOnlyUsers).toEqual(expect.arrayContaining([
      expect.objectContaining({
        userId: 'ambiguous-local',
        canMention: false,
        mentionJid: null,
        textLabel: '@同号歧义成员',
      }),
      expect.objectContaining({
        userId: 'ambiguous-phone',
        canMention: false,
        mentionJid: null,
        textLabel: '@手机号歧义成员',
      }),
    ]));
    expect(result.summary).toEqual(expect.objectContaining({
      mentionableUsers: 2,
      textOnlyUsers: 2,
    }));
  });
});
