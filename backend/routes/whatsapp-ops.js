import { Router } from 'express';
import { requireAdminAuth } from '../middleware/auth.js';

export function buildWhatsAppOpsRouter({
    initWhatsAppService,
    ensureConnectedWithLease,
    ensureConnected,
    disconnect,
    releaseConnection,
    metrics
}) {
    const { whatsappConnectionSuccess, whatsappConnectionStatus } = metrics;
    const router = Router();
    let manualConnectionLease = null;
    let manualLeaseQueue = Promise.resolve();

    const acquireLease = typeof ensureConnectedWithLease === 'function'
        ? ensureConnectedWithLease
        : async (force, options) => {
            // 兼容旧的依赖注入者；生产路径使用唯一 handle。
            const service = await ensureConnected(force, options);
            let released = false;
            return {
                service,
                leaseId: null,
                release() {
                    if (released) return false;
                    released = true;
                    return releaseConnection?.(options.reason) ?? false;
                }
            };
        };

    function enqueueManualLeaseOperation(operation) {
        const result = manualLeaseQueue.then(operation);
        manualLeaseQueue = result.then(() => undefined, () => undefined);
        return result;
    }

    function renewManualConnectionLease() {
        return enqueueManualLeaseOperation(async () => {
            const service = await initWhatsAppService();
            const alreadyConnected = Boolean(service?.isConnected?.());
            const nextLease = await acquireLease(!alreadyConnected, {
                reason: 'manual-connect',
                ttlMs: 30 * 60 * 1000
            });
            const previousLease = manualConnectionLease;

            try {
                previousLease?.release();
            } catch (error) {
                nextLease.release();
                throw error;
            }

            manualConnectionLease = nextLease;
            return { alreadyConnected };
        });
    }

    function releaseManualConnectionLease() {
        return enqueueManualLeaseOperation(() => {
            const lease = manualConnectionLease;
            manualConnectionLease = null;
            return lease?.release() ?? false;
        });
    }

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
            const { alreadyConnected } = await renewManualConnectionLease();
            if (alreadyConnected) {
                return res.json({ success: true, message: '已经连接' });
            }
            whatsappConnectionSuccess.inc({ connection_type: 'manual' });
            whatsappConnectionStatus.set(1);
            return res.json({ success: true, message: '连接成功' });
        } catch (error) {
            if (!manualConnectionLease) whatsappConnectionStatus.set(0);
            return res.status(500).json({ success: false, error: error.message });
        }
    });

    router.post('/logout', requireAdminAuth, async (req, res) => {
        try {
            await releaseManualConnectionLease();
            await disconnect?.({ logout: true, reason: 'manual-logout' });
            whatsappConnectionStatus.set(0);
            return res.json({ success: true, message: '已断开连接' });
        } catch (error) {
            return res.status(500).json({ success: false, error: error.message });
        }
    });

    return router;
}
