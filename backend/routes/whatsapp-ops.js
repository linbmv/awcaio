import { Router } from 'express';
import { requireAdminAuth } from '../middleware/auth.js';

export function buildWhatsAppOpsRouter({ initWhatsAppService, ensureConnected, disconnect, releaseConnection, metrics }) {
    const { whatsappConnectionSuccess, whatsappConnectionStatus } = metrics;
    const router = Router();

    router.post('/contacts', requireAdminAuth, async (req, res) => {
        try {
            const { writeFile } = await import('fs/promises');
            const { join } = await import('path');
            const contactsFile = join(process.cwd(), 'data', 'whatsapp-contacts.json');
            await writeFile(contactsFile, JSON.stringify({
                contacts: req.body.contacts || [],
                groups: req.body.groups || [],
                lastUpdate: new Date().toISOString()
            }, null, 2), 'utf-8');
            res.json({ success: true, message: '联系人已保存' });
        } catch (error) {
            res.status(500).json({ error: error.message });
        }
    });

    router.post('/connect', requireAdminAuth, async (req, res) => {
        try {
            const service = await initWhatsAppService();
            if (service.isConnected()) {
                await ensureConnected(false, { reason: 'manual-connect', ttlMs: 30 * 60 * 1000 });
                return res.json({ success: true, message: '已经连接' });
            }
            await ensureConnected(true, { reason: 'manual-connect', ttlMs: 30 * 60 * 1000 });
            whatsappConnectionSuccess.inc({ connection_type: 'manual' });
            whatsappConnectionStatus.set(1);
            res.json({ success: true, message: '连接成功' });
        } catch (error) {
            whatsappConnectionStatus.set(0);
            res.status(500).json({ success: false, error: error.message });
        }
    });

    router.post('/logout', requireAdminAuth, async (req, res) => {
        try {
            releaseConnection?.('manual-connect');
            await disconnect?.({ logout: true, reason: 'manual-logout' });
            whatsappConnectionStatus.set(0);
            res.json({ success: true, message: '已断开连接' });
        } catch (error) {
            res.status(500).json({ success: false, error: error.message });
        }
    });

    return router;
}
