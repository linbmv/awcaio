import { jest } from '@jest/globals';
import { resolvePreferredGroupMemberSnapshot } from '../../../../backend/services/whatsapp/group-members.js';

describe('resolvePreferredGroupMemberSnapshot', () => {
  it('prefers service group members when service instance is provided', async () => {
    const snapshot = {
      groupId: 'group-1@g.us',
      groupName: '晨祷群',
      members: [{ jid: 'alice@s.whatsapp.net' }]
    };
    const service = {
      getGroupMembers: jest.fn(async () => snapshot)
    };
    const db = {
      getGroupMemberSnapshot: jest.fn(async () => null)
    };

    const result = await resolvePreferredGroupMemberSnapshot({
      groupId: 'group-1@g.us',
      db,
      service
    });

    expect(service.getGroupMembers).toHaveBeenCalledWith('group-1@g.us', { allowCache: true });
    expect(db.getGroupMemberSnapshot).not.toHaveBeenCalled();
    expect(result).toEqual({
      snapshot,
      source: 'live-or-cache',
      groupMembers: snapshot.members
    });
  });

  it('falls back to db snapshot when getWhatsAppService result throws on group lookup', async () => {
    const snapshot = {
      groupId: 'group-2@g.us',
      subject: '晚祷群',
      members: [{ jid: 'bob@s.whatsapp.net' }]
    };
    const getWhatsAppService = jest.fn(async () => ({
      getGroupMembers: jest.fn(async () => {
        throw new Error('service unavailable');
      })
    }));
    const db = {
      getGroupMemberSnapshot: jest.fn(async () => snapshot)
    };

    const result = await resolvePreferredGroupMemberSnapshot({
      groupId: 'group-2@g.us',
      db,
      getWhatsAppService
    });

    expect(getWhatsAppService).toHaveBeenCalledTimes(1);
    expect(db.getGroupMemberSnapshot).toHaveBeenCalledWith('group-2@g.us');
    expect(result).toEqual({
      snapshot,
      source: 'snapshot',
      groupMembers: snapshot.members
    });
  });

  it('returns empty result when neither service nor db snapshot is available', async () => {
    const db = {
      getGroupMemberSnapshot: jest.fn(async () => null)
    };

    const result = await resolvePreferredGroupMemberSnapshot({
      groupId: 'group-3@g.us',
      db
    });

    expect(db.getGroupMemberSnapshot).toHaveBeenCalledWith('group-3@g.us');
    expect(result).toEqual({
      snapshot: null,
      source: 'empty',
      groupMembers: []
    });
  });
});
