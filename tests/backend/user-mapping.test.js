import { normalizeJid } from '../../api/_lib/user-mapping.js';

describe('user-mapping normalizeJid', () => {
  test('strips multi-device suffix for whatsapp jid', () => {
    expect(normalizeJid('8613800000000:17@s.whatsapp.net')).toBe('8613800000000@s.whatsapp.net');
  });

  test('strips multi-device suffix for lid jid', () => {
    expect(normalizeJid('12966556622881:2@lid')).toBe('12966556622881@lid');
  });
});
